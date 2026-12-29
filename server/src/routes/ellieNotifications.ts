import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { markVisitAlertRead, phoneAlertKeys, pushEndpoint, readVisitAlerts } from '../services/visitAlerts.js';
import { PORTFOLIO_DELIVERY_NOTICE } from '../services/portfolioDeliveryNotice.js';

type RouteRequest = Request & { requestId?: string };
export const NOTIFICATION_PREFERENCE_TYPES = [
  'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED',
  'ELLIE_APPROVAL_REQUIRED','ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED',
  'ELLIE_REVIEW_RECOVERY_REQUIRED','VERIFIED_OPERATIONAL_OUTCOME','CONTRACT_ACTION_DUE',
  'WARRANTY_EXPIRY','EQUIPMENT_ALERT','PORTFOLIO_REPORT_DELIVERED','COLLECTIONS_OVERDUE','VISIT_ASSIGNED',
] as const;
export const REQUIRED_NOTIFICATION_PREFERENCE_TYPES = new Set<string>([
  'ELLIE_APPROVAL_REQUIRED','ELLIE_REVIEW_FAILED','ELLIE_REVIEW_RECOVERY_REQUIRED',
]);
export type NotificationPreferenceUpdate = { notificationType: string; enabled: boolean };
export function validateNotificationPreferenceUpdates(value: unknown): { valid: true; preferences: NotificationPreferenceUpdate[] } | { valid: false; error: string } {
  if (!Array.isArray(value) || value.length > NOTIFICATION_PREFERENCE_TYPES.length) return { valid: false, error: 'A valid notification preference list is required' };
  const seen = new Set<string>();
  const preferences: NotificationPreferenceUpdate[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { valid: false, error: 'A notification preference is invalid' };
    const preference = item as Record<string, unknown>;
    const notificationType = preference.notificationType;
    const enabled = preference.enabled;
    if (typeof notificationType !== 'string' || !(NOTIFICATION_PREFERENCE_TYPES as readonly string[]).includes(notificationType) || typeof enabled !== 'boolean') return { valid: false, error: 'A notification preference is invalid' };
    if (seen.has(notificationType)) return { valid: false, error: 'Duplicate notification preferences are not allowed' };
    if (REQUIRED_NOTIFICATION_PREFERENCE_TYPES.has(notificationType) && enabled === false) return { valid: false, error: 'Approval, failure and recovery notifications must remain enabled' };
    seen.add(notificationType);
    preferences.push({ notificationType, enabled });
  }
  return { valid: true, preferences };
}
function notificationVisible(notificationType: string, disabled: Set<string>): boolean {
  return REQUIRED_NOTIFICATION_PREFERENCE_TYPES.has(notificationType) || !disabled.has(notificationType);
}

type NotificationContext = {permissions: readonly string[]; operatingContext: {capabilities: readonly string[]}};
export function canReadContractReminders(context: NotificationContext): boolean {
  return process.env.CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED === 'true'
    && context.permissions.includes('customer.read') && context.operatingContext.capabilities.includes('CONTRACT_MANAGEMENT');
}
export function canReadWarrantyReminders(context: NotificationContext): boolean {
  return process.env.WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED === 'true'
    && context.permissions.includes('asset.read') && context.operatingContext.capabilities.includes('WARRANTY');
}
export function canReadMonitoringAlerts(context: NotificationContext): boolean {
  return process.env.MONITORING_ALERT_NOTIFICATIONS_ENABLED === 'true'
    && context.permissions.includes('situation.read') && context.operatingContext.capabilities.includes('MONITORING');
}
export function canReadPortfolioDeliveries(context: NotificationContext): boolean {
  return process.env.PORTFOLIO_SCHEDULED_DELIVERY_ENABLED === 'true'
    && context.permissions.includes('work.read') && context.operatingContext.capabilities.includes('PORTFOLIO_REPORTING');
}
export function canReadCollectionOverdue(context: NotificationContext): boolean {
  return process.env.COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED === 'true'
    && context.permissions.includes('organization.manage') && context.operatingContext.capabilities.includes('COLLECTIONS');
}
/** Whoever carries out visits is told about their own. */
export function canReadVisitAlerts(context: NotificationContext): boolean {
  return context.permissions.includes('site.read') && context.permissions.includes('work.execute') && context.operatingContext.capabilities.includes('FIELD_SERVICE');
}
function notificationTypeAllowed(context: NotificationContext, type: string): boolean {
  if (type === 'CONTRACT_ACTION_DUE') return canReadContractReminders(context);
  if (type === 'WARRANTY_EXPIRY') return canReadWarrantyReminders(context);
  if (type === 'EQUIPMENT_ALERT') return canReadMonitoringAlerts(context);
  if (type === 'PORTFOLIO_REPORT_DELIVERED') return canReadPortfolioDeliveries(context);
  if (type === 'COLLECTIONS_OVERDUE') return canReadCollectionOverdue(context);
  if (type === 'VISIT_ASSIGNED') return canReadVisitAlerts(context);
  return context.permissions.includes('recommendation.read');
}

export function canReadEllieNotifications(context: NotificationContext): boolean {
  return NOTIFICATION_PREFERENCE_TYPES.some(type => notificationTypeAllowed(context, type));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function handleError(error: unknown, res: Response) {
  if (error instanceof TenantContextError) {
    return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403)
      .json({ error: error.message, code: error.code });
  }
  return res.status(500).json({ error: 'Ellie notification request failed', code: 'ELLIE_NOTIFICATION_FAILED' });
}

export function createEllieNotificationsRouter(authDb: SupabaseClient, serviceDb: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(authDb);

  async function tenant(req: RouteRequest) {
    return resolver.resolve({
      accessToken: bearer(req),
      organizationId: typeof req.headers['x-organization-id'] === 'string' ? req.headers['x-organization-id'] : undefined,
      correlationId: typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : crypto.randomUUID(),
      requestId: req.requestId ?? crypto.randomUUID(),
      source: 'api',
    });
  }

  async function requireRead(req: RouteRequest, res: Response) {
    const context = await tenant(req);
    if (!canReadEllieNotifications(context)) {
      res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'recommendation.read' });
      return null;
    }
    return context;
  }

  async function canMarkVisibleNotification(
    context: { organizationId: string; actorId: string },
    notificationType: string,
  ) {
    if (REQUIRED_NOTIFICATION_PREFERENCE_TYPES.has(notificationType)) return true;
    const { data, error } = await serviceDb.from('actor_notification_preferences')
      .select('enabled')
      .eq('organization_id', context.organizationId)
      .eq('actor_id', context.actorId)
      .eq('notification_type', notificationType)
      .maybeSingle();
    if (error) throw error;
    return data?.enabled !== false;
  }

  // This is a tenant-scoped read, not a model invocation. The global API limit still applies.
  router.get('/urgent-signal', async (req: RouteRequest, res: Response) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('recommendation.read') || !context.permissions.includes('situation.read')) {
        return res.status(403).json({error:'Forbidden',code:'MISSING_PERMISSION'});
      }
      const {data,error} = await serviceDb.from('situations').select('id,severity,status')
        .eq('organization_id',context.organizationId).eq('severity','CRITICAL')
        .in('status',['OPEN','INVESTIGATING']).order('opened_at',{ascending:false}).limit(1);
      if (error) throw error;
      return res.json({organizationId:context.organizationId,attentionItems:data ?? []});
    } catch (error) { return handleError(error,res); }
  });

  router.get('/preferences', async (req: RouteRequest, res: Response) => {
    try {
      const context = await requireRead(req, res);
      if (!context) return;
      if (process.env.ELLIE_NOTIFICATIONS_ENABLED !== 'true') return res.status(503).json({ error: 'Ellie notifications are not enabled until their schema is deployed', code: 'ELLIE_NOTIFICATIONS_DISABLED' });
      const { data, error } = await serviceDb.from('actor_notification_preferences').select('notification_type,enabled')
        .eq('organization_id', context.organizationId).eq('actor_id', context.actorId);
      if (error) throw error;
      const overrides = new Map((data ?? []).map((item: any) => [item.notification_type, item.enabled]));
      return res.json({ preferences: NOTIFICATION_PREFERENCE_TYPES.filter(type => notificationTypeAllowed(context, type)).map(notificationType => ({
        notificationType,
        enabled: REQUIRED_NOTIFICATION_PREFERENCE_TYPES.has(notificationType) ? true : overrides.get(notificationType) ?? true,
        mandatory: REQUIRED_NOTIFICATION_PREFERENCE_TYPES.has(notificationType),
      })) });
    } catch (error) { return handleError(error, res); }
  });

  router.put('/preferences', async (req: RouteRequest, res: Response) => {
    try {
      const context = await requireRead(req, res);
      if (!context) return;
      if (process.env.ELLIE_NOTIFICATIONS_ENABLED !== 'true') return res.status(503).json({ error: 'Ellie notifications are not enabled until their schema is deployed', code: 'ELLIE_NOTIFICATIONS_DISABLED' });
      const validation = validateNotificationPreferenceUpdates(req.body?.preferences);
      if (validation.valid === false) return res.status(400).json({ error: validation.error, code: 'INVALID_NOTIFICATION_PREFERENCES' });
      if (validation.preferences.some(item => !notificationTypeAllowed(context, item.notificationType))) return res.status(403).json({error:'Notification category is outside your current access',code:'MISSING_PERMISSION'});
      if (validation.preferences.length) {
        const now = new Date().toISOString();
        const rows = validation.preferences.map(item => ({ organization_id: context.organizationId, actor_id: context.actorId, notification_type: item.notificationType, enabled: item.enabled, updated_at: now }));
        const { error } = await serviceDb.from('actor_notification_preferences').upsert(rows, { onConflict: 'organization_id,actor_id,notification_type' });
        if (error) throw error;
      }
      const { data, error } = await serviceDb.from('actor_notification_preferences').select('notification_type,enabled')
        .eq('organization_id', context.organizationId).eq('actor_id', context.actorId);
      if (error) throw error;
      const overrides = new Map((data ?? []).map((item: any) => [item.notification_type, item.enabled]));
      return res.json({ preferences: NOTIFICATION_PREFERENCE_TYPES.filter(type => notificationTypeAllowed(context, type)).map(notificationType => ({
        notificationType,
        enabled: REQUIRED_NOTIFICATION_PREFERENCE_TYPES.has(notificationType) ? true : overrides.get(notificationType) ?? true,
        mandatory: REQUIRED_NOTIFICATION_PREFERENCE_TYPES.has(notificationType),
      })) });
    } catch (error) { return handleError(error, res); }
  });

  // Alerts on this phone while Enerlectra is closed. A phone belongs to whoever turned it on last.
  router.get('/phone', async (req: RouteRequest, res: Response) => {
    try {
      const context = await tenant(req);
      return res.json({ publicKey: canReadVisitAlerts(context) ? phoneAlertKeys()?.publicKey ?? null : null });
    } catch (error) { return handleError(error, res); }
  });
  router.put('/phone', async (req: RouteRequest, res: Response) => {
    try {
      const context = await tenant(req);
      if (!canReadVisitAlerts(context) || !phoneAlertKeys()) return res.status(403).json({ error: 'Phone alerts aren’t available for your role here.', code: 'PHONE_ALERTS_UNAVAILABLE' });
      const endpoint = pushEndpoint(req.body?.endpoint);
      if (!endpoint) return res.status(400).json({ error: 'This browser can’t receive alerts.', code: 'PHONE_ALERTS_UNSUPPORTED' });
      const { error } = await serviceDb.from('actor_push_devices').upsert({ actor_id: context.actorId, endpoint }, { onConflict: 'endpoint' });
      if (error) throw error;
      return res.json({ on: true });
    } catch (error) { return handleError(error, res); }
  });
  router.post('/phone/off', async (req: RouteRequest, res: Response) => {
    try {
      const context = await tenant(req);
      const endpoint = pushEndpoint(req.body?.endpoint);
      if (endpoint) {
        const { error } = await serviceDb.from('actor_push_devices').delete().eq('actor_id', context.actorId).eq('endpoint', endpoint);
        if (error) throw error;
      }
      return res.json({ on: false });
    } catch (error) { return handleError(error, res); }
  });

  router.get('/', async (req: RouteRequest, res: Response) => {
    try {
      const context = await requireRead(req, res);
      if (!context) return;
      if (process.env.ELLIE_NOTIFICATIONS_ENABLED !== 'true') {
        return res.status(503).json({ error: 'Ellie notifications are not enabled until their schema is deployed', code: 'ELLIE_NOTIFICATIONS_DISABLED' });
      }

      const { data: legacyRows, error: legacyError } = context.permissions.includes('recommendation.read') ? await serviceDb.from('organization_notifications')
        .select('id,organization_id,notification_type,title,body,source_event_id,agent_run_id,created_at')
        .eq('organization_id', context.organizationId)
        .neq('notification_type', 'CONTRACT_ACTION_DUE')
        .order('created_at', { ascending: false })
        .limit(50) : {data:[],error:null};
      if (legacyError) throw legacyError;

      let verifiedRows: any[] = [];
      if (context.permissions.includes('recommendation.read') && process.env.ELLIE_VERIFIED_OUTCOME_NOTIFICATIONS_ENABLED === 'true') {
        const { data, error } = await serviceDb.from('ellie_notification_outbox')
          .select('id,organization_id,notification_type,title,body,source_event_id,agent_run_id,created_at')
          .eq('organization_id', context.organizationId)
          .eq('delivery_channel', 'IN_APP')
          .eq('delivery_status', 'AVAILABLE')
          .order('created_at', { ascending: false })
          .limit(50);
        if (error) throw error;
        verifiedRows = data ?? [];
      }

      let nativeRows: any[] = [];
      if (canReadContractReminders(context)) {
        const result = await serviceDb.rpc('read_contract_deadline_notifications', {p_organization_id:context.organizationId,p_actor_id:context.actorId,p_limit:50});
        if (result.error) throw result.error;
        nativeRows = Array.isArray(result.data) ? result.data : [];
      }

      let warrantyRows: any[] = [];
      if (canReadWarrantyReminders(context)) {
        const result = await serviceDb.from('warranty_expiry_notifications')
          .select('id,organization_id,coverage_id,notification_type,title,body,days_until_expiry,created_at,read_at')
          .eq('organization_id', context.organizationId)
          .eq('recipient_actor_id', context.actorId)
          .order('created_at', { ascending: false })
          .limit(50);
        if (result.error) throw result.error;
        warrantyRows = Array.isArray(result.data) ? result.data : [];
      }

      let alertRows: any[] = [];
      if (canReadMonitoringAlerts(context)) {
        const result = await serviceDb.from('monitoring_alert_notifications')
          .select('id,organization_id,alert_id,notification_type,title,body,severity,alert_code,created_at,read_at')
          .eq('organization_id', context.organizationId)
          .eq('recipient_actor_id', context.actorId)
          .order('created_at', { ascending: false })
          .limit(50);
        if (result.error) throw result.error;
        alertRows = Array.isArray(result.data) ? result.data : [];
      }

      let deliveryRows: any[] = [];
      if (canReadPortfolioDeliveries(context)) {
        const result = await serviceDb.from('portfolio_report_deliveries')
          .select('id,organization_id,schedule_id,report_id,notification_type,run_generated_at,created_at,read_at')
          .eq('organization_id', context.organizationId)
          .eq('recipient_actor_id', context.actorId)
          .order('created_at', { ascending: false })
          .limit(50);
        if (result.error) throw result.error;
        deliveryRows = Array.isArray(result.data) ? result.data : [];
      }

      let overdueRows: any[] = [];
      if (canReadCollectionOverdue(context)) {
        const result = await serviceDb.from('collection_overdue_notifications')
          .select('id,organization_id,obligation_id,notification_type,reminder_key,days_overdue,title,body,created_at,read_at')
          .eq('organization_id', context.organizationId)
          .eq('recipient_actor_id', context.actorId)
          .order('created_at', { ascending: false })
          .limit(50);
        if (result.error) throw result.error;
        overdueRows = Array.isArray(result.data) ? result.data : [];
      }

      const visitRows = canReadVisitAlerts(context) ? await readVisitAlerts(serviceDb, context.organizationId, context.actorId) : [];

      const { data: preferenceRows, error: preferenceError } = await serviceDb.from('actor_notification_preferences')
        .select('notification_type,enabled').eq('organization_id', context.organizationId).eq('actor_id', context.actorId);
      if (preferenceError) throw preferenceError;
      const disabledTypes = new Set((preferenceRows ?? []).filter((item: any) => item.enabled === false).map((item: any) => item.notification_type));
      const legacy = (legacyRows ?? []).filter((item: any) => notificationVisible(item.notification_type, disabledTypes))
        .map((item: any) => ({ ...item, notificationSource: 'legacy' as const }));
      const verified = verifiedRows.filter((item: any) => notificationVisible(item.notification_type, disabledTypes))
        .map((item: any) => ({ ...item, notificationSource: 'verified_outcome' as const }));
      const native = nativeRows.filter((item:any) => notificationVisible(item.notification_type, disabledTypes))
        .map((item:any) => ({...item,notificationSource:'native_contract' as const,href:'/workspace/capabilities/CONTRACT_MANAGEMENT?recordId='+encodeURIComponent(item.contract_id)+'&actionId='+encodeURIComponent(item.contract_action_id)}));
      const warranty = warrantyRows.filter((item:any) => notificationVisible(item.notification_type, disabledTypes))
        .map((item:any) => ({...item,notificationSource:'warranty_expiry' as const,href:'/workspace/capabilities/WARRANTY?coverageId='+encodeURIComponent(item.coverage_id)}));
      const alerts = alertRows.filter((item:any) => notificationVisible(item.notification_type, disabledTypes))
        .map((item:any) => ({...item,notificationSource:'monitoring_alert' as const,href:'/workspace/capabilities/MONITORING?recordId='+encodeURIComponent(item.alert_id)}));
      const deliveries = deliveryRows.filter((item:any) => notificationVisible(item.notification_type, disabledTypes))
        .map((item:any) => ({...item,...PORTFOLIO_DELIVERY_NOTICE,notificationSource:'portfolio_delivery' as const,href:'/workspace/capabilities/PORTFOLIO_REPORTING?recordId='+encodeURIComponent(item.report_id)}));
      const overdue = overdueRows.filter((item:any) => notificationVisible(item.notification_type, disabledTypes))
        .map((item:any) => ({...item,body:typeof item.body==='string'&&item.body.startsWith('Outstanding when this reminder was created: ')?item.body:'Open Collections to see the current outstanding balance and review the follow-up.',notificationSource:'collections_overdue' as const,href:'/workspace/capabilities/COLLECTIONS?recordId='+encodeURIComponent(item.obligation_id)}));
      const notifications = [...legacy, ...verified, ...native, ...warranty, ...alerts, ...deliveries, ...overdue,
        ...visitRows.filter(item => notificationVisible(item.notification_type, disabledTypes))]
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
        .slice(0, 50);

      const legacyIds = [...legacy, ...native].map((item: any) => item.id);
      const verifiedIds = verified.map((item: any) => item.id);
      const legacyReads = legacyIds.length ? await serviceDb.from('organization_notification_reads')
        .select('notification_id,read_at')
        .eq('organization_id', context.organizationId)
        .eq('actor_id', context.actorId)
        .in('notification_id', legacyIds) : { data: [], error: null };
      if (legacyReads.error) throw legacyReads.error;

      const verifiedReads = verifiedIds.length ? await serviceDb.from('ellie_notification_receipts')
        .select('notification_id,read_at')
        .eq('organization_id', context.organizationId)
        .eq('actor_id', context.actorId)
        .in('notification_id', verifiedIds) : { data: [], error: null };
      if (verifiedReads.error) throw verifiedReads.error;

      const readById = new Map<string, string>();
      for (const item of legacyReads.data ?? []) readById.set(item.notification_id, item.read_at);
      for (const item of verifiedReads.data ?? []) readById.set(item.notification_id, item.read_at);

      return res.json({
        organizationId: context.organizationId,
        notifications: notifications.map((item: any) => ({
          ...item,
          deliveryChannel: 'IN_APP',
          deliveryStatus: 'AVAILABLE_IN_APP',
          readAt: item.notificationSource === 'warranty_expiry' || item.notificationSource === 'monitoring_alert'
            || item.notificationSource === 'portfolio_delivery' || item.notificationSource === 'collections_overdue' || item.notificationSource === 'visit'
            ? item.read_at ?? null
            : readById.get(item.id) ?? null,
        })),
      });
    } catch (error) {
      return handleError(error, res);
    }
  });

  router.post('/:notificationId/read', async (req: RouteRequest, res: Response) => {
    try {
      const context = await requireRead(req, res);
      if (!context) return;
      if (process.env.ELLIE_NOTIFICATIONS_ENABLED !== 'true') {
        return res.status(503).json({ error: 'Ellie notifications are not enabled until their schema is deployed', code: 'ELLIE_NOTIFICATIONS_DISABLED' });
      }
      const notificationId = String(req.params.notificationId ?? '');
      if (!UUID.test(notificationId)) {
        return res.status(400).json({ error: 'A valid notification ID is required', code: 'INVALID_NOTIFICATION_ID' });
      }

      const { data: legacyNotification, error: legacyLookupError } = context.permissions.includes('recommendation.read') ? await serviceDb.from('organization_notifications')
        .select('id,notification_type')
        .eq('organization_id', context.organizationId)
        .eq('id', notificationId)
        .neq('notification_type', 'CONTRACT_ACTION_DUE')
        .maybeSingle() : {data:null,error:null};
      if (legacyLookupError) throw legacyLookupError;

      let nativeNotification: any;
      if (canReadContractReminders(context)) {
        const result = await serviceDb.rpc('read_contract_deadline_notifications', {p_organization_id:context.organizationId,p_actor_id:context.actorId,p_notification_id:notificationId,p_limit:1});
        if (result.error) throw result.error;
        nativeNotification = Array.isArray(result.data) ? result.data[0] : undefined;
      }
      const visibleCandidate = legacyNotification ?? nativeNotification;
      if (visibleCandidate) {
        if (!await canMarkVisibleNotification(context, visibleCandidate.notification_type)) {
          return res.status(404).json({ error: 'Notification not found', code: 'NOTIFICATION_NOT_FOUND' });
        }
        const { error } = await serviceDb.from('organization_notification_reads').upsert({
          organization_id: context.organizationId,
          notification_id: notificationId,
          actor_id: context.actorId,
        }, { onConflict: 'organization_id,notification_id,actor_id', ignoreDuplicates: true });
        if (error) throw error;
        const { data, error: readError } = await serviceDb.from('organization_notification_reads')
          .select('notification_id,read_at')
          .eq('organization_id', context.organizationId)
          .eq('actor_id', context.actorId)
          .eq('notification_id', notificationId)
          .single();
        if (readError) throw readError;
        return res.json({ success: true, notificationId: data.notification_id, readAt: data.read_at });
      }

      if (canReadWarrantyReminders(context)) {
        const { data: warrantyNotification, error: warrantyLookupError } = await serviceDb.from('warranty_expiry_notifications')
          .select('id')
          .eq('organization_id', context.organizationId)
          .eq('id', notificationId)
          .eq('recipient_actor_id', context.actorId)
          .maybeSingle();
        if (warrantyLookupError) throw warrantyLookupError;
        if (warrantyNotification) {
          const { data, error } = await serviceDb.from('warranty_expiry_notifications')
            .update({ read_at: new Date().toISOString() })
            .eq('id', notificationId)
            .eq('organization_id', context.organizationId)
            .eq('recipient_actor_id', context.actorId)
            .select('id,read_at')
            .single();
          if (error) throw error;
          return res.json({ success: true, notificationId: data.id, readAt: data.read_at });
        }
      }

      if (canReadMonitoringAlerts(context)) {
        const { data: alertNotification, error: alertLookupError } = await serviceDb.from('monitoring_alert_notifications')
          .select('id')
          .eq('organization_id', context.organizationId)
          .eq('id', notificationId)
          .eq('recipient_actor_id', context.actorId)
          .maybeSingle();
        if (alertLookupError) throw alertLookupError;
        if (alertNotification) {
          const { data, error } = await serviceDb.from('monitoring_alert_notifications')
            .update({ read_at: new Date().toISOString() })
            .eq('id', notificationId)
            .eq('organization_id', context.organizationId)
            .eq('recipient_actor_id', context.actorId)
            .select('id,read_at')
            .single();
          if (error) throw error;
          return res.json({ success: true, notificationId: data.id, readAt: data.read_at });
        }
      }

      if (canReadPortfolioDeliveries(context)) {
        const { data: deliveryNotification, error: deliveryLookupError } = await serviceDb.from('portfolio_report_deliveries')
          .select('id')
          .eq('organization_id', context.organizationId)
          .eq('id', notificationId)
          .eq('recipient_actor_id', context.actorId)
          .maybeSingle();
        if (deliveryLookupError) throw deliveryLookupError;
        if (deliveryNotification) {
          const { data, error } = await serviceDb.from('portfolio_report_deliveries')
            .update({ read_at: new Date().toISOString() })
            .eq('id', notificationId)
            .eq('organization_id', context.organizationId)
            .eq('recipient_actor_id', context.actorId)
            .select('id,read_at')
            .single();
          if (error) throw error;
          return res.json({ success: true, notificationId: data.id, readAt: data.read_at });
        }
      }

      if (canReadCollectionOverdue(context)) {
        const { data: overdueNotification, error: overdueLookupError } = await serviceDb.from('collection_overdue_notifications')
          .select('id')
          .eq('organization_id', context.organizationId)
          .eq('id', notificationId)
          .eq('recipient_actor_id', context.actorId)
          .maybeSingle();
        if (overdueLookupError) throw overdueLookupError;
        if (overdueNotification) {
          const { data, error } = await serviceDb.from('collection_overdue_notifications')
            .update({ read_at: new Date().toISOString() })
            .eq('id', notificationId)
            .eq('organization_id', context.organizationId)
            .eq('recipient_actor_id', context.actorId)
            .select('id,read_at')
            .single();
          if (error) throw error;
          return res.json({ success: true, notificationId: data.id, readAt: data.read_at });
        }
      }

      if (canReadVisitAlerts(context)) {
        const read = await markVisitAlertRead(serviceDb, context.organizationId, context.actorId, notificationId);
        if (read) return res.json({ success: true, notificationId: read.id, readAt: read.read_at });
      }

      if (!context.permissions.includes('recommendation.read') || process.env.ELLIE_VERIFIED_OUTCOME_NOTIFICATIONS_ENABLED !== 'true') {
        return res.status(404).json({ error: 'Notification not found', code: 'NOTIFICATION_NOT_FOUND' });
      }
      const { data: verifiedNotification, error: verifiedLookupError } = await serviceDb.from('ellie_notification_outbox')
        .select('id,notification_type')
        .eq('organization_id', context.organizationId)
        .eq('id', notificationId)
        .maybeSingle();
      if (verifiedLookupError) throw verifiedLookupError;
      if (!verifiedNotification || !await canMarkVisibleNotification(context, verifiedNotification.notification_type)) return res.status(404).json({ error: 'Notification not found', code: 'NOTIFICATION_NOT_FOUND' });

      const { error: insertError } = await serviceDb.from('ellie_notification_receipts').upsert({
        organization_id: context.organizationId,
        notification_id: notificationId,
        actor_id: context.actorId,
      }, { onConflict: 'organization_id,notification_id,actor_id', ignoreDuplicates: true });
      if (insertError) throw insertError;

      const { data: receipt, error: receiptError } = await serviceDb.from('ellie_notification_receipts')
        .select('read_at')
        .eq('organization_id', context.organizationId)
        .eq('notification_id', notificationId)
        .eq('actor_id', context.actorId)
        .single();
      if (receiptError) throw receiptError;
      return res.json({ success: true, notificationId, readAt: receipt.read_at });
    } catch (error) {
      return handleError(error, res);
    }
  });

  return router;
}

export default createEllieNotificationsRouter;
