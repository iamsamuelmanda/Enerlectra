import { apiGet, apiPatch, apiPost, type ApiWriteScope } from './api';

export type CalendarEvent = { id: string; title: string; start: string; end: string; allDay: boolean; location: string; notes: string; canEdit: boolean };
export type CalendarJob = { capability: 'FIELD_SERVICE' | 'INSTALLATION' | 'MAINTENANCE'; id: string; title: string; label: string; status: string; start: string; end: string; allDay: boolean; site: string; address: string; google: 'ADDED' | 'NOT_ADDED' | 'DIFFERENT_TIME' };
export type EventDraft = { title: string; allDay: boolean; start: string; end: string; location: string; notes: string };
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const base = '/calendar';

export const readCalendar = (from: Date, to: Date, connection: string | null, scope: ApiWriteScope, signal: AbortSignal) =>
  apiGet<{ organizationId: string; events: CalendarEvent[]; jobs: CalendarJob[]; incomplete: boolean }>(base + '?' + new URLSearchParams({
    from: from.toISOString(), to: to.toISOString(), timeZone: zone(), ...(connection ? { connection } : {}) }), scope, signal);
export const calendarStatus = (scope: ApiWriteScope, job?: string) => apiGet<{ connected: boolean; added?: boolean }>(base + '/status' + (job ? '?job=' + encodeURIComponent(job) : ''), scope);
export const addEvent = (draft: EventDraft, attemptId: string, connection: string | null, scope: ApiWriteScope) => apiPost<{ event: CalendarEvent }>(base + '/events', { ...draft, attemptId, ...(connection ? { connection } : {}) }, scope);
export const changeEvent = (id: string, draft: EventDraft, connection: string | null, scope: ApiWriteScope) => apiPatch<{ event: CalendarEvent }>(base + '/events/' + encodeURIComponent(id), { ...draft, ...(connection ? { connection } : {}) }, scope);
export const deleteEvent = (id: string, connection: string | null, scope: ApiWriteScope) => apiPost(base + '/events/' + encodeURIComponent(id) + '/delete', connection ? { connection } : {}, scope);
export const putJobOnCalendar = (capability: string, id: string, connection: string | null, scope: ApiWriteScope) => apiPost(base + '/jobs/' + capability + '/' + encodeURIComponent(id), { timeZone: zone(), ...(connection ? { connection } : {}) }, scope);
