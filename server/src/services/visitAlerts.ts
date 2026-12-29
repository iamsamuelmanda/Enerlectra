import { createPrivateKey, sign } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_ZONE } from './calendarJobs.js';

export type VisitChange = 'ASSIGNED' | 'MOVED' | 'CANCELLED' | 'UNASSIGNED';
type Row = { id: string; organization_id: string; visit_id: string; notification_type: string; change: VisitChange; visit_title: string; scheduled_start: string | null; created_at: string; read_at: string | null };

const HEADLINE: Record<VisitChange, string> = { ASSIGNED: 'New visit for you', MOVED: 'Your visit has moved', CANCELLED: 'Visit cancelled', UNASSIGNED: 'Visit given to someone else' };
const when = (at: string | null) => at && !Number.isNaN(Date.parse(at))
  ? new Intl.DateTimeFormat('en-GB', { timeZone: DEFAULT_ZONE, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(at)) : '';

/** What the technician reads. The visit opens from it unless it is no longer theirs. */
export function visitAlert(row: Row) {
  const time = when(row.scheduled_start);
  const mine = row.change === 'ASSIGNED' || row.change === 'MOVED';
  return { ...row, title: HEADLINE[row.change] + ': ' + row.visit_title,
    body: row.change === 'CANCELLED' ? 'You don’t need to go' + (time ? ' on ' + time : '') + '.' : row.change === 'UNASSIGNED' ? 'You don’t need to do this visit any more.' : time ? time + '.' : 'No time has been set yet.',
    notificationSource: 'visit' as const,
    ...(mine ? { href: '/workspace/capabilities/FIELD_SERVICE?recordId=' + encodeURIComponent(row.visit_id) } : {}) };
}

/** Until the database has the alerts table, the rest of the notifications keep working. */
const notThereYet = (error: any) => ['42P01', 'PGRST205', 'PGRST204'].includes(error?.code);

export async function readVisitAlerts(db: SupabaseClient, organizationId: string, actorId: string) {
  const { data, error } = await db.from('visit_notifications').select('id,organization_id,visit_id,notification_type,change,visit_title,scheduled_start,created_at,read_at')
    .eq('organization_id', organizationId).eq('recipient_actor_id', actorId).order('created_at', { ascending: false }).limit(50);
  if (error) { if (notThereYet(error)) return []; throw error; }
  return (data ?? []).map(row => visitAlert(row as Row));
}
export async function markVisitAlertRead(db: SupabaseClient, organizationId: string, actorId: string, id: string): Promise<{ id: string; read_at: string } | null> {
  const mine = () => db.from('visit_notifications');
  const { data, error } = await mine().select('id,read_at').eq('organization_id', organizationId).eq('recipient_actor_id', actorId).eq('id', id).maybeSingle();
  if (error) { if (notThereYet(error)) return null; throw error; }
  if (!data || data.read_at) return data as any;
  const saved = await mine().update({ read_at: new Date().toISOString() }).eq('organization_id', organizationId).eq('recipient_actor_id', actorId).eq('id', id).select('id,read_at').single();
  if (saved.error) throw saved.error;
  return saved.data as any;
}

// ---- Alerts on the phone while Enerlectra is closed -------------------------------------------------
// The push carries no content at all, so Google, Apple or Mozilla never see a visit or a customer. The
// phone shows a fixed line and opens Enerlectra, where the person's own sign-in decides what they see.

const HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.notify\.windows\.com$/];
/** Only the browsers' own delivery services: anything else could point our server at a private address. */
export function pushEndpoint(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && HOSTS.some(host => host.test(url.hostname)) ? url.href : null;
  } catch { return null; }
}
export function phoneAlertKeys() {
  const publicKey = process.env.PHONE_ALERT_PUBLIC_KEY ?? '', privateKey = process.env.PHONE_ALERT_PRIVATE_KEY ?? '';
  const point = Buffer.from(publicKey, 'base64url');
  return point.length === 65 && point[0] === 4 && Buffer.from(privateKey, 'base64url').length === 32 ? { publicKey, privateKey, point } : null;
}
function authorization(endpoint: string, keys: NonNullable<ReturnType<typeof phoneAlertKeys>>) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: process.env.APP_URL?.startsWith('https://') ? process.env.APP_URL : 'https://app.enerlectra.com' });
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: keys.point.subarray(1, 33).toString('base64url'), y: keys.point.subarray(33).toString('base64url'), d: keys.privateKey } });
  return 'vapid t=' + unsigned + '.' + sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url') + ', k=' + keys.publicKey;
}

/** Tell phones about alerts nobody has been told about yet. Each alert is claimed first, so it rings once. */
export async function sendPhoneAlerts(db: SupabaseClient, organizationId: string, request: typeof fetch = fetch) {
  const keys = phoneAlertKeys();
  if (!keys) return 0;
  const { data: claimed, error } = await db.from('visit_notifications').update({ phone_alerted_at: new Date().toISOString() })
    .eq('organization_id', organizationId).is('phone_alerted_at', null).is('read_at', null)
    .gte('created_at', new Date(Date.now() - 15 * 60000).toISOString()).select('recipient_actor_id');
  if (error) { if (notThereYet(error)) return 0; throw error; }
  const people = [...new Set((claimed ?? []).map((row: any) => row.recipient_actor_id as string))];
  if (!people.length) return 0;
  const { data: off, error: offError } = await db.from('actor_notification_preferences').select('actor_id').eq('organization_id', organizationId)
    .eq('notification_type', 'VISIT_ASSIGNED').eq('enabled', false).in('actor_id', people);
  if (offError) throw offError;
  const quiet = new Set((off ?? []).map((row: any) => row.actor_id));
  const { data: devices, error: deviceError } = await db.from('actor_push_devices').select('id,endpoint').in('actor_id', people.filter(id => !quiet.has(id)));
  if (deviceError) throw deviceError;
  const sent = await Promise.all((devices ?? []).map(async (device: any) => {
    const endpoint = pushEndpoint(device.endpoint);
    if (!endpoint) return false;
    try {
      const response = await request(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { authorization: authorization(endpoint, keys), ttl: '43200', urgency: 'high' } });
      // The person removed the permission or the browser: stop trying.
      if (response.status === 404 || response.status === 410) await db.from('actor_push_devices').delete().eq('id', device.id);
      return response.ok;
    } catch { return false; }
  }));
  return sent.filter(Boolean).length;
}

const CHANGES_VISITS = /^\/(?:capability-operations|operations)\//;
/** After a change that may have touched a visit is saved, ring the phones. Never delays or undoes the save. */
export function phoneAlertsAfterSaving(db: SupabaseClient) {
  return (req: Request, res: Response, next: NextFunction) => {
    const organizationId = req.header('x-organization-id');
    if (req.method !== 'GET' && organizationId && CHANGES_VISITS.test(req.path)) res.on('finish', () => {
      if (res.statusCode < 300) sendPhoneAlerts(db, organizationId).catch(() => { /* The alert is still in the app. */ });
    });
    next();
  };
}
