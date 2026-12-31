import type { SupabaseClient } from '@supabase/supabase-js';
import { fieldVisitAssigneeScope } from './fieldVisitAccess.js';
import { equipmentConnectionsEnabled } from './equipment/index.js';
import { possibleParts } from './equipment/parts.js';

/**
 * One unit of equipment, whatever its brand, from installation to replacement.
 * Everything here is read from records that already exist (assets, commissioning, monitoring
 * reports, customer cases, visits, warranty, maintenance). Nothing here controls equipment.
 */

export type EvidenceClass = 'VERIFIED_TELEMETRY' | 'STAFF_OBSERVATION' | 'CUSTOMER_REPORT';
export type EquipmentReport = {
  id: string; source: 'MONITORING' | 'CUSTOMER_SUPPORT'; evidence: EvidenceClass;
  channel: 'MANUAL' | 'WHATSAPP' | 'WEBHOOK' | 'ADAPTER'; title: string; severity: string | null;
  alertCode: string | null; observedAt: string; receivedAt: string; status: string;
  stale: 'DELAYED' | 'OLDER_THAN_LATEST' | null; open: boolean;
  /** A customer case opened from a monitoring report is the same fault, not a second one. */
  linkedTo?: string | null;
  /** What the maker's own system says after the first report: when it last happened, when it stopped, how often. */
  lastSeenAt?: string | null; stoppedAt?: string | null; occurrences?: number;
  /** Other connected systems that report the same trouble on this unit. */
  alsoReportedBy?: string[];
};
export type Coverage = { policyReference: string; startsOn: string; endsOn: string; status: string };
export type Visit = { id: string; status: string; dueAt: string | null; assignedTo: string | null; updatedAt: string };
export type NextAction = {
  kind: 'OPEN_CASE' | 'ARRANGE_VISIT' | 'WAIT_FOR_VISIT' | 'RAISE_WARRANTY_CLAIM' | 'RECORD_RESOLUTION' | 'CHECK_CONNECTION' | 'PLAN_MAINTENANCE';
  text: string; reason: string; recordId?: string; recordSource?: 'MONITORING' | 'CUSTOMER_SUPPORT' | 'FIELD_SERVICE';
};

export const OPEN_ALERT = ['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'ESCALATED'];
export const OPEN_CASE = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'WAITING_CUSTOMER'];
export const OPEN_VISIT = ['OPEN', 'DISPATCHED', 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS'];
export const OPEN_CLAIM = ['OPEN', 'UNDER_REVIEW', 'APPROVED', 'IN_REPAIR'];
/** Verified readings older than this mean the connection, not the unit, needs a look. */
export const READINGS_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export function warrantyAt(coverages: Coverage[], day: string): { state: 'COVERED' | 'EXPIRED' | 'NONE'; coverage: Coverage | null } {
  const active = coverages.filter(c => c.status === 'ACTIVE');
  const covering = active.find(c => c.startsOn <= day && day <= c.endsOn);
  if (covering) return { state: 'COVERED', coverage: covering };
  const ended = active.filter(c => c.endsOn < day).sort((a, b) => b.endsOn.localeCompare(a.endsOn))[0];
  return ended ? { state: 'EXPIRED', coverage: ended } : { state: 'NONE', coverage: null };
}

export function readingsFreshness(reports: EquipmentReport[], connected: boolean, now: number, deviceReportedAt: string | null = null) {
  // A connected device with nothing wrong sends no faults, so its own last report counts as a reading.
  const verified = [...reports.filter(r => r.evidence === 'VERIFIED_TELEMETRY').map(r => Date.parse(r.lastSeenAt ?? r.observedAt)), deviceReportedAt ? Date.parse(deviceReportedAt) : NaN].filter(Number.isFinite);
  const last = verified.length ? Math.max(...verified) : null;
  if (last === null) return { state: connected ? 'NO_READINGS_YET' as const : 'NOT_CONNECTED' as const, lastVerifiedAt: null };
  return { state: now - last > READINGS_STALE_AFTER_MS ? 'STALE' as const : 'LIVE' as const, lastVerifiedAt: new Date(last).toISOString() };
}

/** The fault that still matters: the newest open report of each kind, ignoring ones a newer report has overtaken. */
export function openFault(reports: EquipmentReport[]): EquipmentReport | null {
  const live = reports.filter(r => r.open && !r.linkedTo && r.stale !== 'OLDER_THAN_LATEST' && (r.source === 'CUSTOMER_SUPPORT' || r.severity !== 'INFO'));
  if (!live.length) return null;
  const rank = (r: EquipmentReport) => ({ VERIFIED_TELEMETRY: 0, STAFF_OBSERVATION: 1, CUSTOMER_REPORT: 2 })[r.evidence];
  return [...live].sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt) || rank(a) - rank(b))[0];
}

/**
 * After a visit, what the maker's system shows about the fault. Evidence for the person closing it, never a verdict:
 * a fault can stop because the unit was switched off.
 */
export function fixEvidence(fault: EquipmentReport | null, visitedAt: string | null, checkedAt: string | null): { state: 'STOPPED' | 'STILL_REPORTED' | 'NOT_CHECKED_YET'; at: string | null; text: string } | null {
  if (!fault || fault.channel !== 'ADAPTER' || !visitedAt) return null;
  if (!checkedAt || Date.parse(checkedAt) < Date.parse(visitedAt)) return { state: 'NOT_CHECKED_YET', at: checkedAt, text: 'The connected system has not been checked since the visit.' };
  return fault.stoppedAt
    ? { state: 'STOPPED', at: fault.stoppedAt, text: 'The connected system stopped reporting this fault on ' + fault.stoppedAt.slice(0, 10) + '. Confirm the unit is running before you close it.' }
    : { state: 'STILL_REPORTED', at: checkedAt, text: 'The connected system still reports this fault, so it may not be fixed.' };
}

export function nextEquipmentAction(input: {
  manufacturer: string | null; hasCustomer: boolean; fault: EquipmentReport | null;
  openCaseId: string | null; openVisit: Visit | null; lastCompletedVisitAt: string | null;
  openClaimId: string | null; warranty: ReturnType<typeof warrantyAt>;
  readings: ReturnType<typeof readingsFreshness>; nextMaintenanceAt: string | null; canSeeCases: boolean;
  fixEvidence?: ReturnType<typeof fixEvidence>;
}): NextAction | null {
  const { fault } = input;
  const maker = input.manufacturer?.trim() || 'the manufacturer';
  if (fault) {
    const covered = input.warranty.state === 'COVERED' && input.warranty.coverage
      ? ' It is under warranty until ' + input.warranty.coverage.endsOn + '.' : '';
    const source = fault.evidence === 'VERIFIED_TELEMETRY' ? (fault.alsoReportedBy?.length ? 'Readings from more than one connected system (also ' + fault.alsoReportedBy.join(', ') + ') show' : 'Readings from the connected system show')
      : fault.evidence === 'CUSTOMER_REPORT' ? 'The customer reported' : 'Staff reported';
    if (!input.openCaseId && input.canSeeCases && input.hasCustomer && fault.source === 'MONITORING')
      return { kind: 'OPEN_CASE', text: 'Open a customer case for this fault', reason: source + ' "' + fault.title + '" and no case is open for this equipment.' + covered, recordId: fault.id, recordSource: fault.source };
    if (input.openVisit)
      return { kind: 'WAIT_FOR_VISIT', text: 'A site visit is arranged', reason: 'The visit is ' + input.openVisit.status.toLowerCase().replaceAll('_', ' ') + '. Record what was found once it is done.' + covered, recordId: input.openVisit.id, recordSource: 'FIELD_SERVICE' };
    const visitedSinceFault = input.lastCompletedVisitAt && Date.parse(input.lastCompletedVisitAt) >= Date.parse(fault.lastSeenAt ?? fault.observedAt);
    const shown = input.fixEvidence ? ' ' + input.fixEvidence.text : '';
    if (!visitedSinceFault)
      return { kind: 'ARRANGE_VISIT', text: 'Arrange a site visit', reason: source + ' "' + fault.title + '". No technician has visited since.' + covered, recordId: input.openCaseId ?? fault.id, recordSource: input.openCaseId ? 'CUSTOMER_SUPPORT' : fault.source };
    if (input.warranty.state === 'COVERED' && !input.openClaimId)
      return { kind: 'RAISE_WARRANTY_CLAIM', text: 'Raise a warranty claim with ' + maker, reason: 'A technician has visited and the fault date falls inside the warranty (' + input.warranty.coverage!.policyReference + ', until ' + input.warranty.coverage!.endsOn + ').' + shown, recordId: fault.id, recordSource: fault.source };
    return { kind: 'RECORD_RESOLUTION', text: 'Record how the fault was fixed and what it cost', reason: 'A technician has visited since the fault. Close the fault with the outcome and who paid.' + shown, recordId: fault.id, recordSource: fault.source };
  }
  if (input.readings.state === 'STALE')
    return { kind: 'CHECK_CONNECTION', text: 'Check the monitoring connection', reason: 'No verified readings since ' + input.readings.lastVerifiedAt + '. The unit may be fine; the readings are out of date.' };
  if (input.nextMaintenanceAt && Date.parse(input.nextMaintenanceAt) - Date.now() < 14 * 24 * 60 * 60 * 1000)
    return { kind: 'PLAN_MAINTENANCE', text: 'Plan the next maintenance visit', reason: 'Maintenance is due on ' + input.nextMaintenanceAt.slice(0, 10) + '.' };
  return null;
}

export type SuggestedTechnician = { actorId: string; name: string; reason: string };

/**
 * Who to send. A suggestion only: the person arranging the visit chooses, and the visit route still
 * checks that the technician is an active member who can carry out work. Preference order: someone who
 * has already fixed this unit, then this site, then a technician by role, then the lightest open load.
 */
export function rankTechnicians(input: {
  members: Array<{ actorId: string; name: string; roleKeys: string[] }>;
  visits: Array<{ assignedTo: string; status: string; siteId: string | null; assetId: string | null; updatedAt: string }>;
  assetId: string; siteId: string | null;
}): SuggestedTechnician | null {
  if (!input.members.length) return null;
  const done = input.visits.filter(v => v.status === 'COMPLETED');
  const lastAt = (actor: string, match: (v: typeof done[number]) => boolean) =>
    done.filter(v => v.assignedTo === actor && match(v)).map(v => v.updatedAt).sort().pop() ?? null;
  const open = (actor: string) => input.visits.filter(v => v.assignedTo === actor && OPEN_VISIT.includes(v.status)).length;
  const scored = input.members.map(m => {
    const unit = lastAt(m.actorId, v => v.assetId === input.assetId);
    const site = input.siteId ? lastAt(m.actorId, v => v.siteId === input.siteId) : null;
    const technician = m.roleKeys.some(k => /TECHNICIAN/i.test(k));
    return { m, unit, site, technician, open: open(m.actorId) };
  });
  scored.sort((a, b) => (Number(!!b.unit) - Number(!!a.unit)) || String(b.unit ?? '').localeCompare(String(a.unit ?? ''))
    || (Number(!!b.site) - Number(!!a.site)) || String(b.site ?? '').localeCompare(String(a.site ?? ''))
    || (Number(b.technician) - Number(a.technician)) || (a.open - b.open) || a.m.name.localeCompare(b.m.name));
  const best = scored[0];
  const load = best.open === 0 ? 'no open visits' : best.open === 1 ? '1 open visit' : best.open + ' open visits';
  const reason = best.unit ? 'Last fixed this equipment on ' + best.unit.slice(0, 10) + '; ' + load + '.'
    : best.site ? 'Last worked at this site on ' + best.site.slice(0, 10) + '; ' + load + '.'
    : best.technician ? 'Technician with ' + load + '.' : 'Has ' + load + '.';
  return { actorId: best.m.actorId, name: best.m.name, reason };
}

async function suggestTechnician(db: SupabaseClient, org: string, assetId: string, siteId: string | null) {
  const [members, visits] = await Promise.all([
    db.from('memberships').select('actor_id,actors!inner(display_name,email,status),membership_roles(roles!inner(key))')
      .eq('organization_id', org).eq('status', 'ACTIVE').eq('actors.status', 'ACTIVE'),
    db.from('field_service_orders').select('assigned_to,status,site_id,asset_id,updated_at')
      .eq('organization_id', org).order('updated_at', { ascending: false }).limit(300),
  ]);
  if (members.error) throw members.error;
  if (visits.error) throw visits.error;
  return rankTechnicians({
    assetId, siteId,
    members: (members.data ?? []).map((row: any) => ({
      actorId: row.actor_id,
      name: (typeof row.actors?.display_name === 'string' && row.actors.display_name.trim()) || row.actors?.email || 'Team member',
      roleKeys: (row.membership_roles ?? []).map((binding: any) => binding.roles?.key).filter(Boolean),
    })),
    visits: (visits.data ?? []).filter((v: any) => v.assigned_to).map((v: any) => ({ assignedTo: v.assigned_to, status: v.status, siteId: v.site_id, assetId: v.asset_id, updatedAt: v.updated_at })),
  });
}

type Tenant = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };

export async function loadEquipmentLifecycle(db: SupabaseClient, t: Tenant, assetId: string, now = Date.now()) {
  const on = (capability: string, permission: string) => t.operatingContext.capabilities.includes(capability) && t.permissions.includes(permission);
  const org = t.organizationId;
  const { data: asset, error } = await db.from('assets')
    .select('id,organization_id,site_id,customer_id,asset_type,manufacturer,model,serial_number,status,installed_at,metadata')
    .eq('organization_id', org).eq('id', assetId).maybeSingle();
  if (error) throw error;
  if (!asset) return null;

  const empty = Promise.resolve({ data: [] as any[], error: null });
  const canReports = on('MONITORING', 'situation.read');
  const canCases = on('CUSTOMER_SUPPORT', 'customer.read');
  const canWarranty = on('WARRANTY', 'customer.read') && t.permissions.includes('asset.read');
  const canVisits = on('FIELD_SERVICE', 'site.read');
  const canMaintenance = on('MAINTENANCE', 'site.read');
  const canCommissioning = on('COMMISSIONING', 'site.read');
  // Columns and tables from migration 291: read only where connected equipment is switched on.
  const makerSystems = canReports && equipmentConnectionsEnabled(org);
  const visitScope = fieldVisitAssigneeScope(t);
  let visitQuery: any = db.from('field_service_orders').select('id,status,due_at,assigned_to,updated_at')
    .eq('organization_id', org).eq('asset_id', assetId);
  if (visitScope) visitQuery = visitQuery.eq('assigned_to', visitScope);

  const [alerts, cases, coverages, claims, visits, plans, commissioned, devices] = await Promise.all([
    canReports ? db.from('monitoring_alerts')
      .select('id,title,severity,alert_code,observed_at,received_at,created_at,status,evidence_class,source_channel,source_connection_id,stale_reason,resolution_cost,resolution_currency,cost_borne_by' + (makerSystems ? ',details,source_last_observed_at,source_cleared_at,source_occurrences' : ''))
      .eq('organization_id', org).eq('asset_id', assetId).order('observed_at', { ascending: false }).limit(50) : empty,
    canCases ? db.from('customer_support_cases').select('id,title,status,created_at,details')
      .eq('organization_id', org).eq('asset_id', assetId).order('created_at', { ascending: false }).limit(20) : empty,
    canWarranty ? db.from('asset_warranty_coverages').select('policy_reference,starts_on,ends_on,status')
      .eq('organization_id', org).eq('asset_id', assetId) : empty,
    on('WARRANTY', 'customer.read') ? db.from('warranty_claims').select('id,status,created_at')
      .eq('organization_id', org).eq('asset_id', assetId).order('created_at', { ascending: false }).limit(20) : empty,
    canVisits ? visitQuery.order('updated_at', { ascending: false }).limit(20) : empty,
    canMaintenance ? db.from('maintenance_plans').select('id,status,due_at')
      .eq('organization_id', org).eq('asset_id', assetId).in('status', ['OPEN', 'ACTIVE']).order('due_at', { ascending: true }).limit(5) : empty,
    canCommissioning ? db.from('asset_commissioning_records').select('recorded_at')
      .eq('organization_id', org).eq('asset_id', assetId).order('recorded_at', { ascending: false }).limit(1) : empty,
    makerSystems ? db.from('equipment_connection_devices').select('connection_id,last_reported_at,online,device_kind,check:integration_connections!inner(last_sync_at,status)')
      .eq('organization_id', org).eq('asset_id', assetId).eq('check.status', 'ACTIVE').limit(10) : empty,
  ]);
  for (const result of [alerts, cases, coverages, claims, visits, plans, commissioned, devices]) if (result.error) throw result.error;

  const reports: EquipmentReport[] = [
    ...(alerts.data ?? []).map((a: any) => ({
      id: a.id, source: 'MONITORING' as const, evidence: a.evidence_class ?? 'STAFF_OBSERVATION', channel: a.source_channel ?? 'MANUAL',
      title: a.title, severity: a.severity, alertCode: a.alert_code, observedAt: a.observed_at, receivedAt: a.received_at ?? a.created_at,
      status: a.status, stale: a.stale_reason ?? null, open: OPEN_ALERT.includes(a.status),
      ...(a.source_last_observed_at ? { lastSeenAt: a.source_last_observed_at, stoppedAt: a.source_cleared_at ?? null, occurrences: a.source_occurrences ?? 1 } : {}),
      ...(Array.isArray(a.details?.alsoReportedBy) ? { alsoReportedBy: [...new Set<string>(a.details.alsoReportedBy.map((r: any) => r?.source).filter((name: unknown) => typeof name === 'string'))] } : {}),
    })),
    ...(cases.data ?? []).map((c: any) => ({
      id: c.id, source: 'CUSTOMER_SUPPORT' as const, evidence: 'CUSTOMER_REPORT' as const,
      channel: (c.details?.sourceMessage || c.details?.whatsapp ? 'WHATSAPP' : 'MANUAL') as EquipmentReport['channel'],
      title: c.title, severity: null, alertCode: null, observedAt: c.created_at, receivedAt: c.created_at,
      status: c.status, stale: null, open: OPEN_CASE.includes(c.status),
      linkedTo: typeof c.details?.monitoringAlertId === 'string' && (alerts.data ?? []).some((a: any) => a.id === c.details.monitoringAlertId) ? c.details.monitoringAlertId : null,
    })),
  ].sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt));

  const connected = (alerts.data ?? []).some((a: any) => a.source_connection_id) || (devices.data ?? []).length > 0;
  const latest = (values: Array<string | null | undefined>) => values.filter((v): v is string => Boolean(v)).sort((a, b) => Date.parse(a) - Date.parse(b)).pop() ?? null;
  const readings = readingsFreshness(reports, connected, now, latest((devices.data ?? []).map((d: any) => d.last_reported_at)));
  const fault = openFault(reports);
  const coverageRows: Coverage[] = (coverages.data ?? []).map((c: any) => ({ policyReference: c.policy_reference, startsOn: c.starts_on, endsOn: c.ends_on, status: c.status }));
  const warranty = warrantyAt(coverageRows, (fault?.observedAt ?? new Date(now).toISOString()).slice(0, 10));
  const visitRows: Visit[] = (visits.data ?? []).map((v: any) => ({ id: v.id, status: v.status, dueAt: v.due_at, assignedTo: v.assigned_to, updatedAt: v.updated_at }));
  const openVisit = visitRows.find(v => OPEN_VISIT.includes(v.status)) ?? null;
  const lastCompletedVisitAt = visitRows.filter(v => v.status === 'COMPLETED').map(v => v.updatedAt).sort().pop() ?? null;
  const openCase = (cases.data ?? []).find((c: any) => OPEN_CASE.includes(c.status));
  const openClaim = (claims.data ?? []).find((c: any) => OPEN_CLAIM.includes(c.status));
  const nextMaintenanceAt = (plans.data ?? []).map((p: any) => p.due_at).filter(Boolean)[0] ?? null;
  const resolved = (alerts.data ?? []).filter((a: any) => a.status === 'RESOLVED' && a.resolution_cost !== null)
    .map((a: any) => ({ id: a.id, title: a.title, cost: Number(a.resolution_cost), currency: a.resolution_currency, borneBy: a.cost_borne_by }));

  // Only the system that reported the fault can say it stopped; another one being up to date proves nothing about it.
  const reportedThrough = (alerts.data ?? []).find((a: any) => a.id === fault?.id)?.source_connection_id;
  const shownAfterVisit = fixEvidence(fault, lastCompletedVisitAt, latest((devices.data ?? []).filter((d: any) => d.connection_id === reportedThrough).map((d: any) => d.check?.last_sync_at)));
  const nextAction = nextEquipmentAction({
    fixEvidence: shownAfterVisit,
    manufacturer: asset.manufacturer, hasCustomer: Boolean(asset.customer_id), fault,
    openCaseId: openCase?.id ?? null, openVisit, lastCompletedVisitAt, openClaimId: openClaim?.id ?? null,
    warranty, readings, nextMaintenanceAt, canSeeCases: canCases,
  });

  // Only someone who chooses technicians gets a suggestion, and only when a visit is the next step.
  const suggestedTechnician = nextAction?.kind === 'ARRANGE_VISIT' && canVisits && t.permissions.includes('work.assign')
    ? await suggestTechnician(db, org, assetId, asset.site_id ?? null) : null;

  // Parts to take along: only what this business has used before on this model, or holds for it.
  const parts = fault && ['OPEN_CASE', 'ARRANGE_VISIT', 'WAIT_FOR_VISIT'].includes(nextAction?.kind ?? '')
    ? await possibleParts(db, { organizationId: org, assetId, manufacturer: asset.manufacturer, model: asset.model, canVisits: canVisits && !visitScope, canStock: on('STOCK', 'stock.read') }) : [];

  const stages = [
    { key: 'INSTALLED', done: Boolean(asset.installed_at), detail: asset.installed_at ? 'Installed ' + String(asset.installed_at).slice(0, 10) : 'No installation date recorded' },
    canCommissioning ? { key: 'COMMISSIONED', done: Boolean(commissioned.data?.length), detail: commissioned.data?.length ? 'Commissioned ' + String(commissioned.data[0].recorded_at).slice(0, 10) : 'Not commissioned yet' } : null,
    canReports ? { key: 'MONITORED', done: readings.state === 'LIVE', detail: readings.state === 'NOT_CONNECTED' ? 'No connected monitoring. Reports come from staff and the customer.' : readings.state === 'NO_READINGS_YET' ? 'Connected, no readings yet' : (readings.state === 'STALE' ? 'Last verified reading ' : 'Verified reading ') + readings.lastVerifiedAt } : null,
    canMaintenance ? { key: 'MAINTENANCE', done: Boolean(nextMaintenanceAt), detail: nextMaintenanceAt ? 'Next due ' + String(nextMaintenanceAt).slice(0, 10) : 'No maintenance plan' } : null,
    canWarranty ? { key: 'WARRANTY', done: warranty.state === 'COVERED', detail: warranty.state === 'COVERED' ? 'Covered until ' + warranty.coverage!.endsOn : warranty.state === 'EXPIRED' ? 'Ended ' + warranty.coverage!.endsOn : 'No warranty recorded' } : null,
    { key: 'REPLACEMENT', done: asset.status === 'RETIRED', detail: asset.status === 'RETIRED' ? 'Retired' + (asset.metadata?.replacedByAssetId ? ' and replaced' : '') : 'In service' },
  ].filter((stage): stage is { key: string; done: boolean; detail: string } => stage !== null);

  return {
    asset: { id: asset.id, manufacturer: asset.manufacturer, model: asset.model, serialNumber: asset.serial_number, assetType: asset.asset_type, status: asset.status, installedAt: asset.installed_at, siteId: asset.site_id, customerId: asset.customer_id },
    stages, readings, reports: reports.slice(0, 20), openFault: fault,
    warranty: canWarranty ? { state: warranty.state, policyReference: warranty.coverage?.policyReference ?? null, endsOn: warranty.coverage?.endsOn ?? null } : null,
    openCaseId: openCase?.id ?? null, openVisit, resolved, nextAction, suggestedTechnician, possibleParts: parts, fixEvidence: shownAfterVisit,
  };
}
