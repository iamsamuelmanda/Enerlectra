import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarError, calendarAllowed, calendarEventId, openCalendar, type EventInput } from './googleCalendar.js';

/** Jobs with a day on them, from each work area that plans one. */
export const PLANNED = {
  FIELD_SERVICE: { table: 'field_service_orders', timed: true, label: 'Site visit' },
  INSTALLATION: { table: 'installation_orders', timed: false, label: 'Installation' },
  MAINTENANCE: { table: 'maintenance_plans', timed: false, label: 'Maintenance' },
} as const;
export type PlannedKey = keyof typeof PLANNED;
export type Job = { capability: PlannedKey; id: string; title: string; label: string; status: string; start: string; end: string; allDay: boolean; site: string; address: string };
export const isPlanned = (key: string): key is PlannedKey => Object.hasOwn(PLANNED, key);
export const DEFAULT_ZONE = 'Africa/Lusaka';
/** A job that won't happen doesn't belong on a calendar. */
export const OFF_CALENDAR = ['CANCELLED', 'FAILED'];
export const plannedColumns = (key: PlannedKey) => 'id,title,status,site_id,' + (PLANNED[key].timed ? 'scheduled_start,scheduled_end' : 'due_at');

export function toJob(key: PlannedKey, row: any, timeZone: string): Job | null {
  const plan = PLANNED[key], at = plan.timed ? row.scheduled_start : row.due_at;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return null;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
  const booked = plan.timed && typeof row.scheduled_end === 'string' && Date.parse(row.scheduled_end) > Date.parse(at) ? Date.parse(row.scheduled_end) : Date.parse(at) + 3600000;
  return { capability: key, id: row.id, title: row.title, label: plan.label, status: row.status, allDay: !plan.timed,
    start: plan.timed ? new Date(at).toISOString() : day, end: plan.timed ? new Date(booked).toISOString() : day, site: row.site_name ?? '', address: row.site_address ?? '' };
}
export async function withSites(db: SupabaseClient, organizationId: string, rows: any[]) {
  const ids = [...new Set(rows.map(row => row.site_id).filter(Boolean))];
  if (!ids.length) return rows;
  const { data, error } = await db.from('sites').select('id,name,address').eq('organization_id', organizationId).in('id', ids);
  if (error) throw new CalendarError('CALENDAR_UNAVAILABLE', 503);
  const sites = new Map((data ?? []).map((site: any) => [site.id, site]));
  return rows.map(row => ({ ...row, site_name: sites.get(row.site_id)?.name, site_address: sites.get(row.site_id)?.address }));
}
/** Planned jobs this person may see, between two moments. `only` limits visits to one technician. */
export async function jobsBetween(db: SupabaseClient, tenant: { organizationId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } },
  from: string, to: string, timeZone: string, only: string | null): Promise<Job[]> {
  const keys = (Object.keys(PLANNED) as PlannedKey[]).filter(key => jobsVisible(tenant, key));
  const found = await Promise.all(keys.map(async key => {
    const at = PLANNED[key].timed ? 'scheduled_start' : 'due_at';
    let query: any = db.from(PLANNED[key].table).select(plannedColumns(key)).eq('organization_id', tenant.organizationId);
    if (only && key === 'FIELD_SERVICE') query = query.eq('assigned_to', only);
    const { data, error } = await query.gte(at, from).lt(at, to).not('status', 'in', '(' + OFF_CALENDAR.join(',') + ')').order(at).limit(500);
    if (error) throw new CalendarError('CALENDAR_UNAVAILABLE', 503);
    return (await withSites(db, tenant.organizationId, data ?? [])).map(row => toJob(key, row, timeZone));
  }));
  return found.flat().filter((job): job is Job => Boolean(job)).sort((a, b) => a.start.localeCompare(b.start));
}
export const jobsVisible = (tenant: { permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } }, key: PlannedKey) =>
  tenant.permissions.includes('site.read') && tenant.operatingContext.capabilities.includes(key);
export const jobEvent = (job: Job): EventInput => ({ title: (job.label + ': ' + job.title).slice(0, 250), start: job.start, end: job.end, allDay: job.allDay,
  location: (job.address || job.site).slice(0, 500), notes: 'From Enerlectra' + (job.site ? '\nSite: ' + job.site : '') });

export async function calendarConnections(db: SupabaseClient, organizationId: string) {
  const { data, error } = await db.from('integration_connections').select('id,configuration,credential_ciphertext,access_scopes')
    .eq('organization_id', organizationId).eq('provider_key', 'GOOGLE_WORKSPACE').eq('status', 'ACTIVE').order('created_at', { ascending: false }).limit(20);
  if (error) throw new CalendarError('CALENDAR_UNAVAILABLE', 503);
  return (data ?? []).filter((row: any) => row.credential_ciphertext && row.access_scopes?.read === true && calendarAllowed(row.configuration, organizationId));
}

/**
 * The calendar follows the job. Once someone has put a job on Google Calendar, moving, renaming or
 * cancelling the job in Enerlectra does the same there. A job nobody added is left alone.
 */
export async function followJobOnCalendar(db: SupabaseClient, organizationId: string, key: PlannedKey, id: string) {
  const rows = await calendarConnections(db, organizationId);
  if (!rows.length) return;
  const { data, error } = await db.from(PLANNED[key].table).select(plannedColumns(key)).eq('organization_id', organizationId).eq('id', id).maybeSingle();
  if (error || !data) return;
  const job = OFF_CALENDAR.includes((data as any).status) ? null : toJob(key, (await withSites(db, organizationId, [data]))[0], DEFAULT_ZONE);
  const eventId = calendarEventId('job', id);
  for (const row of rows) {
    const google = await openCalendar(row.credential_ciphertext as string);
    if (await google.has(eventId)) await (job ? google.put(eventId, jobEvent(job)) : google.clear(eventId));
  }
}
