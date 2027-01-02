import { searchWorkspaceRecords, type WorkspaceSearchHit } from '../../services/workspaceRecordSearch.js';
import { parseRecordLookupReference, recordLookupReference } from './conversation-record-lookup.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NATIVE_RECORD_DOMAINS } from '../../services/nativeRecordDomains.js';
import { isTeamRecordKind, TEAM_RECORDS, teamRecordHref, type TeamRecordKind } from '../../services/commerceResponsibilities.js';
import { linkedRepairs } from '../../services/repairHandoffs.js';
import { parseAttentionReference } from '../../services/ellieAttention.js';
import { monitoringAlertNextStep } from '../../services/monitoringAlertGuidance.js';

type SavedTurn = { role: string; metadata?: unknown };
type LegacySourceKind = 'SITUATION' | 'WORK';
type SourceKind = LegacySourceKind | 'MONITORING';
const monitoringPrefix = 'native:MONITORING:';
type SourceRecord = {
  id: string; title: string; status: string; updatedAt: string | null; kind: SourceKind; nextStep?: string | null;
};
type SourceRow = { id: string; title: string; status: string; updated_at: string | null };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const referenceLimit = 6;
const lookupLimit = 80;
const visibilityLookupLimit = 24;

export function workspaceRecordSource(record: WorkspaceSearchHit) {
  return { id: record.id, kind: record.kind, title: record.title, status: record.status ?? '',
    detail: record.detail, updatedAt: null, occurredAt: record.occurredAt, href: record.href,
    ...(record.kind === 'alert' ? { nextStep: record.nextStep ?? null } : {}) };
}

function referenceIds(turn: SavedTurn, includeRecordLinks: boolean): string[] {
  if (turn.role !== 'ASSISTANT' || !turn.metadata || typeof turn.metadata !== 'object') return [];
  const metadata = turn.metadata as Record<string, unknown>;
  const used = Array.isArray(metadata.evidenceUsed) ? metadata.evidenceUsed : [];
  const ids = [metadata.targetSituationId, ...used.slice(0, 30)]
    .filter((id): id is string => typeof id === 'string' && (uuid.test(id) || (metadata.attentionList === true && parseAttentionReference(id) !== null) || (includeRecordLinks && metadata.recordLookup === true && parseRecordLookupReference(id) !== null) || (id.startsWith(monitoringPrefix) && uuid.test(id.slice(monitoringPrefix.length)))));
  const refs = [...new Set(ids.map(id => id.startsWith(monitoringPrefix) || parseRecordLookupReference(id) ? id.toLowerCase().replace(/^native:monitoring:/, monitoringPrefix) : id))];
  return [...refs.filter(id => id.startsWith(monitoringPrefix)), ...refs.filter(id => !id.startsWith(monitoringPrefix))].slice(0, referenceLimit);
}

// Some answers mention the alert's canonical UUID but omit its typed citation.
// Restore only exact UUIDs from the already-scoped authoritative evidence.
export function citeMentionedMonitoringAlerts(
  evidenceUsed: readonly string[], answerText: string,
  evidence: readonly { id: string; metadata?: Record<string, unknown> }[],
): string[] {
  const candidates = new Set(answerText.toLowerCase().match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g) ?? []);
  const mentioned = evidence.flatMap(item => {
    const id = item.metadata?.recordId;
    return typeof id === 'string' && uuid.test(id) && item.metadata?.sourceKey === 'MONITORING' &&
      item.id === monitoringPrefix + id && candidates.has(id.toLowerCase()) ? [item.id] : [];
  });
  return [...new Set([...mentioned, ...evidenceUsed])];
}

/**
 * Stored inference references are candidates, not authority. Retrieve only
 * currently readable records through their canonical tables, never model URLs.
 * Conversation history survives missing records and an unavailable lookup.
 */
export async function attachConversationSources<T extends SavedTurn>(
  db: SupabaseClient, tenant: { organizationId: string; permissions: readonly string[]; actorId?: string; operatingContext?: { capabilities: readonly string[] } }, turns: T[], lookupRecords: typeof searchWorkspaceRecords = searchWorkspaceRecords, includeRecordLinks = false,
) {
  const candidates = turns.map(turn => referenceIds(turn, includeRecordLinks));
  const selected = [...new Set(candidates.slice().reverse().flat())];
  const ids = selected.filter(id => uuid.test(id)).slice(0, lookupLimit);
  const monitoringIds = selected.filter(id => id.startsWith(monitoringPrefix)).slice(0, lookupLimit).map(id => id.slice(monitoringPrefix.length));
  const canReadWork = tenant.permissions.includes('work.read');
  const visibilityRefs = selected.filter(id => parseRecordLookupReference(id) !== null).slice(0, visibilityLookupLimit);

  async function lookupVisibility() {
    if (!visibilityRefs.length || !tenant.operatingContext) return [];
    const context = { ...tenant, operatingContext: tenant.operatingContext };
    return (await Promise.all(visibilityRefs.map(async ref => {
      const identity = parseRecordLookupReference(ref);
      if (!identity) return [];
      try {
        const { results } = await lookupRecords(db, context, { kind: identity.kind, query: '', recordId: identity.id });
        return results.filter(row => recordLookupReference(row) === ref).slice(0, 1);
      } catch {
        return [];
      }
    }))).flat().map(workspaceRecordSource);
  }

  // Items from an attention answer. Each area's own table and permission decide what can still be opened.
  async function lookupAttention() {
    const wanted = new Map<string, string[]>();
    for (const ref of selected.slice(0, lookupLimit)) {
      const item = parseAttentionReference(ref);
      if (item) wanted.set(item.capability, [...(wanted.get(item.capability) ?? []), item.id]);
    }
    return (await Promise.all([...wanted].map(async ([kind, recordIds]) => {
      const team = isTeamRecordKind(kind) ? TEAM_RECORDS[kind] : null;
      const domain = team ?? NATIVE_RECORD_DOMAINS[kind as keyof typeof NATIVE_RECORD_DOMAINS];
      const area = team?.capability ?? kind;
      // Messages is always there; every other area must still be turned on.
      if (!domain || !tenant.permissions.includes(domain.read) || (area !== 'MESSAGES' && !tenant.operatingContext?.capabilities.includes(area))) return [];
      // A payment title can hold private details, so it is never read here.
      const titled = team ? team.column : kind === 'PAYMENT_RECONCILIATION' ? null : 'title';
      const status = kind === 'MESSAGES' ? 'verification_status' : 'status';
      try {
        const { data, error } = await db.from(domain.table).select('id,' + status + (titled ? ',' + titled : ''))
          .eq('organization_id', tenant.organizationId).in('id', recordIds);
        if (error) return [];
        return ((data ?? []) as unknown as Array<Record<string, string | null>>).map(row => ({
          ref: 'attention:' + kind + ':' + row.id, kind: 'record' as const, id: String(row.id), updatedAt: null,
          // "Active" or "unmatched" says nothing useful about a product or a new contact.
          status: ['STOCK_PRODUCT', 'STOCK_VISIT', 'MESSAGES'].includes(kind) ? '' : row[status] ?? '',
          title: team ? team.title(String(titled ? row[titled] : '')) : (titled && row[titled]) || 'Payment check',
          href: team ? teamRecordHref(kind as TeamRecordKind, String(row.id)) : '/workspace/capabilities/' + kind + '?recordId=' + row.id,
        }));
      } catch { return []; }
    }))).flat();
  }

  async function lookup(kind: LegacySourceKind): Promise<SourceRecord[]> {
    const isSituation = kind === 'SITUATION';
    // A situation card opens the operational queue detail, which also requires work.read.
    if (!ids.length || !canReadWork || (isSituation && !tenant.permissions.includes('situation.read'))) return [];
    try {
      let query = db.from(isSituation ? 'situations' : 'work_items')
        .select('id,title,status,updated_at').eq('organization_id', tenant.organizationId).in('id', ids);
      if (isSituation) query = query.in('status', ['OPEN', 'INVESTIGATING']);
      const { data, error } = await query;
      if (error) return [];
      return ((data ?? []) as SourceRow[]).map(row => ({
        kind, id: row.id, title: row.title, status: row.status, updatedAt: row.updated_at,
      }));
    } catch {
      return [];
    }
  }

  async function lookupMonitoring(): Promise<SourceRecord[]> {
    if (!monitoringIds.length || !tenant.operatingContext?.capabilities.includes('MONITORING') ||
        !tenant.permissions.includes(NATIVE_RECORD_DOMAINS.MONITORING.read)) return [];
    try {
      const { data, error } = await db.from(NATIVE_RECORD_DOMAINS.MONITORING.table)
        .select('id,organization_id,title,status,updated_at,owner_id,caseId:details->>caseId,warrantyClaimId:details->>warrantyClaimId')
        .eq('organization_id', tenant.organizationId).in('id', monitoringIds);
      if (error) return [];
      const rows = (data ?? []) as (SourceRow & { organization_id: string; owner_id: string | null; caseId?: string | null; warrantyClaimId?: string | null })[];
      const { finished: repaired, visitFailed } = await linkedRepairs(db, tenant.organizationId, rows);
      return rows
        .filter(row => row.organization_id === tenant.organizationId && monitoringIds.includes(row.id))
        .map(row => ({ kind: 'MONITORING', id: row.id, title: row.title, status: row.status,
          updatedAt: row.updated_at, nextStep: monitoringAlertNextStep(row.status, row.owner_id, tenant.permissions, tenant.actorId, repaired.has(row.id), Boolean(row.caseId), visitFailed.has(row.id)) }));
    } catch {
      return [];
    }
  }

  const [situations, work, monitoring, visibility, attention] = await Promise.all([lookup('SITUATION'), lookup('WORK'), lookupMonitoring(), lookupVisibility(), lookupAttention()]);
  const records = new Map<string, SourceRecord | ReturnType<typeof workspaceRecordSource> | Omit<typeof attention[number], 'ref'>>(
    [...work, ...situations, ...monitoring].map(record => [
      record.kind === 'MONITORING' ? monitoringPrefix + record.id : record.id, record,
    ]),
  );
  visibility.forEach(record => records.set(recordLookupReference(record), record));
  attention.forEach(({ ref, ...record }) => records.set(ref, record));
  return turns.map((turn, index) => {
    const sources = candidates[index].flatMap(id => records.get(id) ?? []);
    return { ...turn, sources, sourcesUnavailable: sources.length < candidates[index].length };
  });
}
