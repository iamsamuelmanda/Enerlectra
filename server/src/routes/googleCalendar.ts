import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { CalendarError, calendarEventId, openCalendar, parseEventInput } from '../services/googleCalendar.js';
import { calendarConnections, DEFAULT_ZONE, isPlanned, jobEvent, OFF_CALENDAR, PLANNED, plannedColumns, toJob, withSites, type Job, type PlannedKey } from '../services/calendarJobs.js';
import { fieldVisitAssigneeScope } from '../services/fieldVisitAccess.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENT_ID = /^[A-Za-z0-9_]{5,1024}$/;
const MAX_DAYS = 62;

export function createGoogleCalendarRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);

  async function context(req: Request) {
    const auth = req.header('authorization') ?? '';
    const tenant = await resolver.resolve({
      accessToken: auth.startsWith('Bearer ') ? auth.slice(7).trim() : '', organizationId: req.header('x-organization-id') || undefined,
      correlationId: req.header('x-correlation-id') || randomUUID(), requestId: req.header('x-request-id') || randomUUID(), source: 'api',
    });
    // The business calendar is for whoever plans the work. Technicians get their own visits on Home.
    if (!tenant.permissions.includes('work.assign')) throw new CalendarError('CALENDAR_ACCESS_DENIED', 403);
    return tenant;
  }
  type Tenant = Awaited<ReturnType<typeof context>>;

  const connections = (tenant: Tenant) => calendarConnections(db, tenant.organizationId);
  async function calendar(tenant: Tenant, connectionId: unknown) {
    const rows = await connections(tenant);
    const row = connectionId ? rows.find((item: any) => item.id === connectionId) : rows[0];
    if (!row) throw new CalendarError('CALENDAR_NOT_CONNECTED', 404);
    return openCalendar(row.credential_ciphertext as string);
  }

  function visible(tenant: Tenant, key: PlannedKey) {
    return tenant.permissions.includes('site.read') && tenant.operatingContext.capabilities.includes(key);
  }
  function jobQuery(tenant: Tenant, key: PlannedKey) {
    let query: any = db.from(PLANNED[key].table).select(plannedColumns(key)).eq('organization_id', tenant.organizationId);
    const only = key === 'FIELD_SERVICE' ? fieldVisitAssigneeScope(tenant) : null;
    if (only) query = query.eq('assigned_to', only);
    return query;
  }
  async function jobsBetween(tenant: Tenant, from: string, to: string, timeZone: string): Promise<Job[]> {
    const keys = (Object.keys(PLANNED) as PlannedKey[]).filter(key => visible(tenant, key));
    const found = await Promise.all(keys.map(async key => {
      const at = PLANNED[key].timed ? 'scheduled_start' : 'due_at';
      const { data, error } = await jobQuery(tenant, key).gte(at, from).lt(at, to).not('status', 'in', '(' + OFF_CALENDAR.join(',') + ')').order(at).limit(500);
      if (error) throw new CalendarError('CALENDAR_UNAVAILABLE', 503);
      return (await withSites(db, tenant.organizationId, data ?? [])).map(row => toJob(key, row, timeZone));
    }));
    return found.flat().filter((job): job is Job => Boolean(job)).sort((a, b) => a.start.localeCompare(b.start));
  }
  const zone = (value: unknown) => {
    const wanted = typeof value === 'string' && value.length <= 64 ? value : DEFAULT_ZONE;
    try { new Intl.DateTimeFormat('en', { timeZone: wanted }); return wanted; } catch { return DEFAULT_ZONE; }
  };

  const run = (work: (req: Request, res: Response, tenant: Tenant) => Promise<unknown>) => async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    try { await work(req, res, await context(req)); }
    catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      if (error instanceof CalendarError) return res.status(error.status).json({ error: MESSAGES[error.code] ?? MESSAGES.CALENDAR_UNAVAILABLE, code: error.code });
      return res.status(500).json({ error: MESSAGES.CALENDAR_UNAVAILABLE, code: 'CALENDAR_UNAVAILABLE' });
    }
  };

  router.get('/status', run(async (_req, res, tenant) => {
    const rows = await connections(tenant);
    return res.json({ organizationId: tenant.organizationId, connected: rows.length > 0 });
  }));
  router.get('/', run(async (req, res, tenant) => {
    const from = Date.parse(String(req.query.from ?? '')), to = Date.parse(String(req.query.to ?? ''));
    if (Number.isNaN(from) || Number.isNaN(to) || to <= from || to - from > MAX_DAYS * 86400000) return res.status(400).json({ error: 'Choose a shorter range of days.', code: 'CALENDAR_RANGE_INVALID' });
    const [start, end] = [new Date(from).toISOString(), new Date(to).toISOString()];
    const google = await calendar(tenant, req.query.connection);
    const [{ events, incomplete }, jobs] = await Promise.all([google.list(start, end), jobsBetween(tenant, start, end, zone(req.query.timeZone))]);
    const byId = new Map(events.map(event => [event.id, event]));
    const shown = jobs.map(job => {
      const event = byId.get(calendarEventId('job', job.id));
      if (event) byId.delete(event.id);
      const same = event && event.allDay === job.allDay && (job.allDay ? event.start === job.start && event.end === job.end
        : Date.parse(event.start) === Date.parse(job.start) && Date.parse(event.end) === Date.parse(job.end));
      return { ...job, google: !event ? 'NOT_ADDED' : same ? 'ADDED' : 'DIFFERENT_TIME' };
    });
    return res.json({ organizationId: tenant.organizationId, events: [...byId.values()], jobs: shown, incomplete });
  }));
  router.post('/events', run(async (req, res, tenant) => {
    const input = parseEventInput(req.body);
    if (!input || !UUID.test(String(req.body?.attemptId ?? ''))) return res.status(400).json({ error: 'Add a title, a start and an end that comes after it.', code: 'CALENDAR_EVENT_INVALID' });
    const event = await (await calendar(tenant, req.body.connection)).put(calendarEventId('new', req.body.attemptId), input);
    return res.status(201).json({ organizationId: tenant.organizationId, event });
  }));
  router.patch('/events/:id', run(async (req, res, tenant) => {
    const input = parseEventInput(req.body);
    if (!input || !EVENT_ID.test(String(req.params.id))) return res.status(400).json({ error: 'Add a title, a start and an end that comes after it.', code: 'CALENDAR_EVENT_INVALID' });
    const event = await (await calendar(tenant, req.body.connection)).change(String(req.params.id), input);
    return res.json({ organizationId: tenant.organizationId, event });
  }));
  router.post('/events/:id/delete', run(async (req, res, tenant) => {
    if (!EVENT_ID.test(String(req.params.id))) return res.status(400).json({ error: 'That event can’t be opened.', code: 'CALENDAR_EVENT_INVALID' });
    await (await calendar(tenant, req.body?.connection)).remove(String(req.params.id));
    return res.json({ organizationId: tenant.organizationId, deleted: true });
  }));
  router.post('/jobs/:capability/:id', run(async (req, res, tenant) => {
    const key = String(req.params.capability) as PlannedKey, id = String(req.params.id);
    if (!isPlanned(key) || !UUID.test(id) || !visible(tenant, key)) return res.status(404).json({ error: 'That job can’t be found.', code: 'CALENDAR_JOB_NOT_FOUND' });
    const { data, error } = await jobQuery(tenant, key).eq('id', id).maybeSingle();
    if (error) throw new CalendarError('CALENDAR_UNAVAILABLE', 503);
    if (!data) return res.status(404).json({ error: 'That job can’t be found.', code: 'CALENDAR_JOB_NOT_FOUND' });
    const job = toJob(key, (await withSites(db, tenant.organizationId, [data]))[0], zone(req.body?.timeZone));
    if (!job || OFF_CALENDAR.includes(job.status)) return res.status(409).json({ error: 'Set the day for this job first.', code: 'CALENDAR_JOB_NOT_PLANNED' });
    await (await calendar(tenant, req.body?.connection)).put(calendarEventId('job', id), jobEvent(job));
    return res.json({ organizationId: tenant.organizationId, added: true });
  }));
  return router;
}

const MESSAGES: Record<string, string> = {
  CALENDAR_ACCESS_DENIED: 'Your role doesn’t include the business calendar.',
  CALENDAR_NOT_CONNECTED: 'Google Calendar isn’t connected yet.',
  CALENDAR_SIGN_IN_AGAIN: 'Google needs you to sign in again.',
  CALENDAR_NOT_SWITCHED_ON: 'Google Calendar isn’t switched on for Enerlectra yet.',
  CALENDAR_EVENT_GONE: 'That event is no longer in Google Calendar.',
  CALENDAR_EVENT_LOCKED: 'This event repeats, has guests or is private. Change it in Google Calendar.',
  CALENDAR_EVENT_CHANGED: 'Someone just changed this event. Open it again to see the latest.',
  CALENDAR_UNAVAILABLE: 'Google Calendar didn’t answer. Try again.',
};
