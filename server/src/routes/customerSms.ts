import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { smsLiveAllowed } from '../services/liveSending.js';
import express, { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { decryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { isWithinCustomerMessagingHours } from '../services/customerNotices.js';
import { normalizeMobileNumber, parseAfricasTalkingCredentials, SMS_MAX_LENGTH } from '../services/smsOutboundMessaging.js';
import { sendSmsThroughConnection, smsEnvironment, smsReplyRoute, SMS_PROVIDER_KEYS } from '../services/smsDispatch.js';
import { PHONE_SMS_PROVIDER_KEY } from '../services/phoneSmsGateway.js';
import { businessPhoneInbound, createSmsInboundHandler, SMS_INBOUND_ADAPTERS } from '../services/smsInbound.js';
import { askEllie } from 'enerlectra-core/ai/ellie.js';
import { tenantEllieInferenceEnv } from '../services/ellieModelSetting.js';

const AT_PROVIDER = 'AFRICAS_TALKING_SMS';
const SOURCE = 'ENERLECTRA_DIRECT_SMS';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHORTCODE = /^[0-9]{3,6}$/;
const ZAMBIA = /^\+260[79][0-9]{8}$/;
const FIELDS = 'id,direction,text_body,delivery_status,occurred_at';
// Sent by staff from their own phone and confirmed by them: no provider, no cost.
const PHONE_SOURCE = 'ENERLECTRA_PHONE_SMS';
const PHONE_FIELDS = FIELDS + ',provenance';
type Suggest = (instruction: string, context: string, organizationId:string) => Promise<string>;
const defaultSuggest = (db: SupabaseClient): Suggest => async (instruction, context, organizationId) =>
  askEllie(instruction, context, { env: await tenantEllieInferenceEnv(db,organizationId), maxTokens: 220 });
/** Keeps a suggested reply to one plain SMS: no quotes, labels or sign-off placeholders. */
export function cleanSuggestedSms(raw: string): string {
  let text = String(raw ?? '').trim().replace(/^```[a-z]*\s*|\s*```$/gi, '').trim();
  text = text.replace(/^(sms|message|reply|response|draft)\s*:\s*/i, '').trim();
  if (/^".*"$/s.test(text) || /^'.*'$/s.test(text) || /^“.*”$/s.test(text)) text = text.slice(1, -1).trim();
  text = text.replace(/\[[^\]]{1,40}\]/g, '').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([.,;:!?])/g, '$1').replace(/\n{2,}/g, '\n').trim();
  return text.length > SMS_MAX_LENGTH ? text.slice(0, SMS_MAX_LENGTH).replace(/\s+\S*$/, '') : text;
}
const CONNECTION_FIELDS = 'id,organization_id,provider_key,configuration,credential_ciphertext,sms_inbound_digest';
const identity = (environment: string, code: string, phone: string) => `sms-thread:${environment}:${code}:${phone}`;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

class SmsError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function createCustomerSmsRouter(authDb: SupabaseClient, db: SupabaseClient, options: { now?: () => Date; fetcher?: typeof fetch; suggest?: Suggest } = {}) {
  const router = Router();
  const suggest = options.suggest ?? defaultSuggest(db);
  const resolver = createTenantContextResolver(authDb);
  const now = options.now ?? (() => new Date());
  async function tenant(req: Request, ...permissions: string[]) {
    const token = req.header('authorization') ?? '';
    const t = await resolver.resolve({
      accessToken: token.startsWith('Bearer ') ? token.slice(7).trim() : '',
      organizationId: req.header('x-organization-id'), source: 'api',
      correlationId: randomUUID(), requestId: randomUUID(),
    });
    if (!permissions.every((permission) => t.permissions.includes(permission))) throw new SmsError(403, 'You do not have access to this SMS action.');
    return t;
  }

  const fail = (res: Response, error: unknown) => {
    if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
    if (error instanceof SmsError) return res.status(error.status).json({ error: error.message, confirmedNotSent: error.status !== 503 });
    return res.status(503).json({ error: 'Could not confirm this SMS request. Check the conversation before trying again.' });
  };

  function activeConnections() {
    return db.from('integration_connections').select(CONNECTION_FIELDS).in('provider_key', [...SMS_PROVIDER_KEYS])
      .eq('status', 'ACTIVE').not('credential_ciphertext', 'is', null);
  }

  async function recipient(organizationId: string, customerId: string) {
    if (!UUID.test(customerId)) throw new SmsError(404, 'Customer not found.');
    const { data, error } = await db.from('customers').select('id,name,phone,status')
      .eq('organization_id', organizationId).eq('id', customerId).maybeSingle();
    if (error) throw error;
    if (!data) throw new SmsError(404, 'Customer not found.');
    const phone = normalizeMobileNumber(data.phone);
    return { ...data, phone: phone && ZAMBIA.test(phone) ? phone : null };
  }

  async function settings(organizationId: string) {
    const { data, error } = await activeConnections().eq('organization_id', organizationId).limit(5);
    if (error) throw error;
    // One conversation route per company: a live business phone or SMS account first, then the business phone.
    const rows = data ?? [];
    const byProvider = (key: string) => rows.filter((row) => row.provider_key === key);
    if (byProvider(AT_PROVIDER).length > 1 || byProvider(PHONE_SMS_PROVIDER_KEY).length > 1) return { connection: null, environment: null, code: null };
    const chosen = rows.find((row) => smsEnvironment(row) === 'live' && smsLiveAllowed(row).allowed)
      ?? byProvider(PHONE_SMS_PROVIDER_KEY)[0] ?? rows[0];
    if (!chosen) return { connection: null, environment: null, code: null };
    const configuration = chosen.configuration ?? {};
    const environment = chosen.provider_key === PHONE_SMS_PROVIDER_KEY ? 'live'
      : configuration.environment === 'sandbox' || configuration.environment === 'live' ? configuration.environment as 'sandbox' | 'live' : null;
    return { connection: chosen, environment, code: smsReplyRoute(chosen) };
  }

  function contactQuery(org: string, connection: string, external: string) {
    return db.from('communication_contacts').select('id,customer_id,verification_status')
      .eq('organization_id', org).eq('connection_id', connection).eq('channel', 'SMS').eq('external_contact_id', external);
  }

  async function inspect(t: Awaited<ReturnType<typeof tenant>>, customerId: string, forSend = false) {
    const customer = await recipient(t.organizationId, customerId);
    const { connection, code, environment } = await settings(t.organizationId);
    const external = connection && code && environment && customer.phone ? identity(environment, code, customer.phone) : null;
    let reason: string | null = null;
    let contact: { id: string; customer_id: string; verification_status: string } | null = null;

    if (!customer.phone) reason = 'Add a valid Zambian mobile number to use SMS.';
    else if (!connection || !code || !environment || !external) reason = 'Connect your business phone, or an SMS account with a reply shortcode, in Settings.';
    else {
      const { data: matches, error } = await db.rpc('customer_sms_number_matches', { p_org: t.organizationId, p_phone: customer.phone });
      if (error) throw error;
      if (matches?.length !== 1 || matches[0].id !== customer.id) reason = 'This mobile number is shared by more than one customer record. Resolve the duplicate before using SMS.';
      else {
        const { data, error: contactError } = await contactQuery(t.organizationId, connection.id, external).maybeSingle();
        if (contactError) throw contactError;
        if (data && (data.customer_id !== customer.id || data.verification_status !== 'VERIFIED')) reason = 'This number is linked to a different customer or needs review.';
        else contact = data;
      }
    }
    if (!reason && !connection?.sms_inbound_digest) reason = connection?.provider_key === PHONE_SMS_PROVIDER_KEY
      ? 'Connect the business phone again in Settings so replies can reach Enerlectra.'
      : 'An administrator must generate and configure the incoming SMS callback address.';
    if (!reason && customer.status !== 'ACTIVE') reason = 'SMS is unavailable for an inactive customer.';
    if (!reason) {
      const { data, error } = await db.from('customer_message_opt_outs').select('id')
        .eq('organization_id', t.organizationId).eq('customer_id', customer.id).in('channel', ['SMS','ALL']).is('withdrawn_at', null).limit(1);
      if (error) throw error;
      if (data?.length) reason = 'This customer has opted out of SMS.';
    }
    const numbers = new Set((process.env.CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS ?? '').split(',').map(normalizeMobileNumber).filter(Boolean));
    const allowed = customer.phone !== null && numbers.has(customer.phone);
    // Live SMS goes out once this company's own account has passed its live test.
    const live = environment === 'live' && connection ? smsLiveAllowed(connection) : null;
    if (!reason && live && !live.allowed) reason = live.reason === 'SMS_LIVE_STOPPED'
      ? 'Live SMS is paused for everyone right now. Try again later.'
      : 'Send the live test from Settings › Connections to switch this SMS account on.';
    if (!reason && environment === 'sandbox' && numbers.size && !allowed) reason = 'This number is not on the SMS test list.';
    if (!reason && !t.permissions.includes('communication.send')) reason = 'You can read SMS but do not have permission to send.';
    if (forSend && !reason && environment === 'live' && !isWithinCustomerMessagingHours(now())) reason = 'Live SMS can be sent between 07:00 and 20:00 Lusaka time.';
    return { customer, connection, contact, external, code, environment, reason };
  }

  /**
   * With nothing connected, staff respond from their own phone: Enerlectra opens the phone's
   * SMS app with the text filled in, and records it once staff confirm they sent it.
   */
  async function phoneRoute(t: Awaited<ReturnType<typeof tenant>>, customer: Awaited<ReturnType<typeof recipient>>) {
    if (!customer.phone) return 'Add a valid Zambian mobile number to respond by SMS.';
    if (customer.status !== 'ACTIVE') return 'SMS is unavailable for an inactive customer.';
    const { data: optOuts, error } = await db.from('customer_message_opt_outs').select('id')
      .eq('organization_id', t.organizationId).eq('customer_id', customer.id).in('channel', ['SMS','ALL']).is('withdrawn_at', null).limit(1);
    if (error) throw error;
    if (optOuts?.length) return 'This customer has opted out of SMS.';
    const { data: matches, error: matchError } = await db.rpc('customer_sms_number_matches', { p_org: t.organizationId, p_phone: customer.phone });
    if (matchError) throw matchError;
    if (matches?.length !== 1 || matches[0].id !== customer.id) return 'This mobile number is shared by more than one customer record. Resolve the duplicate before using SMS.';
    if (!t.permissions.includes('communication.send')) return 'You can read SMS but do not have permission to send.';
    return null;
  }
  // The phone contact is the same one used for reminders sent from a phone.
  function phoneContactQuery(org: string, phone: string) {
    return db.from('communication_contacts').select('id,customer_id,verification_status')
      .eq('organization_id', org).is('connection_id', null).eq('channel', 'SMS').eq('external_contact_id', 'sms:' + phone);
  }
  async function phoneMessages(org: string, customer: Awaited<ReturnType<typeof recipient>>) {
    if (!customer.phone) return [];
    const { data: contact, error } = await phoneContactQuery(org, customer.phone).maybeSingle();
    if (error) throw error;
    if (!contact || contact.customer_id !== customer.id) return [];
    const { data, error: messageError } = await db.from('communication_messages').select(PHONE_FIELDS)
      .eq('organization_id', org).eq('contact_id', contact.id).eq('channel', 'SMS')
      .order('occurred_at', { ascending: false }).order('id', { ascending: false }).limit(100);
    if (messageError) throw messageError;
    return (data ?? []).map(({ provenance, ...message }: any) => ({ ...message, sentFromPhone: provenance?.send_mode === 'STAFF_PHONE' }));
  }

  router.get('/customers/:customerId/sms', async (req, res) => {
    try {
      const t = await tenant(req, 'customer.read', 'communication.read');
      const state = await inspect(t, req.params.customerId);
      let messages: unknown[] = [];
      if (state.contact) {
        const { data, error } = await db.from('communication_messages').select(FIELDS)
          .eq('organization_id', t.organizationId).eq('contact_id', state.contact.id).eq('channel', 'SMS')
          .order('occurred_at', { ascending: false }).order('id', { ascending: false }).limit(100);
        if (error) throw error;
        messages = (data ?? []).reverse();
      }
      return res.set('Cache-Control','no-store').json({ messages, phone: state.customer.phone, environment: state.environment,
        replyShortcode: state.code, canSend: !state.reason, unavailableReason: state.reason });
    } catch (error) { return fail(res, error); }
  });

  // Staff confirm they sent the response from their own phone. Nothing goes through a provider.
  router.post('/customers/:customerId/sms/sent-from-phone', async (req, res) => {
    try {
      const t = await tenant(req, 'customer.read', 'communication.read', 'communication.send');
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const requestId = typeof req.body?.requestId === 'string' ? req.body.requestId : '';
      if (!text || text.length > SMS_MAX_LENGTH || !UUID.test(requestId)) throw new SmsError(400, 'Write a response of up to 459 characters.');
      const customer = await recipient(t.organizationId, req.params.customerId);
      const key = 'customer-sms-phone:' + requestId.toLowerCase();
      const replay = async () => {
        const { data, error } = await db.from('communication_messages').select('id,direction,text_body,delivery_status,occurred_at,provenance,contact_id,channel')
          .eq('organization_id', t.organizationId).eq('idempotency_key', key).maybeSingle();
        if (error) throw error;
        if (!data) return null;
        if (data.channel !== 'SMS' || data.text_body !== text || data.provenance?.source !== PHONE_SOURCE
          || data.provenance?.actor_id !== t.actorId || data.provenance?.customer_id !== customer.id) {
          throw new SmsError(409, 'This request was already used for a different message.');
        }
        return { id: data.id, direction: data.direction, text_body: data.text_body, delivery_status: data.delivery_status, occurred_at: data.occurred_at, sentFromPhone: true };
      };
      const existing = await replay();
      if (existing) return res.json({ message: existing, alreadyRecorded: true });
      const { connection } = await settings(t.organizationId);
      if (connection) throw new SmsError(409, 'Your business phone is connected. Send the response from here instead.');
      const reason = await phoneRoute(t, customer);
      if (reason) throw new SmsError(409, reason);
      const phone = customer.phone!;
      let { data: contact, error: contactError } = await phoneContactQuery(t.organizationId, phone).maybeSingle();
      if (contactError) throw contactError;
      if (!contact) {
        const created = await db.from('communication_contacts').insert({
          organization_id: t.organizationId, connection_id: null, channel: 'SMS', external_contact_id: 'sms:' + phone,
          customer_id: customer.id, display_name: customer.name || null, verification_status: 'VERIFIED',
          verified_by_actor_id: t.actorId, verified_at: now().toISOString(), metadata: { source: 'CUSTOMER_RECORD_PHONE' },
        }).select('id,customer_id,verification_status').single();
        if (created.error?.code === '23505') ({ data: contact, error: contactError } = await phoneContactQuery(t.organizationId, phone).maybeSingle());
        else ({ data: contact, error: contactError } = created);
        if (contactError || !contact) throw contactError ?? new Error('SMS contact not saved');
      }
      if (contact.customer_id !== customer.id || contact.verification_status !== 'VERIFIED') throw new SmsError(409, 'This number is linked to a different customer or needs review.');
      const { data: saved, error: saveError } = await db.from('communication_messages').insert({
        organization_id: t.organizationId, connection_id: null, contact_id: contact.id, channel: 'SMS',
        direction: 'OUTBOUND', provider_message_id: null, idempotency_key: key, message_type: 'text', text_body: text,
        content: { type: 'text', text: { body: text } }, delivery_status: 'SENT', occurred_at: now().toISOString(),
        provenance: { source: PHONE_SOURCE, send_mode: 'STAFF_PHONE', actor_id: t.actorId, customer_id: customer.id, confirmed_by_staff: true },
      }).select(FIELDS).single();
      if (saveError?.code === '23505') {
        const raced = await replay();
        if (raced) return res.json({ message: raced, alreadyRecorded: true });
      }
      if (saveError || !saved) throw saveError ?? new Error('SMS not recorded');
      return res.status(201).json({ message: { ...saved, sentFromPhone: true } });
    } catch (error) { return fail(res, error); }
  });

  // Ellie suggests a response; staff always edit and send it themselves.
  router.post('/customers/:customerId/sms/suggest', async (req, res) => {
    try {
      const t = await tenant(req, 'customer.read', 'communication.read', 'communication.send');
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 459) : '';
      const state = await inspect(t, req.params.customerId);
      const recent: Array<{ direction: string; text_body: string | null; occurred_at: string }> = [];
      if (state.contact) {
        const { data, error } = await db.from('communication_messages').select(FIELDS)
          .eq('organization_id', t.organizationId).eq('contact_id', state.contact.id).eq('channel', 'SMS')
          .order('occurred_at', { ascending: false }).limit(8);
        if (error) throw error;
        recent.push(...(data ?? []));
      }
      recent.push(...(await phoneMessages(t.organizationId, state.customer)).slice(0, 8));
      recent.sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
      const { data: org } = await db.from('organizations').select('name').eq('id', t.organizationId).maybeSingle();
      const context = [
        'Business: ' + (org?.name ?? 'the business'),
        'Customer: ' + (state.customer.name ?? 'the customer'),
        recent.length ? 'Recent texts (oldest first):\n' + recent.slice(-8).map((m) => (m.direction === 'INBOUND' ? 'Customer: ' : 'Business: ') + (m.text_body ?? '')).join('\n') : 'No earlier texts.',
        note ? 'What staff want to say: ' + note : '',
      ].filter(Boolean).join('\n');
      const instruction = 'Write one short, polite SMS from the business to this customer, in plain everyday English. '
        + (note ? 'Say what staff want to say. ' : 'Respond to the customer\'s latest text if there is one; otherwise write a friendly check-in. ')
        + 'Use only facts in the context; never invent amounts, dates, tokens or promises. Under 300 characters. No placeholders, no quotation marks, no explanation: return only the text of the SMS.';
      let text = '';
      try { text = cleanSuggestedSms(await suggest(instruction, context,t.organizationId)); } catch { text = ''; }
      if (!text) return res.status(503).json({ error: 'Ellie could not suggest a response right now. Write your own.', confirmedNotSent: true });
      return res.set('Cache-Control','no-store').json({ text });
    } catch (error) { return fail(res, error); }
  });

  router.post('/customers/:customerId/sms', async (req, res) => {
    let queued: { id: string; org: string } | null = null;
    try {
      const t = await tenant(req, 'customer.read', 'communication.read', 'communication.send');
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const requestId = typeof req.body?.requestId === 'string' ? req.body.requestId : '';
      if (!text || text.length > SMS_MAX_LENGTH || !UUID.test(requestId)) throw new SmsError(400, 'Write a message of up to 459 characters.');
      const state = await inspect(t, req.params.customerId, true);
      if (!state.contact && state.reason) throw new SmsError(409, state.reason);
      const key = 'customer-sms:' + requestId.toLowerCase();
      const replay = async () => {
        const { data, error } = await db.from('communication_messages').select('id,direction,text_body,delivery_status,occurred_at,contact_id,channel,provenance')
          .eq('organization_id', t.organizationId).eq('idempotency_key', key).maybeSingle();
        if (error) throw error;
        if (!data) return null;
        if (data.contact_id !== state.contact?.id || data.channel !== 'SMS' || data.direction !== 'OUTBOUND'
          || data.text_body !== text || data.provenance?.source !== SOURCE || data.provenance?.actor_id !== t.actorId) {
          throw new SmsError(409, 'This request was already used for a different message.');
        }
        return { id:data.id, direction:data.direction, text_body:data.text_body, delivery_status:data.delivery_status, occurred_at:data.occurred_at };
      };
      const existing = await replay();
      if (existing) return res.json({ message: existing });
      if (state.reason || !state.connection || !state.external || !state.customer.phone) throw new SmsError(409, state.reason ?? 'The SMS connection is not available.');

      if (state.connection.provider_key === AT_PROVIDER) {
        const credentials = parseAfricasTalkingCredentials(decryptConnectorCredentials(state.connection.credential_ciphertext));
        if (credentials.environment !== state.environment || credentials.replyShortcode !== state.code) throw new SmsError(409, 'The SMS connection changed. Check its settings before sending.');
      }
      const org = t.organizationId;
      const connectionId = state.connection.id;
      let contact = state.contact;
      if (!contact) {
        const { data, error } = await db.from('communication_contacts').insert({
          organization_id: org, connection_id: connectionId, channel: 'SMS', external_contact_id: state.external,
          customer_id: state.customer.id, display_name: state.customer.name, verification_status: 'VERIFIED',
          verified_by_actor_id: t.actorId, verified_at: now().toISOString(), metadata: { source: 'CUSTOMER_RECORD_PHONE' },
        }).select('id,customer_id,verification_status').single();
        if (error?.code === '23505') {
          const raced = await contactQuery(org, connectionId, state.external).maybeSingle();
          if (raced.error) throw raced.error;
          contact = raced.data;
        } else if (error) throw error;
        else contact = data;
        if (contact?.customer_id !== state.customer.id || contact.verification_status !== 'VERIFIED') throw new SmsError(409, 'The customer number needs review.');
        state.contact = contact;
      }
      const provenance = { source: SOURCE, actor_id: t.actorId, environment: state.environment, provider: state.connection.provider_key };
      const { data: attempt, error: queueError } = await db.from('communication_messages').insert({
        organization_id: org, connection_id: connectionId, contact_id: contact.id, channel: 'SMS',
        direction: 'OUTBOUND', idempotency_key: key, message_type: 'text', text_body: text,
        delivery_status: 'QUEUED', occurred_at: now().toISOString(), provenance,
      }).select('id').single();
      if (queueError?.code === '23505') {
        const raced = await replay();
        if (raced) return res.json({ message: raced });
        throw new SmsError(409, 'A previous message is still unconfirmed. Check the conversation before sending another.');
      }
      if (queueError || !attempt) throw queueError ?? new Error('SMS queue failed');
      queued = { id: attempt.id, org };

      // Recheck opt-outs, binding and configuration immediately before provider I/O.
      const current = await inspect(t, req.params.customerId, true);
      const canDispatch = !current.reason && current.contact?.id === contact.id &&
        current.connection?.credential_ciphertext === state.connection.credential_ciphertext;
      let status: 'SENT' | 'UNKNOWN' | 'FAILED' = 'FAILED';
      let providerId: string | null = null;
      let supersededReason: string | null = null;
      if (canDispatch) {
        try {
          const receipt = await sendSmsThroughConnection({ connection: state.connection, recipientE164: state.customer.phone, text,
            messageId: attempt.id, replyable: true }, options.fetcher);
          status = 'SENT';
          providerId = receipt.messageId;
        } catch (error) {
          status = error instanceof Error && /^SMS_PROVIDER_(REJECTED_|AUTH_REJECTED)/.test(error.message) ? 'FAILED' : 'UNKNOWN';
        }
      } else supersededReason = current.reason ?? 'The customer or SMS settings changed. The message was not sent.';
      const { data: message, error: saveError } = await db.from('communication_messages')
        .update({ delivery_status: status, provider_message_id: providerId, updated_at: now().toISOString() })
        .eq('organization_id', org).eq('id', attempt.id).select(FIELDS).single();
      if (saveError || !message) throw saveError ?? new Error('SMS receipt not recorded');
      queued = null;
      return res.status(status === 'UNKNOWN' ? 202 : 201).json({ message, note: supersededReason });
    } catch (error) {
      if (queued) await db.from('communication_messages').update({ delivery_status: 'UNKNOWN' })
        .eq('organization_id', queued.org).eq('id', queued.id).eq('delivery_status', 'QUEUED').then(() => undefined, () => undefined);
      return fail(res, error);
    }
  });

  // Independently rotatable, high-entropy callback credential. Keep it out of ordinary connection responses.
  router.post('/sms/incoming-endpoint/:connectionId', async (req, res) => {
    try {
      const t = await tenant(req, 'organization.manage');
      const id = req.params.connectionId;
      if (!UUID.test(id)) throw new SmsError(404, 'SMS connection not found.');
      const { data, error } = await activeConnections().eq('provider_key', AT_PROVIDER).eq('organization_id', t.organizationId).eq('id', id).maybeSingle();
      if (error) throw error;
      if (!data || !SHORTCODE.test(String(data.configuration?.reply_shortcode ?? ''))) throw new SmsError(409, 'Save a reply shortcode before generating its callback address.');
      const token = randomBytes(32).toString('base64url');
      const { data: updated, error: updateError } = await db.from('integration_connections').update({ sms_inbound_digest: digest(token) })
        .eq('organization_id', t.organizationId).eq('id', id).eq('status','ACTIVE')
        .eq('credential_ciphertext', data.credential_ciphertext)
        .select('id').maybeSingle();
      if (updateError) throw updateError;
      if (!updated) throw new SmsError(409, 'SMS settings changed. Generate the address again.');
      return res.set('Cache-Control','no-store').json({ path: '/api/customer-messages/sms/incoming?key=' + token });
    } catch (error) { return fail(res, error); }
  });

  router.post('/sms/incoming', express.urlencoded({ extended: false, limit: '8kb', parameterLimit: 20 }), async (req, res) => {
    try {
      const key = typeof req.query.key === 'string' ? req.query.key : '';
      if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return res.sendStatus(401);
      const { data: connection, error } = await activeConnections().eq('provider_key', AT_PROVIDER).eq('sms_inbound_digest', digest(key)).maybeSingle();
      if (error) throw error;
      if (!connection) return res.sendStatus(401);
      if (!req.is('application/x-www-form-urlencoded')) return res.sendStatus(415);
      const body = req.body ?? {};
      const from = typeof body.from === 'string' && body.from.startsWith('+260') ? normalizeMobileNumber(body.from) : null;
      const code = connection.configuration?.reply_shortcode;
      const environment = connection.configuration?.environment;
      if (!from || !ZAMBIA.test(from) || !SHORTCODE.test(String(code ?? '')) || body.to !== code
        || !['sandbox','live'].includes(environment) || typeof body.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,200}$/.test(body.id)
        || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 1600) return res.sendStatus(400);
      const { error: receiveError } = await db.rpc('customer_sms_receive', {
        p_org: connection.organization_id, p_connection: connection.id, p_digest: digest(key), p_route: code, p_environment: environment,
        p_phone: from, p_provider_id: body.id, p_body: body.text, p_occurred_at: now().toISOString(),
      });
      if (receiveError) throw receiveError;
      // Unknown numbers are not attached to records by guesswork. Do not reveal matching decisions externally.
      return res.sendStatus(200);
    } catch { return res.sendStatus(503); }
  });

  // Every SMS route posts its notifications through the shared plumbing (services/smsInbound.ts).
  // The business phone keeps the address it was given when it connected.
  router.post('/phone/incoming', ...createSmsInboundHandler(db, businessPhoneInbound, now));
  router.post('/sms-in/:route', (req, res, next) => {
    const adapter = SMS_INBOUND_ADAPTERS[req.params.route];
    if (!adapter) return res.sendStatus(404);
    const [parse, handle] = createSmsInboundHandler(db, adapter, now);
    return parse(req, res, (error?: unknown) => error ? next(error) : handle(req, res, next));
  });
  return router;
}
