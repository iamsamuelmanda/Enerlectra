import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { canCheckSavedGmail, discoverWorkspaceCapabilityRegistry, type WorkspaceConnectionProjection, type WorkspaceCapabilityRegistryEntry, type WorkspaceCapability } from '../services/workspaceCapabilityDiscovery.js';
import { getSheetsPickerPublicConfig,sheetsPickerEnabled } from '../services/googleSheetsPickerProvider.js';
import { calendarAllowed } from '../services/googleCalendar.js';
import { buildWorkAreaToolGuidance, recommendProvidersForWorkArea } from '../services/capabilityProviderRecommendations.js';

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

export function createWorkspaceCapabilitiesRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);

  router.get('/', async (req: Request, res: Response) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.header('x-request-id') || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.some(permission => ['organization.read', 'communication.read', 'relationship.read', 'customer.read', 'site.read', 'work.read', 'event.read', 'payment.read', 'situation.read'].includes(permission))) {
        return res.status(403).json({
          error: 'Forbidden',
          code: 'MISSING_PERMISSION',
          permission: 'a supported workspace capability read permission',
        });
      }

      const { data, error } = await db.from('integration_connections')
        .select('id,organization_id,provider_key,connector_key,display_name,status,sync_status,last_sync_at,last_error_code,access_scopes,configuration,credential_ciphertext')
        .eq('organization_id', tenant.organizationId)
        .in('status', ['ACTIVE', 'CONNECTED'])
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) {
        return res.status(500).json({
          error: 'Could not discover connected workspace capabilities',
          code: 'WORKSPACE_CAPABILITY_DISCOVERY_FAILED',
        });
      }

      const connections = (data ?? []) as WorkspaceConnectionProjection[];
      if (tenant.permissions.includes('communication.read')) {
        // Confirm there are saved rows without fetching any content. This check is tenant and
        // connection scoped, never run for ungranted/paused mailboxes, and fails closed.
        const eligible = connections.filter(canCheckSavedGmail).slice(0, 20);
        await Promise.all(eligible.map(async connection => {
          const saved = await db.from('communication_messages').select('id')
            .eq('organization_id', tenant.organizationId).eq('connection_id', connection.id)
            .eq('channel', 'EMAIL').limit(1).maybeSingle();
          if (!saved.error && saved.data) connection.has_saved_gmail = true;
        }));
      }
      const registry = discoverWorkspaceCapabilityRegistry(
        tenant.operatingContext.capabilities,
        connections,
        tenant.permissions,
      );
      if (tenant.permissions.includes('organization.read')&&getSheetsPickerPublicConfig()&&sheetsPickerEnabled(tenant.organizationId)) {
        const linked=connections.filter(c=>c.status==='ACTIVE'&&c.provider_key==='GOOGLE_WORKSPACE'&&c.access_scopes?.read===true&&
          typeof (c.configuration?.provider_identity as {subject?:unknown}|undefined)?.subject==='string');
        if(linked.length){
          const saved=await db.from('google_sheets_picker_snapshots').select('connection_id,google_subject,read_at')
            .eq('organization_id',tenant.organizationId).in('connection_id',linked.map(c=>c.id));
          const kept=await db.from('google_sheets_picker_files').select('connection_id,google_subject,opened_at,added_at')
            .eq('organization_id',tenant.organizationId).in('connection_id',linked.map(c=>c.id));
          if(!saved.error&&!kept.error){
            const mayManage=tenant.permissions.includes('organization.manage');
            for(const connection of linked){
              const subject=(connection.configuration!.provider_identity as {subject:string}).subject;
              const file=kept.data?.find(f=>f.connection_id===connection.id&&f.google_subject===subject);
              const snap=saved.data?.find(s=>s.connection_id===connection.id&&s.google_subject===subject);
              const proof=file||snap?{read_at:(file?.opened_at??file?.added_at??snap?.read_at??null) as string|null}:null;
              if(!proof&&!mayManage)continue;
              const capability:WorkspaceCapability={key:'google.sheets',label:'Google Sheets',providerKey:'GOOGLE_WORKSPACE',
                connectionId:connection.id,connectionName:connection.display_name||'Google',rendererKey:'connected-records',
                resourceKeys:['google_sheets_picker'],access:'READ',requiredPermission:'organization.read',lastSyncAt:proof?.read_at??null};
              const entry:WorkspaceCapabilityRegistryEntry={...capability,kind:'CONNECTED',enabled:true,readiness:proof?'AVAILABLE':'PARTIAL',
                authorized:true,supportedWorkflows:['google_sheets_picker'],missingWorkflows:proof?[]:['SHEETS_PICKER_CHOOSE_FILE'],
                explanation:proof?'Your chosen spreadsheets are ready to open and edit.':'Choose the spreadsheets this workspace should open.',sheetsPicker:true};
              for(const entries of [registry.entries, registry.connectedCapabilities]){
                const i=entries.findIndex(e=>e.key===capability.key&&e.connectionId===connection.id);
                if(i!==-1)entries.splice(i,1);
              }
              registry.entries.push(entry);
              if(proof)registry.connectedCapabilities.push(capability);
            }
          }
        }
      }
      if (tenant.permissions.includes('work.assign')) {
        for (const connection of connections.filter(c => c.provider_key === 'GOOGLE_WORKSPACE' && c.status === 'ACTIVE' && c.access_scopes?.read === true &&
          c.credential_ciphertext && calendarAllowed(c.configuration, tenant.organizationId))) {
          const capability: WorkspaceCapability = { key: 'google.calendar', label: 'Google Calendar', providerKey: 'GOOGLE_WORKSPACE', connectionId: connection.id,
            connectionName: connection.display_name || 'Google', rendererKey: 'connected-records', resourceKeys: ['google_calendar'], access: 'READ',
            requiredPermission: 'work.assign', lastSyncAt: null };
          registry.connectedCapabilities.push(capability);
          registry.entries.push({ ...capability, kind: 'CONNECTED', enabled: true, readiness: 'AVAILABLE', authorized: true,
            supportedWorkflows: ['google_calendar'], missingWorkflows: [], explanation: 'Your business calendar opens here.' });
        }
      }
      const requestedCapabilityKey = typeof req.query.capabilityKey === 'string'
        ? req.query.capabilityKey
        : '';
      const workArea = registry.nativeCapabilities.find(area => area.key === requestedCapabilityKey && area.enabled && area.authorized && area.readiness !== 'NOT_AVAILABLE');
      const providerRecommendations = workArea
        ? recommendProvidersForWorkArea(workArea.key, connections, tenant.permissions)
        : [];
      const toolGuidance = workArea
        ? buildWorkAreaToolGuidance([workArea], connections, tenant.permissions)[0] ?? null
        : null;
      return res.json({
        organizationId: tenant.organizationId,
        capabilities: registry.connectedCapabilities,
        registry,
        providerRecommendations,
        toolGuidance,
        generatedAt: new Date().toISOString(),
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403)
          .json({ error: error.message, code: error.code });
      }
      return res.status(500).json({
        error: 'Could not discover connected workspace capabilities',
        code: 'WORKSPACE_CAPABILITY_DISCOVERY_FAILED',
      });
    }
  });

  return router;
}
