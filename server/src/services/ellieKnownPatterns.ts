import type { SupabaseClient } from '@supabase/supabase-js';
import { readIn } from './repairHandoffs.js';
import { fieldVisitAssigneeScope } from './fieldVisitAccess.js';

/**
 * What keeps happening with these customers, worked out every hour from the business's own records: who usually pays late,
 * which unit keeps failing, where visits keep going wrong. A pattern grows with each repeat, is dropped when it stops, and
 * is never used once a person has said it is wrong. It shapes what Ellie suggests. It gives her no authority to act.
 */
type Caller = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
type Pattern = { scope_key: string; statement: string; occurrence_count: number; human_verdict: string | null; valid_until: string | null; evidence_refs: Array<{ type: string; id: string }> | null };
type Unit = { id: string; manufacturer: string | null; model: string | null; asset_type: string | null; serial_number: string | null };

export async function whatIsKnown(db: SupabaseClient, tenant: Caller, customers: ReadonlyArray<{ id: string }>, now = new Date(), limit = 3): Promise<string[]> {
  const org = tenant.organizationId, may = (permission: string) => tenant.permissions.includes(permission), on = (area: string) => tenant.operatingContext.capabilities.includes(area);
  if (!customers.length || !may('recommendation.read') || !may('customer.read') || fieldVisitAssigneeScope(tenant)) return [];
  const ids = customers.map(row => row.id);
  const owned = <T extends { id: string }>(table: string, fields: string) => readIn<T>(ids, part => db.from(table).select(fields).eq('organization_id', org).in('customer_id', part).limit(1000) as any);
  try {
    // The count covers alerts, cases and claims together, so it is said only to someone who may see all three.
    const faults = may('asset.read') && may('situation.read') && ['MONITORING', 'CUSTOMER_SUPPORT', 'WARRANTY'].some(on), visits = may('site.read') && on('FIELD_SERVICE');
    const [units, sites] = await Promise.all([faults ? owned<Unit>('assets', 'id,manufacturer,model,asset_type,serial_number') : [], visits ? owned<{ id: string }>('sites', 'id') : []]);
    const keys = [...(may('payments.manage') && on('COLLECTIONS') ? ids.map(id => 'pays-late:' + id) : []), ...units.flatMap(row => ['asset-faults:' + row.id, 'repair-returned:' + row.id]), ...sites.map(row => 'failed-visits:' + row.id)];
    const found = (await readIn<Pattern>(keys, part => db.from('intelligence_memories').select('scope_key,statement,occurrence_count,human_verdict,valid_until,evidence_refs').eq('organization_id', org)
      .eq('source', 'OPERATIONAL_LEARNING').eq('status', 'ACTIVE').in('scope_key', part).limit(1000)))
      .filter(row => row.human_verdict !== 'REJECTED' && (!row.valid_until || Date.parse(row.valid_until) > now.getTime()));
    // An alert, the case opened from it and the claim made from that case are one fault, not three.
    const refs = found.filter(row => row.scope_key.startsWith('asset-faults:')).flatMap(row => row.evidence_refs ?? []), of = (type: string) => refs.filter(row => row.type === type).map(row => row.id);
    type Source = { id: string; alert: string | null; kase: string | null };
    const source = (table: string, list: string[]) => readIn<Source>(list, part => db.from(table).select('id,alert:details->>monitoringAlertId,kase:details->>caseId').eq('organization_id', org).in('id', part).limit(1000) as any);
    const came = new Map((await Promise.all([source('customer_support_cases', of('support_case')), source('warranty_claims', of('warranty_claim'))])).flat().map((row): [string, Source] => [row.id, row]));
    return found.flatMap(row => {
      const [kind, id] = row.scope_key.split(':');
      // Said once: a unit that keeps failing already carries its own advice.
      if (kind === 'repair-returned') return [{ row, count: row.occurrence_count + 1, text: row.statement.trim() + ' Find the cause before closing the next one.' }];
      if (kind !== 'asset-faults') return [{ row, count: row.occurrence_count, text: row.statement.trim() + (kind === 'failed-visits' ? ' Confirm access, parts and the technician before the next one.' : '') }];
      const evidence = (row.evidence_refs ?? []).filter(item => item.type !== 'asset'), held = new Set(evidence.map(item => item.id)), unit = units.find(item => item.id === id)!;
      const count = evidence.filter(item => { const from = came.get(item.id); return !(from?.alert && held.has(from.alert)) && !(from?.kase && held.has(from.kase)); }).length;
      const name = [unit.manufacturer, unit.model ?? unit.asset_type].filter(Boolean).join(' ') + (unit.serial_number ? ' (' + unit.serial_number + ')' : '');
      return count < 2 ? [] : [{ row, count, text: name + ' has had ' + count + ' separate faults in the last 90 days.' + (count > 2 ? ' Find the cause before repairing it again.' : '') }];
    }).sort((a, b) => Number(b.row.human_verdict === 'CONFIRMED') - Number(a.row.human_verdict === 'CONFIRMED') || b.count - a.count).slice(0, limit).map(item => item.text);
  } catch { return []; }
}

const standing = (db: SupabaseClient, org: string, fields: string, now: Date) => db.from('intelligence_memories').select(fields).eq('organization_id', org).eq('source', 'OPERATIONAL_LEARNING').eq('status', 'ACTIVE')
  .gt('valid_until', now.toISOString()).or('human_verdict.is.null,human_verdict.neq.REJECTED');

/** What the last repair taught her about this job and this unit, so the next visit is not the same visit again. */
export async function learnedBeforeVisit(db: SupabaseClient, tenant: Caller, job: { id: string; asset_id: string | null }, now = new Date()): Promise<string> {
  const may = (permission: string) => tenant.permissions.includes(permission);
  if (!may('recommendation.read') || !may('customer.read') || !may('site.read')) return '';
  try {
    const earlier = standing(db, tenant.organizationId, 'statement', now).like('scope_key', 'action-result:%').contains('evidence_refs', JSON.stringify([{ type: 'job', id: job.id, result: 'NOT_FINISHED' }])).order('first_observed_at', { ascending: false }).limit(1);
    // A new problem can be an equipment alert, so it is said only to someone who may see those.
    const unit = job.asset_id && may('asset.read') && may('situation.read') ? standing(db, tenant.organizationId, 'statement', now).eq('scope_key', 'repair-returned:' + job.asset_id).limit(1) : null;
    const [failed, returned] = await Promise.all([earlier, unit]);
    const first = (found: { data: unknown } | null) => (found?.data as Array<{ statement: string }> | null)?.[0]?.statement.trim();
    const stopped = first(failed), back = first(returned);
    return [stopped ? stopped + ' Make sure that is sorted out first.' : '', back ? back + ' Ask the technician to find the cause this time.' : ''].filter(Boolean).join(' ');
  } catch { return ''; }
}

/** How long this supplier really takes, from the orders that have already arrived. */
export async function learnedDelivery(db: SupabaseClient, tenant: Caller, supplierId: string, now = new Date()): Promise<string> {
  if (!tenant.permissions.includes('recommendation.read') || !tenant.permissions.includes('purchasing.read')) return '';
  try {
    const { data } = await standing(db, tenant.organizationId, 'statement', now).eq('scope_key', 'supplier-delivery:' + supplierId).limit(1);
    return (data as unknown as Array<{ statement: string }> | null)?.[0]?.statement.trim() ?? '';
  } catch { return ''; }
}
