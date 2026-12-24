import { createHash } from 'node:crypto';
import express, { type Request, type RequestHandler } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decryptConnectorCredentials } from './integrationCredentialVault.js';
import { normalizeMobileNumber } from './smsOutboundMessaging.js';
import { parsePhoneGatewayCredentials, phoneDeliveryStatus, phoneWebhookSignatureValid, PHONE_SMS_PROVIDER_KEY } from './phoneSmsGateway.js';

/**
 * SMS plumbing: one way in for every SMS route.
 *
 * A route (today the business phone; later whatever SMS service a company chooses) only
 * has to say how its notifications are authenticated and what they mean. Everything else
 * is shared: the per-connection key, filing texts on the right customer or as a new
 * contact (database: customer_sms_inbound), delivery status that never moves backwards,
 * and the "last heard from" time that drives the offline warning.
 */
export type SmsInboundEvent =
  | { kind: 'received'; from: string | null; text: string; providerId: string; at: Date | null }
  | { kind: 'status'; providerMessageId: string; status: 'SENT' | 'DELIVERED' | 'FAILED'; reason: string | null }
  | { kind: 'heartbeat' }
  | { kind: 'ignored' };

export interface SmsInboundAdapter {
  providerKey: string;
  /** Short name used in contact identities, e.g. sms-thread:live:<route>:<phone>. */
  route: string;
  authenticate(input: { credentials: Record<string, unknown>; raw: Buffer; header: (name: string) => string; nowSeconds: number }): boolean;
  parse(body: unknown): SmsInboundEvent;
}

const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null;

/** The business phone (SMS Gateway for Android). */
export const businessPhoneInbound: SmsInboundAdapter = {
  providerKey: PHONE_SMS_PROVIDER_KEY,
  route: 'phone',
  authenticate({ credentials, raw, header, nowSeconds }) {
    let parsed: ReturnType<typeof parsePhoneGatewayCredentials>;
    try { parsed = parsePhoneGatewayCredentials(credentials); } catch { return false; }
    // With a signing key, every notification must carry a fresh, valid signature.
    return !parsed.signingKey || phoneWebhookSignatureValid(parsed.signingKey, raw, header('x-timestamp'), header('x-signature'), nowSeconds);
  },
  parse(body) {
    const root = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const payload = root.payload && typeof root.payload === 'object' ? root.payload as Record<string, unknown> : {};
    if (root.event === 'system:ping') return { kind: 'heartbeat' };
    if (root.event === 'sms:received') {
      const id = text(payload.messageId, 200);
      const message = text(payload.message, 1600);
      if (!id || !/^[A-Za-z0-9_.:-]+$/.test(id) || !message) return { kind: 'ignored' };
      const at = typeof payload.receivedAt === 'string' && Number.isFinite(Date.parse(payload.receivedAt)) ? new Date(payload.receivedAt) : null;
      return { kind: 'received', from: normalizeMobileNumber(payload.sender), text: message, providerId: 'phone-in:' + id, at };
    }
    const status = phoneDeliveryStatus(root.event);
    const messageId = text(payload.messageId, 200);
    if (status && messageId) return { kind: 'status', providerMessageId: messageId, status, reason: text(payload.reason, 120) };
    return { kind: 'ignored' };
  },
};

export const SMS_INBOUND_ADAPTERS: Readonly<Record<string, SmsInboundAdapter>> = { [businessPhoneInbound.route]: businessPhoneInbound };

const STATUS_RANK: Record<string, number> = { QUEUED: 0, UNKNOWN: 0, SENT: 1, DELIVERED: 2, FAILED: 2, READ: 3 };
const ZAMBIA = /^\+260[79][0-9]{8}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function createSmsInboundHandler(db: SupabaseClient, adapter: SmsInboundAdapter, now: () => Date = () => new Date()): RequestHandler[] {
  return [express.raw({ type: 'application/json', limit: '64kb' }), async (req, res) => {
    try {
      const key = typeof req.query.key === 'string' ? req.query.key : '';
      if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return res.sendStatus(401);
      const { data: connection, error } = await db.from('integration_connections').select('id,organization_id,credential_ciphertext')
        .eq('provider_key', adapter.providerKey).eq('status', 'ACTIVE').eq('sms_inbound_digest', digest(key)).maybeSingle();
      if (error) throw error;
      if (!connection?.credential_ciphertext) return res.sendStatus(401);
      const raw: Buffer | null = (req as Request & { rawBody?: Buffer }).rawBody ?? (Buffer.isBuffer(req.body) ? req.body : null);
      if (!raw) return res.sendStatus(415);
      let credentials: Record<string, unknown>;
      try { credentials = decryptConnectorCredentials(connection.credential_ciphertext); } catch { return res.sendStatus(401); }
      const nowDate = now();
      if (!adapter.authenticate({ credentials, raw, header: (name) => String(req.header(name) ?? ''), nowSeconds: Math.floor(nowDate.getTime() / 1000) })) return res.sendStatus(401);
      let body: unknown;
      try { body = Buffer.isBuffer(req.body) ? JSON.parse(raw.toString('utf8')) : req.body; } catch { return res.sendStatus(400); }
      const event = adapter.parse(body);
      // Any authentic notification shows the route is alive.
      await db.from('integration_connections').update({ last_event_at: nowDate.toISOString() })
        .eq('organization_id', connection.organization_id).eq('id', connection.id).then(() => undefined, () => undefined);

      if (event.kind === 'received') {
        // Not a Zambian mobile number (a service name, a shortcode, abroad): nothing to keep.
        if (!event.from || !ZAMBIA.test(event.from)) return res.sendStatus(200);
        const at = event.at && event.at <= nowDate ? event.at : nowDate;
        const { error: receiveError } = await db.rpc('customer_sms_inbound', {
          p_org: connection.organization_id, p_connection: connection.id, p_digest: digest(key), p_route: adapter.route,
          p_phone: event.from, p_provider_id: event.providerId, p_body: event.text, p_occurred_at: at.toISOString(),
        });
        if (receiveError) throw receiveError;
        return res.sendStatus(200);
      }
      if (event.kind === 'status') {
        const { data: message, error: lookupError } = await db.from('communication_messages').select('id,delivery_status,provenance')
          .eq('organization_id', connection.organization_id).eq('connection_id', connection.id).eq('provider_message_id', event.providerMessageId)
          .eq('channel', 'SMS').eq('direction', 'OUTBOUND').maybeSingle();
        if (lookupError) throw lookupError;
        if (!message || (STATUS_RANK[event.status] ?? 0) <= (STATUS_RANK[message.delivery_status] ?? 0)) return res.sendStatus(200);
        const { error: updateError } = await db.from('communication_messages').update({
          delivery_status: event.status, updated_at: nowDate.toISOString(),
          provenance: { ...(message.provenance ?? {}), delivery_report: { status: event.status, failure_reason: event.reason, received_at: nowDate.toISOString() } },
        }).eq('organization_id', connection.organization_id).eq('id', message.id).eq('delivery_status', message.delivery_status);
        if (updateError) throw updateError;
      }
      return res.sendStatus(200);
    } catch { return res.sendStatus(503); }
  }];
}

/** How long a route can be silent before staff are warned. The phone checks in every 10 minutes. */
export const SMS_SILENT_MINUTES = 30;

/** Is this SMS route still syncing? Only routes that check in regularly can say. */
export function smsRouteHealth(connection: { provider_key: string; status: string; sync_status?: string | null; last_event_at?: string | null; configuration?: Record<string, unknown> | null; updated_at?: string | null },
  now: Date = new Date()): { state: 'OK' | 'SILENT' | 'UNKNOWN'; since: string | null } {
  if (connection.provider_key !== PHONE_SMS_PROVIDER_KEY || connection.status !== 'ACTIVE' || connection.sync_status !== 'CONNECTED') return { state: 'UNKNOWN', since: null };
  if (connection.configuration?.heartbeat !== true) return { state: 'UNKNOWN', since: null };
  // Since the later of the last notification and the (re)connection.
  const times = [Date.parse(connection.last_event_at ?? ''), Date.parse(String(connection.configuration?.heartbeat_since ?? ''))].filter(Number.isFinite);
  const last = times.length ? Math.max(...times) : NaN;
  if (!Number.isFinite(last)) return { state: 'UNKNOWN', since: null };
  return now.getTime() - last > SMS_SILENT_MINUTES * 60_000 ? { state: 'SILENT', since: new Date(last).toISOString() } : { state: 'OK', since: null };
}
