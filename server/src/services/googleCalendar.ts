import { previewOrganizationAllowed } from './googlePreviewOrganizations.js';
import { GOOGLE_SIGN_IN_AGAIN_CODES } from './googleSignIn.js';
import { decryptConnectorCredentials } from './integrationCredentialVault.js';
import { googleWorkspaceAdapter } from './googleWorkspaceAdapter.js';

// Only calendars this Google account owns. Guests, sharing and other people's calendars stay out of reach.
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const MAX_PAGES = 5;

export function googleCalendarEnabled(org?: string): boolean {
  return process.env.PLATFORM_GOOGLE_CALENDAR_ENABLED === 'true' ||
    previewOrganizationAllowed(org, process.env.PLATFORM_GOOGLE_CALENDAR_PREVIEW_ORGANIZATION_ID,
      process.env.PLATFORM_GOOGLE_CALENDAR_PREVIEW_ORGANIZATION_IDS);
}
export function calendarAllowed(configuration: any, org?: string): boolean {
  return googleCalendarEnabled(org) && typeof configuration?.provider_identity?.subject === 'string' &&
    Array.isArray(configuration.granted_provider_scopes) && configuration.granted_provider_scopes.includes(GOOGLE_CALENDAR_SCOPE);
}

export class CalendarError extends Error { constructor(readonly code: string, readonly status: number) { super(code); } }

export type CalendarEvent = {
  id: string; title: string; start: string; end: string; allDay: boolean; location: string; notes: string;
  /** Repeats, has guests, private or made by someone else: shown here, changed in Google Calendar. */
  canEdit: boolean;
};
export type EventInput = { title: string; start: string; end: string; allDay: boolean; location: string; notes: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const realDate = (value: string) => DATE.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) ? value.trim() : null;

/** For all-day events, `end` is the last day itself; Google wants the day after. */
export function parseEventInput(body: any): EventInput | null {
  if (!body || typeof body !== 'object' || typeof body.allDay !== 'boolean' || typeof body.start !== 'string' || typeof body.end !== 'string') return null;
  const title = text(body.title, 250), location = text(body.location ?? '', 500), notes = text(body.notes ?? '', 4000);
  if (!title || location === null || notes === null) return null;
  if (body.allDay ? !realDate(body.start) || !realDate(body.end) || body.end < body.start
    : !INSTANT.test(body.start) || !INSTANT.test(body.end) || !(Date.parse(body.end) > Date.parse(body.start))) return null;
  return { title, location, notes, allDay: body.allDay, start: body.start, end: body.end };
}
const shiftDay = (day: string, by: number) => new Date(Date.parse(day) + by * 86400000).toISOString().slice(0, 10);

function eventBody(input: EventInput) {
  // Clearing the unused form lets an all-day event become a timed one, and back.
  const point = (value: string) => input.allDay ? { date: value, dateTime: null, timeZone: null } : { dateTime: new Date(value).toISOString(), date: null };
  return { summary: input.title, location: input.location, description: input.notes,
    start: point(input.start), end: point(input.allDay ? shiftDay(input.end, 1) : input.end) };
}

/** The same visit, or the same press of Save, always gets the same event, so repeating it never adds a second one. */
export const calendarEventId = (kind: 'job' | 'new', uuid: string) => (kind === 'job' ? 'ene' : 'enn') + uuid.replace(/-/g, '').toLowerCase();

function readEvent(raw: any): CalendarEvent | null {
  if (!raw || typeof raw.id !== 'string' || raw.status === 'cancelled') return null;
  const allDay = typeof raw.start?.date === 'string';
  const start = allDay ? raw.start.date : raw.start?.dateTime, end = allDay ? raw.end?.date : raw.end?.dateTime;
  if (typeof start !== 'string' || typeof end !== 'string') return null;
  const hidden = raw.visibility === 'private' || raw.visibility === 'confidential';
  return {
    id: raw.id, allDay, start, end: allDay ? shiftDay(end, -1) : end,
    // Private events belong to the person, not the business: only the time is shown.
    title: hidden ? 'Busy' : String(raw.summary ?? '') || 'No title',
    location: hidden ? '' : String(raw.location ?? ''), notes: hidden ? '' : String(raw.description ?? ''),
    canEdit: !hidden && !raw.recurringEventId && !raw.recurrence && !raw.locked && !(raw.attendees?.length) &&
      (raw.eventType ?? 'default') === 'default' && raw.organizer?.self !== false,
  };
}

async function accessToken(ciphertext: string): Promise<string> {
  let current: any;
  try { current = decryptConnectorCredentials(ciphertext); } catch { throw new CalendarError('CALENDAR_SIGN_IN_AGAIN', 409); }
  if (typeof current.access_token === 'string' && current.access_token && (!current.expires_at || current.expires_at > Date.now() + 30000)) return current.access_token;
  const next = await googleWorkspaceAdapter.refreshCredentials(JSON.stringify(current));
  if (next.status !== 'CONNECTED') throw GOOGLE_SIGN_IN_AGAIN_CODES.has(next.reasonCode)
    ? new CalendarError('CALENDAR_SIGN_IN_AGAIN', 409) : new CalendarError('CALENDAR_UNAVAILABLE', 503);
  return String(JSON.parse(next.credentialRef).access_token);
}

export async function openCalendar(ciphertext: string) {
  const token = await accessToken(ciphertext);
  async function call(method: string, path: string, query: Record<string, string>, body?: unknown, etag?: string) {
    let response: Response;
    try {
      response = await fetch(API + path + '?' + new URLSearchParams(query), {
        method, headers: { authorization: 'Bearer ' + token, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(etag ? { 'if-match': etag } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000),
      });
    } catch { throw new CalendarError('CALENDAR_UNAVAILABLE', 503); }
    if (response.status === 204) return null;
    const data: any = await response.json().catch(() => null);
    if (response.ok) return data;
    const reason = String(data?.error?.errors?.[0]?.reason ?? data?.error?.status ?? '');
    if (response.status === 403 && /accessNotConfigured|SERVICE_DISABLED/i.test(reason)) throw new CalendarError('CALENDAR_NOT_SWITCHED_ON', 503);
    if (response.status === 401 || (response.status === 403 && /insufficient/i.test(reason))) throw new CalendarError('CALENDAR_SIGN_IN_AGAIN', 409);
    if (response.status === 404 || response.status === 410) throw new CalendarError('CALENDAR_EVENT_GONE', 404);
    if (response.status === 409) throw new CalendarError('CALENDAR_EVENT_EXISTS', 409);
    if (response.status === 412) throw new CalendarError('CALENDAR_EVENT_CHANGED', 409);
    throw new CalendarError('CALENDAR_UNAVAILABLE', 503);
  }
  async function editable(id: string) {
    const raw = await call('GET', '/' + encodeURIComponent(id), {});
    const event = readEvent(raw);
    if (!event) throw new CalendarError('CALENDAR_EVENT_GONE', 404);
    if (!event.canEdit) throw new CalendarError('CALENDAR_EVENT_LOCKED', 409);
    return String(raw.etag ?? '');
  }
  return {
    async list(from: string, to: string) {
      const events: CalendarEvent[] = [];
      let pageToken = '';
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const data = await call('GET', '', { timeMin: from, timeMax: to, singleEvents: 'true', orderBy: 'startTime', maxResults: '250', ...(pageToken ? { pageToken } : {}) });
        for (const raw of data?.items ?? []) { const event = readEvent(raw); if (event) events.push(event); }
        pageToken = typeof data?.nextPageToken === 'string' ? data.nextPageToken : '';
        if (!pageToken) break;
      }
      return { events, incomplete: Boolean(pageToken) };
    },
    /** Adds the event, or brings the one already there up to date. Nobody is invited or emailed. */
    async put(id: string, input: EventInput) {
      try { return readEvent(await call('POST', '', { sendUpdates: 'none' }, { id, ...eventBody(input) })); }
      catch (error) {
        if (!(error instanceof CalendarError) || error.code !== 'CALENDAR_EVENT_EXISTS') throw error;
        return readEvent(await call('PATCH', '/' + id, { sendUpdates: 'none' }, { ...eventBody(input), status: 'confirmed' }));
      }
    },
    async has(id: string) {
      try { return (await call('GET', '/' + id, {}))?.status !== 'cancelled'; }
      catch (error) { if (error instanceof CalendarError && error.code === 'CALENDAR_EVENT_GONE') return false; throw error; }
    },
    /** For a job's own event, which Enerlectra made. */
    async clear(id: string) { await call('DELETE', '/' + id, { sendUpdates: 'none' }); },
    async change(id: string, input: EventInput) {
      const etag = await editable(id);
      return readEvent(await call('PATCH', '/' + encodeURIComponent(id), { sendUpdates: 'none' }, eventBody(input), etag));
    },
    async remove(id: string) {
      const etag = await editable(id);
      await call('DELETE', '/' + encodeURIComponent(id), { sendUpdates: 'none' }, undefined, etag);
    },
  };
}
