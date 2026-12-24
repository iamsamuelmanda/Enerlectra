import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext } from '../platform/tenant/context.js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';

// A WhatsApp fault becomes a support case without leaving the chat, and the case answers on
// WhatsApp. The case keeps the original message and the WhatsApp contact it came from, so the
// case shows the conversation (report, replies, delivery status) when it's opened again.
// Sending itself goes through POST /communications/whatsapp/send, so every existing WhatsApp
// rule applies unchanged: permissions, the connected number, the 24-hour window, idempotency.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
type Resolve = (req: Request) => Promise<TenantContext>;
type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const err = (res: Response, status: number, error: string, code: string) => res.status(status).json({ error, code });
const missing = (t: TenantContext, permissions: string[]) => permissions.find(permission => !t.permissions.includes(permission));

/** A short case title from what the customer wrote. */
export function caseTitleFromMessage(text: string | null | undefined, name: string | null | undefined): string {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!words) return 'WhatsApp message from ' + (String(name ?? '').trim().slice(0, 80) || 'a customer');
  return words.length > 120 ? words.slice(0, 117).trimEnd() + '…' : words;
}

export function createWhatsAppSupportCasesRouter(db: SupabaseClient, options: { resolve?: Resolve } = {}) {
  const resolver = createTenantContextResolver(db);
  const resolve: Resolve = options.resolve ?? (req => {
    const authorization = req.header('authorization');
    return resolver.resolve({
      accessToken: authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : '',
      organizationId: req.header('x-organization-id') || undefined,
      correlationId: req.header('x-correlation-id') || randomUUID(),
      requestId: req.header('x-request-id') || randomUUID(),
      source: 'api',
    });
  });
  const router = Router();
  const failed = (error: unknown, res: Response, fallback: string, code: string) => {
    if (error instanceof TenantContextError) return err(res, error.code === 'UNAUTHENTICATED' ? 401 : 403, error.message, error.code);
    return err(res, 500, fallback, code);
  };

  async function inboundMessage(t: TenantContext, messageId: string) {
    const { data, error } = await db.from('communication_messages')
      .select('id,contact_id,connection_id,channel,direction,message_type,text_body,occurred_at')
      .eq('organization_id', t.organizationId).eq('id', messageId).maybeSingle();
    if (error) throw error;
    return data && data.channel === 'WHATSAPP' && data.direction === 'INBOUND' && data.contact_id ? data : null;
  }
  async function caseForMessage(t: TenantContext, messageId: string) {
    const { data, error } = await db.from('customer_support_cases').select('id,title,status')
      .eq('organization_id', t.organizationId).eq('details->>source_message_id', messageId).limit(1).maybeSingle();
    if (error) throw error;
    return data;
  }

  // Has this message already opened a case?
  router.get('/messages/:messageId/support-case', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const t = await resolve(req);
      if (missing(t, ['communication.read', 'customer.read'])) return err(res, 403, 'Your role can’t see support cases for messages', 'WHATSAPP_CASE_FORBIDDEN');
      if (!UUID.test(req.params.messageId)) return err(res, 400, 'Choose a saved message', 'WHATSAPP_CASE_MESSAGE_INVALID');
      if (!await inboundMessage(t, req.params.messageId)) return err(res, 404, 'That WhatsApp message isn’t available', 'WHATSAPP_CASE_MESSAGE_UNAVAILABLE');
      const existing = await caseForMessage(t, req.params.messageId);
      return res.json({ organizationId: t.organizationId, messageId: req.params.messageId, case: existing ?? null });
    } catch (error) { return failed(error, res, 'Could not check for a case', 'WHATSAPP_CASE_LOOKUP_FAILED'); }
  });

  // Open a case from a customer's WhatsApp message, or return the case it already opened.
  router.post('/messages/:messageId/support-case', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const t = await resolve(req);
      if (missing(t, ['communication.read', 'customer.read', 'work.execute'])) return err(res, 403, 'Opening a case needs access to messages, customers and work', 'WHATSAPP_CASE_FORBIDDEN');
      if (!t.operatingContext.capabilities.includes('CUSTOMER_SUPPORT')) return err(res, 409, 'Turn on Customer support to open cases', 'WHATSAPP_CASE_SUPPORT_OFF');
      const messageId = req.params.messageId;
      if (!UUID.test(messageId)) return err(res, 400, 'Choose a saved message', 'WHATSAPP_CASE_MESSAGE_INVALID');
      const body = object(req.body) ? req.body : {};
      if (Object.keys(body).some(key => key !== 'title') || (body.title !== undefined && (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 250)))
        return err(res, 400, 'A case title of 1–250 characters is the only thing you can set here', 'WHATSAPP_CASE_REQUEST_INVALID');
      const message = await inboundMessage(t, messageId);
      if (!message) return err(res, 404, 'That WhatsApp message isn’t available', 'WHATSAPP_CASE_MESSAGE_UNAVAILABLE');
      const already = await caseForMessage(t, messageId);
      if (already) return res.json({ caseId: already.id, existing: true, case: already });
      const { data: contact, error: contactError } = await db.from('communication_contacts')
        .select('id,customer_id,verification_status,display_name,topics')
        .eq('organization_id', t.organizationId).eq('id', message.contact_id).maybeSingle();
      if (contactError) throw contactError;
      if (!contact || contact.verification_status !== 'VERIFIED' || !contact.customer_id)
        return err(res, 409, 'Say which customer this is before opening a case', 'WHATSAPP_CASE_CUSTOMER_REQUIRED');
      // One active site: the case starts at it. Otherwise staff choose when they plan the visit.
      const { data: sites, error: siteError } = await db.from('sites').select('id')
        .eq('organization_id', t.organizationId).eq('customer_id', contact.customer_id).eq('status', 'ACTIVE').limit(2);
      if (siteError) throw siteError;
      const fault = Array.isArray(contact.topics) && contact.topics.includes('FAULT');
      const reported = typeof message.text_body === 'string' ? message.text_body.slice(0, 2000) : null;
      const row = {
        organization_id: t.organizationId, customer_id: contact.customer_id, site_id: sites?.length === 1 ? sites[0].id : null,
        category: fault ? 'Fault' : 'WhatsApp message', priority: 'NORMAL',
        title: typeof body.title === 'string' ? body.title.trim() : caseTitleFromMessage(message.text_body, contact.display_name),
        details: { source: 'WHATSAPP', source_message_id: message.id, reported_text: reported, reported_at: message.occurred_at,
          whatsapp: { contact_id: contact.id, connection_id: message.connection_id } },
        created_by: t.actorId, last_actor_id: t.actorId,
      };
      const { data: created, error: insertError } = await db.from('customer_support_cases').insert(row).select('id,title,status').single();
      if (insertError?.code === '23505') {
        const raced = await caseForMessage(t, messageId);
        if (raced) return res.json({ caseId: raced.id, existing: true, case: raced });
      }
      if (insertError || !created) throw insertError ?? new Error('WHATSAPP_CASE_CREATE_FAILED');
      return res.status(201).json({ caseId: created.id, existing: false, case: created });
    } catch (error) { return failed(error, res, 'Could not open the case', 'WHATSAPP_CASE_CREATE_FAILED'); }
  });

  async function caseContact(t: TenantContext, caseId: string) {
    const { data: record, error } = await db.from('customer_support_cases').select('id,customer_id,status,details,created_at,updated_at')
      .eq('organization_id', t.organizationId).eq('id', caseId).maybeSingle();
    if (error) throw error;
    if (!record) return { record: null, contact: null };
    const details = object(record.details) ? record.details : {};
    const saved = object(details.whatsapp) && typeof details.whatsapp.contact_id === 'string' ? details.whatsapp.contact_id : null;
    let lookup = db.from('communication_contacts').select('id,customer_id,verification_status,display_name,external_contact_id,channel,connection_id')
      .eq('organization_id', t.organizationId).eq('customer_id', record.customer_id).eq('verification_status', 'VERIFIED').eq('channel', 'WHATSAPP');
    if (saved) lookup = lookup.eq('id', saved);
    const { data: contacts, error: contactError } = await lookup.limit(1);
    if (contactError) throw contactError;
    return { record, contact: contacts?.[0] ?? null };
  }

  // The case's WhatsApp conversation: the original report, replies and their delivery status.
  router.get('/support-cases/:caseId/whatsapp', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const t = await resolve(req);
      if (missing(t, ['communication.read', 'customer.read'])) return err(res, 403, 'Your role can’t read this case’s messages', 'WHATSAPP_CASE_FORBIDDEN');
      if (!UUID.test(req.params.caseId)) return err(res, 400, 'Choose a saved case', 'WHATSAPP_CASE_INVALID');
      const { record, contact } = await caseContact(t, req.params.caseId);
      if (!record) return err(res, 404, 'Support case not found', 'WHATSAPP_CASE_NOT_FOUND');
      const details = object(record.details) ? record.details : {};
      const sourceId = typeof details.source_message_id === 'string' ? details.source_message_id : null;
      if (!contact) return res.json({ organizationId: t.organizationId, caseId: record.id, available: false, sourceMessageId: sourceId, messages: [] });
      const since = typeof details.reported_at === 'string' && Number.isFinite(Date.parse(details.reported_at)) ? details.reported_at : record.created_at;
      const { data: rows, error } = await db.from('communication_messages')
        .select('id,direction,message_type,text_body,content,delivery_status,occurred_at')
        .eq('organization_id', t.organizationId).eq('contact_id', contact.id).eq('channel', 'WHATSAPP')
        .gte('occurred_at', since).order('occurred_at', { ascending: true }).limit(100);
      if (error) throw error;
      const messages = (rows ?? []).map((row: any) => {
        const content = object(row.content) ? row.content : {};
        const location = row.message_type === 'location' && typeof content.latitude === 'number' && typeof content.longitude === 'number'
          ? { latitude: content.latitude, longitude: content.longitude, name: typeof content.name === 'string' ? content.name : null, address: typeof content.address === 'string' ? content.address : null } : null;
        return { id: row.id, direction: row.direction, text: row.text_body ?? null, location, status: row.delivery_status, at: row.occurred_at, original: row.id === sourceId };
      });
      const lastInbound = [...messages].reverse().find(message => message.direction === 'INBOUND');
      const windowEndsAt = lastInbound ? new Date(Date.parse(lastInbound.at) + DAY_MS).toISOString() : null;
      return res.json({
        organizationId: t.organizationId, caseId: record.id, available: true, sourceMessageId: sourceId,
        contact: { id: contact.id, name: contact.display_name ?? null }, windowEndsAt, messages,
        canReply: !missing(t, ['communication.send', 'work.execute']) && record.status !== 'CLOSED',
      });
    } catch (error) { return failed(error, res, 'Could not load this case’s WhatsApp messages', 'WHATSAPP_CASE_MESSAGES_FAILED'); }
  });

  // After a reply goes out from the case, keep it in the case's reply history (first-reply time and all).
  router.post('/support-cases/:caseId/whatsapp-replies', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const t = await resolve(req);
      if (missing(t, ['communication.send', 'work.execute'])) return err(res, 403, 'Your role can’t reply from cases', 'WHATSAPP_CASE_FORBIDDEN');
      const messageId = object(req.body) && typeof req.body.messageId === 'string' ? req.body.messageId : '';
      if (!UUID.test(req.params.caseId) || !UUID.test(messageId) || !object(req.body) || Object.keys(req.body).length !== 1) return err(res, 400, 'Choose a case and a sent message', 'WHATSAPP_CASE_REPLY_INVALID');
      const { record, contact } = await caseContact(t, req.params.caseId);
      if (!record) return err(res, 404, 'Support case not found', 'WHATSAPP_CASE_NOT_FOUND');
      if (record.status === 'CLOSED') return err(res, 409, 'A reply can’t be added to a closed case', 'WHATSAPP_CASE_CLOSED');
      const { data: message, error } = await db.from('communication_messages').select('id,contact_id,channel,direction,text_body,delivery_status,occurred_at')
        .eq('organization_id', t.organizationId).eq('id', messageId).maybeSingle();
      if (error) throw error;
      if (!message || !contact || message.contact_id !== contact.id || message.channel !== 'WHATSAPP' || message.direction !== 'OUTBOUND')
        return err(res, 409, 'That message wasn’t sent to this case’s customer on WhatsApp', 'WHATSAPP_CASE_REPLY_MISMATCH');
      if (message.delivery_status === 'FAILED') return err(res, 409, 'That message wasn’t sent, so it isn’t added as a reply', 'WHATSAPP_CASE_REPLY_NOT_SENT');
      const details = object(record.details) ? record.details : {};
      const responses = Array.isArray(details.responses) ? details.responses : [];
      if (responses.some((item: any) => item?.messageId === message.id)) return res.json({ caseId: record.id, recorded: true, duplicate: true });
      if (responses.length >= 500) return err(res, 409, 'This case has reached its response history limit', 'CUSTOMER_SUPPORT_RESPONSE_LIMIT');
      const now = new Date().toISOString();
      const response = { id: randomUUID(), channel: 'WHATSAPP', summary: String(message.text_body ?? '').slice(0, 2000) || '(WhatsApp reply)',
        sentAt: message.occurred_at, recordedBy: t.actorId, recordedAt: now, messageId: message.id, source: 'SENT_FROM_CASE' };
      const { data: updated, error: updateError } = await db.from('customer_support_cases')
        .update({ details: { ...details, responses: [...responses, response] }, last_actor_id: t.actorId, updated_at: now })
        .eq('organization_id', t.organizationId).eq('id', record.id).eq('updated_at', record.updated_at).select('id').maybeSingle();
      if (updateError) throw updateError;
      if (!updated) return err(res, 409, 'The case changed. Reload it; the message itself was sent.', 'WHATSAPP_CASE_CHANGED');
      return res.status(201).json({ caseId: record.id, recorded: true, duplicate: false });
    } catch (error) { return failed(error, res, 'The message was sent, but it couldn’t be added to the case history', 'WHATSAPP_CASE_REPLY_RECORD_FAILED'); }
  });

  return router;
}
