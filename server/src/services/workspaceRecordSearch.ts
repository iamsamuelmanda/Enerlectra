import type { SupabaseClient } from '@supabase/supabase-js';
import { NATIVE_RECORD_DOMAINS } from './nativeRecordDomains.js';
import { resourceSearchFilter } from './resourceSearch.js';
import { monitoringAlertNextStep } from './monitoringAlertGuidance.js';

export type WorkspaceSearchKind = 'customer' | 'site' | 'asset' | 'payment' | 'alert' | 'activity' | 'record';
export interface WorkspaceSearchHit {
  id: string;
  kind: WorkspaceSearchKind;
  title: string;
  detail: string;
  href: string;
  status?: string;
  nextStep?: string | null;
  occurredAt?: string;
}
export interface WorkspaceSearchContext {
  organizationId: string;
  actorId?: string;
  permissions: readonly string[];
  operatingContext: { capabilities: readonly string[] };
}

const alertDomain = NATIVE_RECORD_DOMAINS.MONITORING;
const paymentDomain = NATIVE_RECORD_DOMAINS.PAYMENT_RECONCILIATION;
const recordHref = (key: string, id: string) => '/workspace/capabilities/' + key + '?recordId=' + encodeURIComponent(id);
const siteHref = (kind: 'site' | 'asset', id: string) => '/workspace/capabilities/SITE_MANAGEMENT?' + kind + 'Id=' + encodeURIComponent(id);
const label = (text: string) => text.toLowerCase().replaceAll('_', ' ');
const text = (value: unknown) => typeof value === 'string' ? value : '';
const rowStatus = (value: unknown) => text(value) ? { status: text(value) } : {};
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const pageSize = 8;
// Titled work records people look for by name: cases, follow-ups, inspections, checks and so on.
const TITLED_WORK: ReadonlyArray<readonly [keyof typeof NATIVE_RECORD_DOMAINS, string]> = [
  ['CUSTOMER_SUPPORT', 'Support case'], ['CUSTOMER_MANAGEMENT', 'Customer follow-up'], ['SITE_MANAGEMENT', 'Site inspection'],
  ['INSTALLATION', 'Installation'], ['COMMISSIONING', 'Commissioning check'], ['WARRANTY', 'Warranty claim'],
  ['MAINTENANCE', 'Maintenance plan'], ['FIELD_SERVICE', 'Service & repair job'], ['CONTRACT_MANAGEMENT', 'Contract'], ['REMOTE_SERVICE', 'Remote service request'],
];

export async function searchWorkspaceRecords(db: SupabaseClient, t: WorkspaceSearchContext, options: { query: string; kind?: WorkspaceSearchKind; recordId?: string }) {
  const query = options.query.trim().replace(/\s+/g, ' ').slice(0, 120);
  const requestedId = options.recordId;
  if (requestedId !== undefined && (!idPattern.test(requestedId) || !options.kind)) return {results: [], partial: false};
  let activityPartial = false;
  const context = new Set(t.operatingContext.capabilities);
  const can = new Set(t.permissions);
  const jobs: Array<Promise<WorkspaceSearchHit[]>> = [];
  const include = (kind: WorkspaceSearchKind) => !options.kind || options.kind === kind;
  const normalizedQuery = query.toLowerCase();
  const matchRanks = new Map<string, number>();
  const rankKey = (kind: WorkspaceSearchKind, id: string) => kind + ':' + id;
  const rank = (row: WorkspaceSearchHit) => matchRanks.get(rankKey(row.kind,row.id)) ?? 0;

  async function records(kind: WorkspaceSearchKind, table: string, columns: string, fields: string[], map: (r: Record<string, unknown>, id: string) => Omit<WorkspaceSearchHit, 'id' | 'kind'>, identifierFields: string[] = [], exactLabelFields: string[] = []) {
    const scoped = () => db.from(table).select(columns).eq('organization_id', t.organizationId);
    const bounded = (request: ReturnType<typeof scoped>) => request.order('created_at', {ascending:false}).order('id', {ascending:false}).limit(pageSize);
    const result = requestedId
      ? [await bounded(scoped().eq('id', requestedId))]
      : await Promise.all([
        ...[identifierFields, exactLabelFields].filter(group => group.length)
          .map(group => bounded(scoped().or(resourceSearchFilter(group, query, 'exact')))),
        bounded(scoped().or(resourceSearchFilter(fields, query))),
      ]);
    for (const group of result) if (group.error) throw group.error;
    const rows = result.flatMap(group => group.data ?? []) as unknown as Record<string, unknown>[];
    return [...new Map(rows.map(row => [row.id,row])).values()].flatMap(row => {
      const id = text(row.id);
      if (!idPattern.test(id)) return [];
      const exact = (field: string) => text(row[field]).toLowerCase() === normalizedQuery;
      const rank = requestedId ? 0 : identifierFields.some(exact) ? 2 : exactLabelFields.some(exact) ? 1 : 0;
      matchRanks.set(rankKey(kind,id),rank);
      return [{id, kind, ...map(row, id)}];
    }).sort((a,b) => rank(b) - rank(a)).slice(0,pageSize);
  }

  if (requestedId || query.length >= 2) {
    if (include('customer') && can.has('customer.read')) jobs.push(records('customer', 'customers', 'id,name,email,phone,external_ref,status', ['name','email','phone','external_ref'], (r,id) => ({
      title: text(r.name), detail: [r.email, r.phone, r.external_ref].filter(Boolean).join(' · ') || 'Customer record', href: '/workspace/customers/' + encodeURIComponent(id), ...rowStatus(r.status),
    }), ['external_ref','email','phone'], ['name']));
    if (include('site') && can.has('site.read')) jobs.push(records('site', 'sites', 'id,name,address,status', ['name','address'], (r,id) => ({
      title: text(r.name), detail: text(r.address) || 'Site', href: siteHref('site',id), ...rowStatus(r.status),
    }), [], ['name','address']));
    if (include('asset') && can.has('asset.read')) jobs.push(records('asset', 'assets', 'id,asset_type,manufacturer,model,serial_number,status', ['asset_type','manufacturer','model','serial_number','status'], (r,id) => ({
      title: [r.manufacturer, r.model].filter(Boolean).join(' ') || text(r.asset_type), detail: [r.asset_type,r.serial_number].filter(Boolean).join(' · '), href: siteHref('asset',id), ...rowStatus(r.status),
    }), ['serial_number']));
    if (include('payment') && can.has(paymentDomain.read) && context.has('PAYMENT_RECONCILIATION')) {
      jobs.push(records('payment', paymentDomain.table, 'id,title,provider_transaction_reference,settlement_reference,status', ['title','provider_transaction_reference','settlement_reference'], (r,id) => ({
        title: text(r.title) || 'Payment check',
        detail: [text(r.provider_transaction_reference) && 'Transaction ref: ' + r.provider_transaction_reference, text(r.settlement_reference) && 'Settlement ref: ' + r.settlement_reference].filter(Boolean).join(' · ') || 'Reconciliation record',
        href: recordHref('PAYMENT_RECONCILIATION', id), ...rowStatus(r.status),
      }), ['provider_transaction_reference','settlement_reference'], ['title']));
    }
    if (include('alert') && can.has(alertDomain.read) && context.has('MONITORING')) {
      jobs.push(records('alert', alertDomain.table, 'id,title,status,owner_id', ['title'], (r,id) => ({
        title: text(r.title) || 'Monitoring alert',
        detail: 'Monitoring alert',
        nextStep: monitoringAlertNextStep(r.status, r.owner_id, t.permissions, t.actorId),
        href: recordHref('MONITORING', id),
        ...rowStatus(r.status === 'RESOLVED' ? 'CLOSED' : r.status),
      }), [], ['title']));
    }
  }

  if (!requestedId && query.length >= 2 && include('record')) {
    for (const [key, what] of TITLED_WORK) {
      const domain = NATIVE_RECORD_DOMAINS[key];
      if (!domain || !can.has(domain.read) || !context.has(key)) continue;
      jobs.push(records('record', domain.table, 'id,title,status', ['title'], (r, id) => ({
        title: text(r.title) || what, detail: what, href: recordHref(key, id), ...rowStatus(r.status),
      }), [], ['title']));
    }
  }

  if ((!requestedId && !query && include('activity')) || (requestedId && options.kind === 'activity')) {
    // Reuse native record read authority, never expose raw event payloads, and
    // only link to existing records whose workspace supports exact navigation.
    const allowed = Object.entries(NATIVE_RECORD_DOMAINS).filter(([key, domain]) =>
      key !== 'PORTFOLIO_REPORTING' && context.has(key) && can.has(domain.read));
    if (allowed.length) jobs.push((async () => {
      let eventQuery = db.from('capability_operation_events')
        .select('id,capability_key,record_id,event_type,occurred_at').eq('organization_id', t.organizationId)
        .in('capability_key', allowed.map(([key]) => key));
      if (requestedId) eventQuery = eventQuery.eq('id', requestedId);
      const { data, error } = await eventQuery.order('occurred_at', {ascending:false}).order('id', {ascending:false}).limit(30);
      if (error) throw error;
      const events = (data ?? []).filter(e => idPattern.test(text(e.record_id)) && idPattern.test(text(e.id)) && Number.isFinite(Date.parse(text(e.occurred_at))));
      const hydrated = await Promise.allSettled(allowed.map(async ([key, domain]) => {
        const ids = [...new Set(events.filter(e => e.capability_key === key).map(e => e.record_id))];
        if (!ids.length) return [];
        const target = await db.from(domain.table).select('id,title').eq('organization_id', t.organizationId).in('id', ids);
        if (target.error) throw target.error;
        const titles = new Map((target.data ?? []).map(r => [r.id,r.title]));
        return events.filter(e => e.capability_key === key && titles.has(e.record_id)).map(e => ({
          id: e.id, kind: 'activity' as const, title: text(titles.get(e.record_id)) || label(key),
          detail: label(e.event_type) + ' · ' + label(key), occurredAt: e.occurred_at, href: recordHref(key,e.record_id),
        }));
      }));
      activityPartial = hydrated.some(group => group.status === 'rejected');
      return hydrated.flatMap(group => group.status === 'fulfilled' ? group.value : [])
        .sort((a,b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || a.id.localeCompare(b.id)).slice(0, pageSize);
    })());
  }

  const groups = await Promise.allSettled(jobs);
  // Rank across domains before Ellie truncates citations. Equal ranks keep
  // the reader's deterministic domain/date order; recent activity remains chronological.
  const results = groups.flatMap(group => group.status === 'fulfilled' ? group.value : []).sort((a,b) => rank(b) - rank(a));
  return { results, partial: activityPartial || groups.some(group => group.status === 'rejected') };
}
