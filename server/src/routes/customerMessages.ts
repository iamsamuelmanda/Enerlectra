import express, { Router, type Request, type Response } from 'express';
import { smsLiveAllowed } from '../services/liveSending.js';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { decryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { resolveTrustedConnector } from '../services/trustedConnectorRegistry.js';
import { isSmsProvider, sendSmsThroughConnection, smsEnvironment, SMS_PROVIDER_KEYS } from '../services/smsDispatch.js';
import {
  isWhatsAppCustomerServiceWindowOpen, sendWhatsAppTemplateMessage, sendWhatsAppTextMessage,
} from '../services/whatsappOutboundMessaging.js';
import {
  maskPhoneNumber, normalizeMobileNumber,
  smsDeliveryStatus, zambiaMobileOperator, SMS_MAX_LENGTH,
} from '../services/smsOutboundMessaging.js';
import {
  composeCollectionReminder, composePaygoPaymentReceived, composeLifecycleUpdate, composeWarrantyClaimUpdate, composeWarrantyCoverageExpiry,
  CUSTOMER_NOTICE_CHANNELS, CUSTOMER_NOTICE_PURPOSES, CustomerNoticeError, isWithinCustomerMessagingHours,
  whatsappTemplateFor, type ComposedNotice, type CustomerNoticeChannel, type CustomerNoticePurpose,
} from '../services/customerNotices.js';

/**
 * Customer notices for collections and warranty.
 *
 * Staff choose a record (a collection obligation, a warranty claim or a
 * warranty coverage) and a channel. The message text is always composed on
 * the server from that record, so a notice can never carry arbitrary text.
 * Each send is gated by the record's capability and permissions, by the
 * customer's recorded opt-outs, by Lusaka daytime hours, by an optional
 * test allow-list, and by an idempotency key.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/;
const SMS_PROVIDER_KEY = 'AFRICAS_TALKING_SMS';
const WHATSAPP_PROVIDER_KEY = 'WHATSAPP_BUSINESS';
const MESSAGE_FIELDS = 'id,contact_id,connection_id,channel,direction,message_type,text_body,delivery_status,provider_message_id,occurred_at,provenance';

type Tenant = Awaited<ReturnType<ReturnType<typeof createTenantContextResolver>['resolve']>>;
type ChannelState = {
  channel: CustomerNoticeChannel;
  available: boolean;
  reason: string | null;
  mode?: 'SMS' | 'WHATSAPP_TEXT' | 'WHATSAPP_TEMPLATE';
  connectionId?: string;
  environment?: 'sandbox' | 'live';
  recipientPhone?: string;
  template?: { name: string; language: string } | null;
};
type Prepared = {
  purpose: CustomerNoticePurpose;
  sourceId: string;
  version: string;
  customer: { id: string; name: string; phoneE164: string | null };
  notice: ComposedNotice;
  optOuts: Array<{ id: string; channel: string; recorded_at: string; reason: string | null }>;
  channels: ChannelState[];
  withinHours: boolean;
  whatsappConnection: any | null;
  whatsappContact: any | null;
  smsConnection: any | null;
};

class RouteError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

function recipientAllowList(): Set<string> | null {
  const raw = process.env.CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS;
  if (!raw || !raw.trim()) return null;
  const numbers = raw.split(',').map((value) => normalizeMobileNumber(value.trim())).filter(Boolean) as string[];
  return new Set(numbers);
}

function configurationOf(connection: any): Record<string, any> {
  return connection?.configuration && typeof connection.configuration === 'object' && !Array.isArray(connection.configuration)
    ? connection.configuration : {};
}

export type CustomerMessagesRouterOptions = {
  /** Clock for quiet hours and the WhatsApp window; tests pass a fixed time. */
  now?: () => Date;
  /** Provider HTTP client; tests pass a stub so nothing leaves the machine. */
  fetcher?: typeof fetch;
  /** Isolated integration fixtures may exercise templates; hosted notices are verified-chat replies only. */
  testWhatsAppEnabled?: boolean;
};

export function createCustomerMessagesRouter(authDb: SupabaseClient, serviceDb: SupabaseClient = authDb, options: CustomerMessagesRouterOptions = {}) {
  const router = Router();
  const clock = options.now ?? (() => new Date());
  const fetcher = options.fetcher ?? fetch;
  const whatsappEnabled = options.testWhatsAppEnabled === true && Boolean(options.fetcher);
  const resolveTenant = createTenantContextResolver(authDb);

  async function tenant(req: Request): Promise<Tenant> {
    const authorization = req.headers.authorization;
    const accessToken = typeof authorization === 'string' && authorization.startsWith('Bearer ')
      ? authorization.slice(7).trim() : '';
    return resolveTenant.resolve({
      accessToken,
      organizationId: req.header('x-organization-id') || undefined,
      correlationId: req.header('x-correlation-id') || randomUUID(),
      requestId: req.header('x-request-id') || randomUUID(),
      source: 'api',
    });
  }

  function fail(error: unknown, res: Response, fallbackCode: string, fallbackMessage: string) {
    if (error instanceof TenantContextError) {
      return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
    }
    if (error instanceof RouteError) return res.status(error.status).json({ error: error.message, code: error.code });
    if (error instanceof CustomerNoticeError) {
      return res.status(409).json({ error: 'This record has nothing to tell the customer right now', code: error.code });
    }
    return res.status(500).json({ error: fallbackMessage, code: fallbackCode });
  }

  function authorizePurpose(context: Tenant, purpose: CustomerNoticePurpose) {
    const has = (permission: string) => context.permissions.includes(permission);
    if (!has('communication.send')) {
      throw new RouteError(403, 'MISSING_PERMISSION', 'Messaging customers requires communication.send');
    }
    const lifecycleCapability={INSTALLATION_STATUS_UPDATE:'INSTALLATION',COMMISSIONING_STATUS_UPDATE:'COMMISSIONING',SERVICE_VISIT_STATUS_UPDATE:'FIELD_SERVICE'} as const;
    if(purpose in lifecycleCapability){
      const capability=lifecycleCapability[purpose as keyof typeof lifecycleCapability];
      if(!context.operatingContext.capabilities.includes(capability))throw new RouteError(409,'CAPABILITY_NOT_ENABLED','This work area is not enabled');
      if(!has('customer.read')||!has('work.read')||!has('site.read')||(!has('work.assign')&&!has('organization.manage')))
        throw new RouteError(403,'MISSING_PERMISSION','A coordinator with access to the customer and job must send this update');
      return;
    }
    if (purpose === 'PAYGO_PAYMENT_RECEIVED') {
      if (!context.operatingContext.capabilities.includes('PAYGO')) {
        throw new RouteError(409, 'CAPABILITY_NOT_ENABLED', 'PAYGo is not enabled for this workspace');
      }
      if (!has('customer.read')) throw new RouteError(403, 'MISSING_PERMISSION', 'Payment confirmations require customer.read');
      return;
    }
    if (purpose === 'COLLECTION_PAYMENT_REMINDER') {
      if (!context.operatingContext.capabilities.includes('COLLECTIONS')) {
        throw new RouteError(409, 'CAPABILITY_NOT_ENABLED', 'Collections is not enabled for this workspace');
      }
      if (!has('organization.manage')) {
        throw new RouteError(403, 'MISSING_FINANCIAL_AUTHORITY', 'Payment reminders require financial authority');
      }
      return;
    }
    if (!context.operatingContext.capabilities.includes('WARRANTY')) {
      throw new RouteError(409, 'CAPABILITY_NOT_ENABLED', 'Warranty is not enabled for this workspace');
    }
    if (!has('customer.read')) throw new RouteError(403, 'MISSING_PERMISSION', 'Warranty notices require customer.read');
    if (purpose === 'WARRANTY_COVERAGE_EXPIRY' && !has('asset.read')) {
      throw new RouteError(403, 'MISSING_PERMISSION', 'Warranty coverage notices require asset.read');
    }
  }

  async function loadCustomer(organizationId: string, customerId: unknown) {
    if (typeof customerId !== 'string' || !UUID.test(customerId)) {
      throw new RouteError(409, 'CUSTOMER_NOTICE_CUSTOMER_MISSING', 'This record is not linked to a customer');
    }
    const { data, error } = await serviceDb.from('customers').select('id,name,phone,status')
      .eq('organization_id', organizationId).eq('id', customerId).maybeSingle();
    if (error) throw error;
    if (!data) throw new RouteError(409, 'CUSTOMER_NOTICE_CUSTOMER_MISSING', 'This record is not linked to a customer');
    return data as { id: string; name: string | null; phone: string | null; status: string | null };
  }

  async function organizationName(organizationId: string) {
    const { data, error } = await serviceDb.from('organizations').select('name').eq('id', organizationId).maybeSingle();
    if (error) throw error;
    return typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : 'your service provider';
  }

  async function composeFor(context: Tenant, purpose: CustomerNoticePurpose, sourceId: string, now: Date) {
    const organizationId = context.organizationId;
    if(purpose==='INSTALLATION_STATUS_UPDATE'||purpose==='COMMISSIONING_STATUS_UPDATE'||purpose==='SERVICE_VISIT_STATUS_UPDATE'){
      const table=purpose==='INSTALLATION_STATUS_UPDATE'?'installation_orders':purpose==='COMMISSIONING_STATUS_UPDATE'?'commissioning_runs':'field_service_orders';
      const columns=purpose==='COMMISSIONING_STATUS_UPDATE'?'id,site_id,installation_order_id,status':purpose==='SERVICE_VISIT_STATUS_UPDATE'?'id,customer_id,site_id,status,scheduled_start':'id,customer_id,site_id,status';
      const {data:raw,error}=await serviceDb.from(table).select(columns).eq('organization_id',organizationId).eq('id',sourceId).maybeSingle();
      if(error)throw error;if(!raw)throw new RouteError(404,'CUSTOMER_NOTICE_SOURCE_NOT_FOUND','Work record not found');
      const data=raw as unknown as {customer_id?:string;site_id?:string;installation_order_id?:string;status:string;scheduled_start?:string};
      let customerId=data.customer_id;
      if(data.site_id){
        const {data:site,error:siteError}=await serviceDb.from('sites').select('id,customer_id').eq('organization_id',organizationId).eq('id',data.site_id).maybeSingle();
        if(siteError)throw siteError;if(!site||(customerId&&site.customer_id&&customerId!==site.customer_id))throw new RouteError(409,'CUSTOMER_NOTICE_CUSTOMER_MISSING','Confirm which customer this work is for');
        // Commissioning has no direct customer column. Only its own site can identify the recipient.
        if(purpose==='COMMISSIONING_STATUS_UPDATE'){
          customerId=site.customer_id;
          if(data.installation_order_id){
            const {data:installation,error:installError}=await serviceDb.from('installation_orders').select('customer_id,site_id').eq('organization_id',organizationId).eq('id',data.installation_order_id).maybeSingle();
            if(installError)throw installError;
            if(!installation||installation.site_id!==data.site_id||(installation.customer_id&&installation.customer_id!==customerId))throw new RouteError(409,'CUSTOMER_NOTICE_CUSTOMER_MISSING','Confirm the linked installation and customer');
          }
        }
      }
      const customer=await loadCustomer(organizationId,customerId);
      let equipmentRecorded=false;
      if(purpose==='INSTALLATION_STATUS_UPDATE'&&!['INSTALLED','CANCELLED'].includes(data.status)){
        const {data:delivery,error:deliveryError}=await serviceDb.from('quote_installation_deliveries').select('delivery_id').eq('organization_id',organizationId).eq('installation_id',sourceId).maybeSingle();
        if(deliveryError)throw deliveryError;equipmentRecorded=Boolean(delivery?.delivery_id);
      }
      return {customer,notice:composeLifecycleUpdate({purpose,customerName:customer.name??'',organizationName:await organizationName(organizationId),status:data.status,scheduledStart:data.scheduled_start,equipmentRecorded})};
    }
    if (purpose === 'COLLECTION_PAYMENT_REMINDER') {
      const { data, error } = await serviceDb.from('collection_obligations')
        .select('id,customer_id,description,amount_due,amount_allocated,currency,due_at,status')
        .eq('organization_id', organizationId).eq('id', sourceId).maybeSingle();
      if (error) throw error;
      if (!data) throw new RouteError(404, 'CUSTOMER_NOTICE_SOURCE_NOT_FOUND', 'Payment obligation not found');
      const customer = await loadCustomer(organizationId, data.customer_id);
      const notice = composeCollectionReminder({
        customerName: customer.name ?? '', organizationName: await organizationName(organizationId),
        description: data.description ?? '', amountDue: Number(data.amount_due), amountAllocated: Number(data.amount_allocated ?? 0),
        currency: data.currency ?? 'ZMW', dueAt: data.due_at ?? null, status: data.status,
      }, now);
      return { customer, notice };
    }
    if (purpose === 'PAYGO_PAYMENT_RECEIVED') {
      const { data, error } = await serviceDb.from('paygo_payments').select('id,account_id,amount,currency,payment_check_id')
        .eq('organization_id', organizationId).eq('id', sourceId).maybeSingle();
      if (error) throw error;
      if (!data) throw new RouteError(404, 'CUSTOMER_NOTICE_SOURCE_NOT_FOUND', 'PAYGo payment not found');
      if(data.payment_check_id){
        const {data:check,error:checkError}=await serviceDb.from('payment_reconciliation_cases').select('details').eq('organization_id',organizationId).eq('id',data.payment_check_id).maybeSingle();
        if(checkError)throw checkError;
        if(!check||check.details?.statementEvidence?.status==='REVERSED')throw new RouteError(409,'CUSTOMER_NOTICE_PAYMENT_NOT_CURRENT','Review this payment before sending an update');
      }

      const { data: account, error: accountError } = await serviceDb.from('paygo_accounts').select('id,customer_id')
        .eq('organization_id', organizationId).eq('id', data.account_id).maybeSingle();
      if (accountError) throw accountError;
      const { data: tokens, error: tokenError } = await serviceDb.from('paygo_tokens').select('id')
        .eq('organization_id', organizationId).eq('payment_id', sourceId).in('delivery_status', ['SENT', 'CONFIRMED']).limit(1);
      if (tokenError) throw tokenError;
      const customer = await loadCustomer(organizationId, account?.customer_id);
      const notice = composePaygoPaymentReceived({
        customerName: customer.name ?? '', organizationName: await organizationName(organizationId),
        amount: Number(data.amount), currency: data.currency ?? 'ZMW', tokenSent: (tokens ?? []).length > 0,
      });
      return { customer, notice };
    }
    if (purpose === 'WARRANTY_CLAIM_UPDATE') {
      const { data, error } = await serviceDb.from('warranty_claims').select('id,customer_id,title,status')
        .eq('organization_id', organizationId).eq('id', sourceId).maybeSingle();
      if (error) throw error;
      if (!data) throw new RouteError(404, 'CUSTOMER_NOTICE_SOURCE_NOT_FOUND', 'Warranty claim not found');
      const customer = await loadCustomer(organizationId, data.customer_id);
      const notice = composeWarrantyClaimUpdate({
        customerName: customer.name ?? '', organizationName: await organizationName(organizationId),
        title: data.title ?? '', status: data.status,
      });
      return { customer, notice };
    }
    const { data, error } = await serviceDb.from('asset_warranty_coverages')
      .select('id,asset_id,coverage_type,ends_on,status,asset:assets(id,customer_id,asset_type,manufacturer,model)')
      .eq('organization_id', organizationId).eq('id', sourceId).maybeSingle();
    if (error) throw error;
    if (!data) throw new RouteError(404, 'CUSTOMER_NOTICE_SOURCE_NOT_FOUND', 'Warranty coverage not found');
    const asset: any = Array.isArray(data.asset) ? data.asset[0] : data.asset;
    const customer = await loadCustomer(organizationId, asset?.customer_id);
    const equipment = [asset?.manufacturer, asset?.model].filter((part) => typeof part === 'string' && part.trim()).join(' ')
      || (typeof asset?.asset_type === 'string' ? asset.asset_type.toLowerCase().replace(/_/g, ' ') : 'equipment');
    const notice = composeWarrantyCoverageExpiry({
      customerName: customer.name ?? '', organizationName: await organizationName(organizationId),
      coverageType: data.coverage_type ?? 'warranty', equipment, endsOn: data.ends_on, status: data.status,
    }, now);
    return { customer, notice };
  }

  async function prepare(context: Tenant, purpose: CustomerNoticePurpose, sourceId: string): Promise<Prepared> {
    const now = clock();
    authorizePurpose(context, purpose);
    const organizationId = context.organizationId;
    const { customer, notice } = await composeFor(context, purpose, sourceId, now);
    const phoneE164 = normalizeMobileNumber(customer.phone);

    const { data: optOutRows, error: optOutError } = await serviceDb.from('customer_message_opt_outs')
      .select('id,channel,reason,recorded_at').eq('organization_id', organizationId)
      .eq('customer_id', customer.id).is('withdrawn_at', null);
    if (optOutError) throw optOutError;
    const optOuts = (optOutRows ?? []) as Prepared['optOuts'];
    const optedOut = (channel: CustomerNoticeChannel) => optOuts.some((row) => row.channel === 'ALL' || row.channel === channel);

    const { data: connectionRows, error: connectionError } = await serviceDb.from('integration_connections')
      .select('id,provider_key,status,credential_ciphertext,configuration,access_scopes,updated_at')
      .eq('organization_id', organizationId).in('provider_key', [...SMS_PROVIDER_KEYS, WHATSAPP_PROVIDER_KEY]).eq('status', 'ACTIVE');
    if (connectionError) throw connectionError;
    const connections = (connectionRows ?? []).filter((row: any) => Boolean(row.credential_ciphertext));
    // One SMS route per company: the business phone or its own SMS account. Prefer one that is live.
    const smsCandidates = connections.filter((row: any) => isSmsProvider(row.provider_key));
    const smsConnection = smsCandidates.find((row: any) => smsEnvironment(row) === 'live' && smsLiveAllowed(row).allowed) ?? smsCandidates[0] ?? null;
    const whatsappConnections = connections.filter((row: any) => {
      if (row.provider_key !== WHATSAPP_PROVIDER_KEY || row.access_scopes?.read !== true) return false;
      const configuration = configurationOf(row);
      const scopes = Array.isArray(configuration.granted_provider_scopes) ? configuration.granted_provider_scopes : [];
      return typeof configuration.phone_number_id === 'string' && scopes.includes('whatsapp_business_messaging');
    });
    const whatsappConnection=whatsappConnections.length===1?whatsappConnections[0]:null;

    const channels: ChannelState[] = [];
    // SMS
    if (optedOut('SMS')) channels.push({ channel: 'SMS', available: false, reason: 'CUSTOMER_OPTED_OUT' });
    else if (!phoneE164) channels.push({ channel: 'SMS', available: false, reason: 'CUSTOMER_PHONE_MISSING' });
    else if (!smsConnection) channels.push({ channel: 'SMS', available: false, reason: 'SMS_PROVIDER_NOT_CONNECTED' });
    else if (notice.text.length > SMS_MAX_LENGTH) channels.push({ channel: 'SMS', available: false, reason: 'SMS_TEXT_TOO_LONG' });
    else {
      const environment = smsEnvironment(smsConnection);
      // Live SMS goes out once this company's own account has passed its live test.
      const live = environment === 'live' ? smsLiveAllowed(smsConnection) : { allowed: true, reason: null };
      channels.push(!live.allowed
        ? { channel: 'SMS', available: false, reason: live.reason ?? 'SMS_LIVE_TEST_REQUIRED' }
        : { channel: 'SMS', available: true, reason: null, mode: 'SMS', connectionId: smsConnection.id, environment });
    }

    // WhatsApp
    let whatsappContact: any = null;
    if (optedOut('WHATSAPP')) channels.push({ channel: 'WHATSAPP', available: false, reason: 'CUSTOMER_OPTED_OUT' });
    else if (!whatsappEnabled && !context.permissions.includes('communication.read')) channels.push({channel:'WHATSAPP',available:false,reason:'WHATSAPP_OUTBOUND_DISABLED'});
    else if (!whatsappConnection) channels.push({ channel: 'WHATSAPP', available: false, reason: 'WHATSAPP_NOT_CONNECTED_FOR_SENDING' });
    else {
      const { data: verifiedContacts, error: contactError } = await serviceDb.from('communication_contacts')
        .select('id,external_contact_id,customer_id,verification_status')
        .eq('organization_id', organizationId).eq('connection_id', whatsappConnection.id)
        .eq('channel', 'WHATSAPP').eq('customer_id', customer.id).eq('verification_status', 'VERIFIED');
      if (contactError) throw contactError;
      const matching=(verifiedContacts??[]).filter((row:any)=>/^wa:[1-9][0-9]{7,14}$/.test(String(row.external_contact_id)));
      whatsappContact=matching.length===1?matching[0]:null;
      // A live status reply never invents a contact, chooses between multiple
      // contacts or sends to a number that conflicts with the saved customer.
      if(!whatsappEnabled&&whatsappContact&&phoneE164&&'+'+String(whatsappContact.external_contact_id).slice(3)!==phoneE164)whatsappContact=null;
      let windowOpen = false;
      if (whatsappContact) {
        const { data: lastInbound, error: windowError } = await serviceDb.from('communication_messages')
          .select('occurred_at').eq('organization_id', organizationId)
          .eq('connection_id', whatsappConnection.id).eq('contact_id', whatsappContact.id)
          .eq('channel', 'WHATSAPP').eq('direction', 'INBOUND')
          .order('occurred_at', { ascending: false }).limit(1).maybeSingle();
        if (windowError) throw windowError;
        windowOpen = isWhatsAppCustomerServiceWindowOpen(lastInbound?.occurred_at, now.getTime());
      }
      const template = whatsappTemplateFor(purpose, configurationOf(whatsappConnection));
      if(!whatsappEnabled&&!whatsappContact){
        channels.push({channel:'WHATSAPP',available:false,reason:'WHATSAPP_OUTBOUND_DISABLED'});
      } else if (!whatsappContact && !phoneE164) {
        channels.push({ channel: 'WHATSAPP', available: false, reason: 'CUSTOMER_PHONE_MISSING' });
      } else if (windowOpen) {
        channels.push({ channel: 'WHATSAPP', available: true, reason: null, mode: 'WHATSAPP_TEXT', connectionId: whatsappConnection.id, template:null,recipientPhone:maskPhoneNumber('+'+String(whatsappContact.external_contact_id).slice(3)) });
      } else if (template&&whatsappEnabled) {
        channels.push({ channel: 'WHATSAPP', available: true, reason: null, mode: 'WHATSAPP_TEMPLATE', connectionId: whatsappConnection.id, template });
      } else {
        channels.push({ channel: 'WHATSAPP', available: false, reason: 'WHATSAPP_TEMPLATE_REQUIRED', connectionId: whatsappConnection.id, template: null });
      }
    }

    const version=createHash('sha256').update(JSON.stringify([organizationId,customer.id,purpose,sourceId,notice.text,phoneE164,whatsappContact?.id??null,whatsappContact?.external_contact_id??null])).digest('hex');
    return {
      purpose, sourceId, version,
      customer: { id: customer.id, name: customer.name ?? '', phoneE164 },
      notice, optOuts, channels, withinHours: isWithinCustomerMessagingHours(now),
      whatsappConnection, whatsappContact, smsConnection,
    };
  }

  /**
   * Free path that works with nothing connected: the staff member sends the message
   * from their own phone (WhatsApp or SMS app opens with the message filled in).
   * Only the links for channels the customer has not opted out of are offered.
   */
  function phoneHandoff(prepared: Prepared) {
    const phone = prepared.customer.phoneE164;
    if (!phone) return { available: false, reason: 'CUSTOMER_PHONE_MISSING', whatsappUrl: null, smsUrl: null };
    const optedOut = (channel: CustomerNoticeChannel) => prepared.optOuts.some((row) => row.channel === 'ALL' || row.channel === channel);
    const text = encodeURIComponent(prepared.notice.text);
    const whatsappUrl = optedOut('WHATSAPP') ? null : 'https://wa.me/' + phone.slice(1) + '?text=' + text;
    const smsUrl = optedOut('SMS') ? null : 'sms:' + phone + '?body=' + text;
    return whatsappUrl || smsUrl
      ? { available: true, reason: null, whatsappUrl, smsUrl }
      : { available: false, reason: 'CUSTOMER_OPTED_OUT', whatsappUrl: null, smsUrl: null };
  }

  // Staff confirm they sent the prepared message from their own phone. Nothing goes
  // through a provider; the message is kept in the customer's history with who sent it.
  function verifyPreview(req:Request,prepared:Prepared,channel:CustomerNoticeChannel,hostedSend:boolean){
    const includeStatusLink=req.body?.includeStatusLink===true;
    if(includeStatusLink&&(!hostedSend||channel!=='WHATSAPP'))throw new RouteError(422,'CUSTOMER_STATUS_CHANNEL_REQUIRED','Share this status link from the verified WhatsApp conversation.');
    const expected=req.body?.expectedVersion;
    const lifecycle=['INSTALLATION_STATUS_UPDATE','COMMISSIONING_STATUS_UPDATE','SERVICE_VISIT_STATUS_UPDATE'].includes(prepared.purpose);
    if((expected!==undefined||lifecycle||includeStatusLink||hostedSend&&channel==='WHATSAPP'&&!whatsappEnabled&&prepared.channels.some(c=>c.channel==='WHATSAPP'&&c.available))&&expected!==prepared.version)
      throw new RouteError(409,'CUSTOMER_NOTICE_PREVIEW_CHANGED','This update changed. Review the current message before sending.');
    if(expected!==undefined){
      const key=String(req.header('idempotency-key')||req.body?.idempotencyKey||'');
      if(key!==(hostedSend?'notice:':'phone:')+prepared.version+':'+channel+(includeStatusLink?':status':''))
        throw new RouteError(409,'CUSTOMER_NOTICE_IDEMPOTENCY_CONFLICT','Review the current update before sending.');
    }
  }
  router.post('/sent-from-phone', async (req, res) => {
    try {
      const context = await tenant(req);
      const purpose = readPurpose(req.body?.purpose);
      const sourceId = readSourceId(req.body?.sourceId);
      const channel = String(req.body?.channel ?? '').toUpperCase() as CustomerNoticeChannel;
      if (!(CUSTOMER_NOTICE_CHANNELS as readonly string[]).includes(channel)) {
        throw new RouteError(400, 'CUSTOMER_NOTICE_CHANNEL_INVALID', 'Choose SMS or WhatsApp');
      }
      const idempotencyKey = String(req.header('idempotency-key') || req.body?.idempotencyKey || '');
      if (!IDEMPOTENCY_KEY.test(idempotencyKey)) {
        throw new RouteError(400, 'CUSTOMER_NOTICE_IDEMPOTENCY_KEY_REQUIRED', 'An idempotency key is required');
      }
      const prepared = await prepare(context, purpose, sourceId);
      verifyPreview(req,prepared,channel,false);
      const handoff = phoneHandoff(prepared);
      if (!handoff.available || !(channel === 'SMS' ? handoff.smsUrl : handoff.whatsappUrl)) {
        throw new RouteError(409, handoff.reason === 'CUSTOMER_PHONE_MISSING' ? 'CUSTOMER_PHONE_MISSING' : 'CUSTOMER_OPTED_OUT',
          handoff.reason === 'CUSTOMER_PHONE_MISSING' ? 'Add a mobile number to the customer record first' : 'The customer asked not to get messages there');
      }
      const { data: existing, error: existingError } = await serviceDb.from('communication_messages').select(MESSAGE_FIELDS)
        .eq('organization_id', context.organizationId).eq('idempotency_key', idempotencyKey).maybeSingle();
      if (existingError) throw existingError;
      if (existing) {
        const p = existing.provenance ?? {};
        if (existing.channel !== channel || p.notice_purpose !== purpose || p.notice_source_id !== sourceId || p.send_mode !== 'STAFF_PHONE' || existing.text_body!==prepared.notice.text) {
          throw new RouteError(409, 'CUSTOMER_NOTICE_IDEMPOTENCY_CONFLICT', 'Idempotency key was already used for a different message');
        }
        return res.json({ message: existing, alreadySubmitted: true });
      }
      const phone = prepared.customer.phoneE164!;
      const externalId = channel === 'SMS' ? 'sms:' + phone : 'wa:' + phone.slice(1);
      // Contacts without a provider connection are this organisation's own phone contacts.
      const contactQuery = () => serviceDb.from('communication_contacts').select('id,customer_id,verification_status')
        .eq('organization_id', context.organizationId).is('connection_id', null).eq('channel', channel).eq('external_contact_id', externalId).maybeSingle();
      let { data: contact, error: contactError } = await contactQuery();
      if (contactError) throw contactError;
      if (!contact) {
        const created = await serviceDb.from('communication_contacts').insert({
          organization_id: context.organizationId, connection_id: null, channel, external_contact_id: externalId,
          customer_id: prepared.customer.id, display_name: prepared.customer.name || null,
          verification_status: 'VERIFIED', verified_by_actor_id: context.actorId, verified_at: new Date().toISOString(),
          metadata: { source: 'CUSTOMER_RECORD_PHONE' },
        }).select('id,customer_id,verification_status').single();
        if (created.error?.code === '23505') ({ data: contact, error: contactError } = await contactQuery());
        else ({ data: contact, error: contactError } = created);
        if (contactError || !contact) throw contactError ?? new Error('CUSTOMER_NOTICE_CONTACT_CREATE_FAILED');
      }
      if (contact.customer_id && contact.customer_id !== prepared.customer.id) {
        throw new RouteError(409, 'CUSTOMER_NOTICE_PHONE_BELONGS_TO_ANOTHER_CUSTOMER', 'This phone number is linked to another customer');
      }
      const { data: saved, error: saveError } = await serviceDb.from('communication_messages').insert({
        organization_id: context.organizationId, connection_id: null, contact_id: contact.id,
        channel, direction: 'OUTBOUND', provider_message_id: null, idempotency_key: idempotencyKey,
        message_type: 'text', text_body: prepared.notice.text, content: { type: 'text', text: { body: prepared.notice.text } },
        delivery_status: 'SENT', occurred_at: new Date().toISOString(),
        provenance: { source: 'ENERLECTRA_CUSTOMER_NOTICE', send_mode: 'STAFF_PHONE', actor_id: context.actorId,
          notice_purpose: purpose, notice_source_id: sourceId, notice_version:prepared.version, customer_id: prepared.customer.id,
          idempotency_key: idempotencyKey, confirmed_by_staff: true },
      }).select(MESSAGE_FIELDS).single();
      if (saveError?.code === '23505') {
        const { data: raced } = await serviceDb.from('communication_messages').select(MESSAGE_FIELDS)
          .eq('organization_id', context.organizationId).eq('idempotency_key', idempotencyKey).maybeSingle();
        if (raced&&raced.channel===channel&&raced.provenance?.notice_purpose===purpose&&raced.provenance?.notice_source_id===sourceId&&raced.provenance?.send_mode==='STAFF_PHONE'&&raced.text_body===prepared.notice.text) return res.json({ message: raced, alreadySubmitted: true });
      }
      if (saveError || !saved) throw saveError ?? new Error('CUSTOMER_NOTICE_PHONE_RECORD_FAILED');
      return res.status(201).json({ message: saved, sentFromPhone: true });
    } catch (error) {
      return fail(error, res, 'CUSTOMER_NOTICE_PHONE_RECORD_FAILED', 'Could not save the message to history');
    }
  });

  function readPurpose(value: unknown): CustomerNoticePurpose {
    const purpose = String(value ?? '').toUpperCase();
    if (!(CUSTOMER_NOTICE_PURPOSES as readonly string[]).includes(purpose)) {
      throw new RouteError(400, 'CUSTOMER_NOTICE_PURPOSE_INVALID', 'Choose a payment, warranty or service status update');
    }
    return purpose as CustomerNoticePurpose;
  }
  function readSourceId(value: unknown): string {
    const sourceId = String(value ?? '');
    if (!UUID.test(sourceId)) throw new RouteError(400, 'CUSTOMER_NOTICE_SOURCE_INVALID', 'A valid record id is required');
    return sourceId;
  }

  router.get('/options', async (req, res) => {
    try {
      const context = await tenant(req);
      const purpose = readPurpose(req.query.purpose);
      const sourceId = readSourceId(req.query.sourceId);
      const prepared = await prepare(context, purpose, sourceId);
      const {data:links,error:linkError}=await serviceDb.from('customer_status_check_links').select('id').eq('organization_id',context.organizationId)
        .eq('customer_id',prepared.customer.id).eq('purpose',purpose).eq('source_id',sourceId).is('revoked_at',null).limit(1);
      if(linkError)throw linkError;
      return res.json({
        canShareStatus:Boolean(prepared.whatsappContact&&prepared.channels.some(c=>c.channel==='WHATSAPP'&&c.available&&c.mode==='WHATSAPP_TEXT')),
        hasStatusLink:Boolean(links?.length),
        purpose, sourceId, version:prepared.version, organizationId:context.organizationId,
        customer: {
          id: prepared.customer.id, name: prepared.customer.name,
          phone: prepared.customer.phoneE164 ? maskPhoneNumber(prepared.customer.phoneE164) : null,
          operator: prepared.customer.phoneE164 ? zambiaMobileOperator(prepared.customer.phoneE164) : null,
        },
        text: prepared.notice.text,
        channels: prepared.channels.map(({ connectionId: _connectionId, ...rest }) => rest),
        fromPhone: phoneHandoff(prepared),
        optOuts: prepared.optOuts,
        withinHours: prepared.withinHours,
      });
    } catch (error) {
      return fail(error, res, 'CUSTOMER_NOTICE_OPTIONS_FAILED', 'Could not prepare the customer message');
    }
  });

  router.post('/status-links/revoke',async(req,res)=>{
    try{
      const context=await tenant(req),purpose=readPurpose(req.body?.purpose),sourceId=readSourceId(req.body?.sourceId);
      authorizePurpose(context,purpose);
      const {data,error}=await serviceDb.rpc('revoke_customer_status_checks',{p_org:context.organizationId,p_actor:context.actorId,p_purpose:purpose,p_source:sourceId});
      if(error)throw error;
      return res.json({revoked:Number(data??0)});
    }catch(error){return fail(error,res,'CUSTOMER_STATUS_REVOKE_FAILED','Could not stop access to the status links');}
  });

  async function findOrCreateContact(context: Tenant, prepared: Prepared, channel: CustomerNoticeChannel, connectionId: string, externalId: string) {
    if (channel === 'WHATSAPP' && prepared.whatsappContact) return prepared.whatsappContact;
    const { data: existing, error } = await serviceDb.from('communication_contacts')
      .select('id,external_contact_id,customer_id,verification_status')
      .eq('organization_id', context.organizationId).eq('connection_id', connectionId)
      .eq('channel', channel).eq('external_contact_id', externalId).maybeSingle();
    if (error) throw error;
    if (existing) {
      if (existing.customer_id && existing.customer_id !== prepared.customer.id) {
        throw new RouteError(409, 'CUSTOMER_NOTICE_PHONE_BELONGS_TO_ANOTHER_CUSTOMER', 'This phone number is linked to another customer');
      }
      if (existing.verification_status === 'REJECTED') {
        throw new RouteError(409, 'CUSTOMER_NOTICE_CONTACT_REJECTED', 'This phone number was rejected for this customer');
      }
      return existing;
    }
    const now = new Date().toISOString();
    const { data: created, error: createError } = await serviceDb.from('communication_contacts').insert({
      organization_id: context.organizationId, connection_id: connectionId, channel, external_contact_id: externalId,
      customer_id: prepared.customer.id, display_name: prepared.customer.name || null,
      verification_status: 'VERIFIED', verified_by_actor_id: context.actorId, verified_at: now,
      metadata: { source: 'CUSTOMER_RECORD_PHONE' },
    }).select('id,external_contact_id,customer_id,verification_status').single();
    if (createError?.code === '23505') {
      const { data: raced, error: racedError } = await serviceDb.from('communication_contacts')
        .select('id,external_contact_id,customer_id,verification_status')
        .eq('organization_id', context.organizationId).eq('connection_id', connectionId)
        .eq('channel', channel).eq('external_contact_id', externalId).maybeSingle();
      if (racedError) throw racedError;
      if (raced && (!raced.customer_id || raced.customer_id === prepared.customer.id)) return raced;
      throw new RouteError(409, 'CUSTOMER_NOTICE_PHONE_BELONGS_TO_ANOTHER_CUSTOMER', 'This phone number is linked to another customer');
    }
    if (createError || !created) throw createError ?? new Error('CUSTOMER_NOTICE_CONTACT_CREATE_FAILED');
    return created;
  }

  router.post('/send', async (req, res) => {
    let queuedId: string | null = null;
    let organizationId: string | null = null;
    try {
      const context = await tenant(req);
      organizationId = context.organizationId;
      const purpose = readPurpose(req.body?.purpose);
      const sourceId = readSourceId(req.body?.sourceId);
      const channel = String(req.body?.channel ?? '').toUpperCase() as CustomerNoticeChannel;
      if (!(CUSTOMER_NOTICE_CHANNELS as readonly string[]).includes(channel)) {
        throw new RouteError(400, 'CUSTOMER_NOTICE_CHANNEL_INVALID', 'Choose SMS or WhatsApp');
      }
      const idempotencyKey = String(req.header('idempotency-key') || req.body?.idempotencyKey || '');
      if (!IDEMPOTENCY_KEY.test(idempotencyKey)) {
        throw new RouteError(400, 'CUSTOMER_NOTICE_IDEMPOTENCY_KEY_REQUIRED', 'An idempotency key is required');
      }

      const prepared = await prepare(context, purpose, sourceId);
      const includeStatusLink=req.body?.includeStatusLink===true;
      verifyPreview(req,prepared,channel,true);
      const sameNotice=(row:any)=>row.channel===channel&&row.direction==='OUTBOUND'&&row.provenance?.notice_purpose===purpose
        &&row.provenance?.notice_source_id===sourceId&&row.provenance?.customer_id===prepared.customer.id
        &&(includeStatusLink?(row.provenance?.include_status_link===true&&row.provenance?.notice_version===prepared.version):
          (row.provenance?.include_status_link!==true&&row.text_body===prepared.notice.text));

      const { data: existing, error: existingError } = await serviceDb.from('communication_messages').select(MESSAGE_FIELDS)
        .eq('organization_id', context.organizationId).eq('idempotency_key', idempotencyKey).maybeSingle();
      if (existingError) throw existingError;
      if (existing) {
        const p = existing.provenance ?? {};
        if (!sameNotice(existing)) {
          throw new RouteError(409, 'CUSTOMER_NOTICE_IDEMPOTENCY_CONFLICT', 'Idempotency key was already used for a different message');
        }
        return res.json({ message: existing, alreadySubmitted: true,
          outcomeUnknown: ['QUEUED', 'UNKNOWN'].includes(existing.delivery_status), environment: p.environment ?? null });
      }

      const state = prepared.channels.find((item) => item.channel === channel)!;
      if (!state.available || !state.connectionId) {
        throw new RouteError(409, state.reason ?? 'CUSTOMER_NOTICE_CHANNEL_UNAVAILABLE', 'This channel cannot reach the customer right now');
      }
      if(includeStatusLink&&(channel!=='WHATSAPP'||state.mode!=='WHATSAPP_TEXT'||!prepared.whatsappContact))
        throw new RouteError(409,'CUSTOMER_STATUS_CHANNEL_REQUIRED','Share the link only from a verified customer conversation within its service window.');
      if (!prepared.withinHours) {
        throw new RouteError(409, 'CUSTOMER_NOTICE_OUTSIDE_HOURS', 'Customer messages can be sent between 07:00 and 20:00 Lusaka time');
      }

      // Recipient
      let recipientE164: string;
      if (channel === 'WHATSAPP' && prepared.whatsappContact) recipientE164 = '+' + String(prepared.whatsappContact.external_contact_id).slice(3);
      else if (prepared.customer.phoneE164) recipientE164 = prepared.customer.phoneE164;
      else throw new RouteError(409, 'CUSTOMER_PHONE_MISSING', 'The customer has no usable phone number');
      // A test list still limits WhatsApp and SMS accounts that have not passed their live test.
      const allowList = channel === 'SMS' && smsLiveAllowed(prepared.smsConnection).allowed ? null : recipientAllowList();
      if (allowList && !allowList.has(recipientE164)) {
        throw new RouteError(403, 'CUSTOMER_MESSAGING_RECIPIENT_NOT_ALLOWED', 'Customer messaging is limited to test numbers in this environment');
      }

      const externalId = channel === 'SMS' ? 'sms:' + recipientE164 : 'wa:' + recipientE164.slice(1);
      const contact = await findOrCreateContact(context, prepared, channel, state.connectionId, externalId);
      const connection = channel === 'SMS' ? prepared.smsConnection : prepared.whatsappConnection;
      const messageType = state.mode === 'WHATSAPP_TEMPLATE' ? 'template' : 'text';
      const content = state.mode === 'WHATSAPP_TEMPLATE'
        ? { type: 'template', template: { name: state.template!.name, language: state.template!.language, parameters: prepared.notice.templateParameters } }
        : { type: 'text', text: { body: prepared.notice.text } };
      const baseProvenance:Record<string,unknown> = {
        provider: connection.provider_key, source: 'ENERLECTRA_CUSTOMER_NOTICE', actor_id: context.actorId,
        notice_purpose: purpose, notice_source_id: sourceId, notice_version:prepared.version, customer_id: prepared.customer.id,include_status_link:includeStatusLink,
        send_mode: state.mode, environment: state.environment ?? null, idempotency_key: idempotencyKey,
      };
      const now = new Date().toISOString();
      const { data: queued, error: queueError } = await serviceDb.from('communication_messages').insert({
        organization_id: context.organizationId, connection_id: connection.id, contact_id: contact.id,
        channel, direction: 'OUTBOUND', provider_message_id: null, idempotency_key: idempotencyKey,
        message_type: messageType, text_body: prepared.notice.text, content, delivery_status: 'QUEUED', occurred_at: now,
        provenance: { ...baseProvenance, send_state: 'QUEUED' },
      }).select('id').single();
      if (queueError?.code === '23505') {
        const { data: raced, error: racedError } = await serviceDb.from('communication_messages').select(MESSAGE_FIELDS)
          .eq('organization_id', context.organizationId).eq('idempotency_key', idempotencyKey).maybeSingle();
        if (racedError) throw racedError;
        if (raced && sameNotice(raced)) {
          return res.json({ message: raced, alreadySubmitted: true,
            outcomeUnknown: ['QUEUED', 'UNKNOWN'].includes(raced.delivery_status), environment: raced.provenance?.environment ?? null });
        }
        if (!raced) throw new RouteError(409, 'CUSTOMER_NOTICE_ATTEMPT_UNRESOLVED', 'A previous attempt is still unconfirmed. Check message history before sending again.');
        throw new RouteError(409, 'CUSTOMER_NOTICE_IDEMPOTENCY_CONFLICT', 'Idempotency key was concurrently used for another message');
      }
      if (queueError || !queued?.id) throw queueError ?? new Error('CUSTOMER_NOTICE_QUEUE_FAILED');
      queuedId = queued.id;
      let sendText=prepared.notice.text;
      if(includeStatusLink){
        // The message is already durably claimed. A racing retry cannot issue
        // another link or make a second provider call.
        try{
          const token=randomBytes(32).toString('base64url');
          const {data:link,error:linkError}=await serviceDb.rpc('issue_customer_status_check',{p_org:context.organizationId,p_actor:context.actorId,p_message:queuedId,
            p_hash:createHash('sha256').update(token).digest('hex')});
          if(linkError||!link?.id)throw new Error('CUSTOMER_STATUS_ISSUE_FAILED');
          sendText+='\n\nCheck the latest status (private link, expires in 7 days): https://app.enerlectra.com/customer-update#'+token;
          baseProvenance.status_link_id=link.id;
          const {error:attachError}=await serviceDb.from('communication_messages').update({
            text_body:sendText,content:{type:'text',text:{body:sendText}},provenance:{...baseProvenance,send_state:'QUEUED'},
          }).eq('organization_id',context.organizationId).eq('id',queuedId);
          if(attachError)throw attachError;
        }catch{
          await serviceDb.from('communication_messages').update({delivery_status:'FAILED',provenance:{...baseProvenance,send_state:'NOT_SENT',error_code:'CUSTOMER_STATUS_ISSUE_FAILED'}})
            .eq('organization_id',context.organizationId).eq('id',queuedId);
          queuedId=null;throw new RouteError(409,'CUSTOMER_STATUS_ISSUE_FAILED','The private status link could not be prepared; no message was sent.');
        }
      }

      let credentials: Record<string, unknown>;
      try { credentials = decryptConnectorCredentials(connection.credential_ciphertext); }
      catch { throw new Error('CUSTOMER_NOTICE_CREDENTIAL_DECRYPT_FAILED'); }

      let providerMessageId: string;
      let extra: Record<string, unknown> = {};
      try {
        if (channel === 'SMS') {
          if (smsEnvironment(connection) !== state.environment) throw new Error('SMS_CONNECTION_ENVIRONMENT_MISMATCH');
          const sent = await sendSmsThroughConnection({ connection, recipientE164, text: prepared.notice.text, messageId: queued.id }, fetcher);
          providerMessageId = sent.messageId;
          extra = sent.extra;
        } else {
          const accessToken = typeof credentials.access_token === 'string' ? credentials.access_token : '';
          if (!accessToken) throw new Error('WHATSAPP_OUTBOUND_ACCESS_TOKEN_MISSING');
          const configuration = configurationOf(connection);
          const graphApiVersion = process.env.META_GRAPH_API_VERSION ?? 'v24.0';
          const sent = state.mode === 'WHATSAPP_TEMPLATE'
            ? await sendWhatsAppTemplateMessage({
              phoneNumberId: configuration.phone_number_id, recipient: recipientE164.slice(1),
              templateName: state.template!.name, languageCode: state.template!.language,
              bodyParameters: prepared.notice.templateParameters, accessToken, graphApiVersion,
            }, fetcher)
            : await sendWhatsAppTextMessage({
              phoneNumberId: configuration.phone_number_id, recipient: recipientE164.slice(1),
              text: sendText, accessToken, graphApiVersion,
            }, fetcher);
          providerMessageId = sent.messageId;
        }
      } catch (sendError) {
        const code = sendError instanceof Error && /^[A-Z0-9_]{3,80}$/.test(sendError.message) ? sendError.message : 'CUSTOMER_NOTICE_SEND_FAILED';
        const unknown = /OUTCOME_UNKNOWN/.test(code);
        await serviceDb.from('communication_messages').update({
          delivery_status: unknown ? 'UNKNOWN' : 'FAILED',
          provenance: { ...baseProvenance, send_state: unknown ? 'OUTCOME_UNKNOWN' : 'REJECTED', error_code: code },
          updated_at: new Date().toISOString(),
        }).eq('organization_id', context.organizationId).eq('id', queuedId);
        queuedId = null;
        return res.status(unknown ? 202 : 502).json({
          error: unknown ? 'The provider did not confirm the message. Check the history before trying again.' : 'The provider rejected the message',
          code, outcomeUnknown: unknown,
        });
      }

      const { data: updated, error: updateError } = await serviceDb.from('communication_messages').update({
        provider_message_id: providerMessageId, delivery_status: 'SENT',
        provenance: { ...baseProvenance, ...extra, send_state: 'ACCEPTED_BY_PROVIDER', provider_message_id: providerMessageId },
        updated_at: new Date().toISOString(),
      }).eq('organization_id', context.organizationId).eq('id', queuedId).select(MESSAGE_FIELDS).single();
      if (updateError || !updated) throw new Error('CUSTOMER_NOTICE_ACCEPTANCE_PERSIST_FAILED');
      queuedId = null;
      return res.status(201).json({ message: updated, providerAccepted: true, environment: state.environment ?? null });
    } catch (error) {
      if (queuedId && organizationId) {
        await serviceDb.from('communication_messages').update({
          delivery_status: 'UNKNOWN', updated_at: new Date().toISOString(),
        }).eq('organization_id', organizationId).eq('id', queuedId).then(() => undefined, () => undefined);
      }
      return fail(error, res, 'CUSTOMER_NOTICE_SEND_FAILED', 'Could not send the customer message');
    }
  });

  router.post('/opt-outs', async (req, res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('customer.read') || !context.permissions.includes('communication.send')) {
        throw new RouteError(403, 'MISSING_PERMISSION', 'Recording an opt-out requires customer.read and communication.send');
      }
      const customerId = String(req.body?.customerId ?? '');
      const channel = String(req.body?.channel ?? '').toUpperCase();
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
      if (!UUID.test(customerId) || !['SMS', 'WHATSAPP', 'ALL'].includes(channel)) {
        throw new RouteError(400, 'CUSTOMER_OPT_OUT_INVALID', 'A customer and a channel (SMS, WHATSAPP or ALL) are required');
      }
      const { data: customer, error: customerError } = await serviceDb.from('customers').select('id')
        .eq('organization_id', context.organizationId).eq('id', customerId).maybeSingle();
      if (customerError) throw customerError;
      if (!customer) throw new RouteError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      const { data, error } = await serviceDb.from('customer_message_opt_outs').insert({
        organization_id: context.organizationId, customer_id: customerId, channel, reason: reason || null,
        recorded_by_actor_id: context.actorId, recorded_at: new Date().toISOString(),
      }).select('id,customer_id,channel,reason,recorded_at').single();
      if (error?.code === '23505') return res.json({ alreadyRecorded: true });
      if (error) throw error;
      return res.status(201).json({ optOut: data });
    } catch (error) {
      return fail(error, res, 'CUSTOMER_OPT_OUT_FAILED', 'Could not record the opt-out');
    }
  });

  router.post('/opt-outs/:optOutId/withdraw', async (req, res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('customer.write') || !context.permissions.includes('communication.send')) {
        throw new RouteError(403, 'MISSING_PERMISSION', 'Withdrawing an opt-out requires customer.write and communication.send');
      }
      const optOutId = String(req.params.optOutId ?? '');
      if (!UUID.test(optOutId)) throw new RouteError(400, 'CUSTOMER_OPT_OUT_INVALID', 'Invalid opt-out id');
      const now = new Date().toISOString();
      const { data, error } = await serviceDb.from('customer_message_opt_outs')
        .update({ withdrawn_at: now, withdrawn_by_actor_id: context.actorId })
        .eq('organization_id', context.organizationId).eq('id', optOutId).is('withdrawn_at', null)
        .select('id,customer_id,channel,withdrawn_at').maybeSingle();
      if (error) throw error;
      if (!data) throw new RouteError(404, 'CUSTOMER_OPT_OUT_NOT_FOUND', 'No active opt-out with this id');
      return res.json({ optOut: data });
    } catch (error) {
      return fail(error, res, 'CUSTOMER_OPT_OUT_WITHDRAW_FAILED', 'Could not withdraw the opt-out');
    }
  });

  // Map the organisation's Meta-approved templates to notice purposes.
  router.put('/whatsapp-templates', async (req, res) => {
    try {
      const context = await tenant(req);
      if (!context.permissions.includes('organization.manage')) {
        throw new RouteError(403, 'MISSING_PERMISSION', 'Mapping WhatsApp templates requires organization.manage');
      }
      const connectionId = String(req.body?.connectionId ?? '');
      const templates = req.body?.templates;
      if (!UUID.test(connectionId) || !templates || typeof templates !== 'object' || Array.isArray(templates)) {
        throw new RouteError(400, 'WHATSAPP_TEMPLATE_MAPPING_INVALID', 'A WhatsApp connection and a template mapping are required');
      }
      const mapping: Record<string, { name: string; language: string }> = {};
      for (const [purpose, value] of Object.entries(templates as Record<string, any>)) {
        if (!(CUSTOMER_NOTICE_PURPOSES as readonly string[]).includes(purpose)) {
          throw new RouteError(400, 'WHATSAPP_TEMPLATE_MAPPING_INVALID', 'Unknown notice purpose ' + purpose.slice(0, 60));
        }
        if (value === null) continue;
        const name = typeof value?.name === 'string' ? value.name.trim() : '';
        const language = typeof value?.language === 'string' ? value.language.trim() : 'en';
        if (!/^[a-z0-9_]{1,512}$/.test(name) || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) {
          throw new RouteError(400, 'WHATSAPP_TEMPLATE_MAPPING_INVALID', 'Template names use lowercase letters, digits and underscores');
        }
        mapping[purpose] = { name, language };
      }
      const { data: connection, error } = await serviceDb.from('integration_connections')
        .select('id,provider_key,configuration').eq('organization_id', context.organizationId).eq('id', connectionId).maybeSingle();
      if (error) throw error;
      if (!connection || connection.provider_key !== WHATSAPP_PROVIDER_KEY) {
        throw new RouteError(404, 'WHATSAPP_CONNECTION_NOT_FOUND', 'WhatsApp connection not found');
      }
      const configuration = { ...configurationOf(connection), message_templates: mapping };
      const { error: updateError } = await serviceDb.from('integration_connections')
        .update({ configuration, updated_at: new Date().toISOString() })
        .eq('organization_id', context.organizationId).eq('id', connectionId);
      if (updateError) throw updateError;
      return res.json({ connectionId, templates: mapping });
    } catch (error) {
      return fail(error, res, 'WHATSAPP_TEMPLATE_MAPPING_FAILED', 'Could not save the WhatsApp templates');
    }
  });

  // Africa's Talking delivery reports. The path token is the connection's
  // delivery-report credential; only its sha256 digest is stored.
  const STATUS_RANK: Record<string, number> = { QUEUED: 0, UNKNOWN: 0, SENT: 1, DELIVERED: 2, FAILED: 2, READ: 3 };
  router.post('/sms/delivery-reports/:token', express.urlencoded({ extended: false, limit: '16kb' }), async (req, res) => {
    let connector;
    try { connector = await resolveTrustedConnector(serviceDb, String(req.params.token ?? '')); }
    catch { return res.status(401).json({ error: 'Unknown delivery report endpoint' }); }
    if (connector.providerKey !== SMS_PROVIDER_KEY) return res.status(401).json({ error: 'Unknown delivery report endpoint' });
    try {
      const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
      const status = smsDeliveryStatus(req.body?.status);
      if (!id || id.length > 200 || !status) return res.status(200).json({ ignored: true });
      const { data: message, error } = await serviceDb.from('communication_messages')
        .select('id,delivery_status,provenance').eq('organization_id', connector.organizationId)
        .eq('connection_id', connector.connectionId).eq('provider_message_id', id)
        .eq('channel', 'SMS').eq('direction', 'OUTBOUND').maybeSingle();
      if (error) throw error;
      if (!message) return res.status(200).json({ ignored: true });
      if ((STATUS_RANK[status] ?? 0) <= (STATUS_RANK[message.delivery_status] ?? 0)) return res.status(200).json({ unchanged: true });
      const failureReason = typeof req.body?.failureReason === 'string' ? req.body.failureReason.slice(0, 120) : null;
      const { error: updateError } = await serviceDb.from('communication_messages').update({
        delivery_status: status,
        provenance: { ...(message.provenance ?? {}), delivery_report: { status: String(req.body?.status ?? '').slice(0, 40), failure_reason: failureReason, received_at: new Date().toISOString() } },
        updated_at: new Date().toISOString(),
      }).eq('organization_id', connector.organizationId).eq('id', message.id).eq('delivery_status', message.delivery_status);
      if (updateError) throw updateError;
      return res.status(200).json({ updated: true });
    } catch {
      return res.status(500).json({ error: 'Could not record the delivery report' });
    }
  });

  return router;
}
