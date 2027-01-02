import type { SupabaseClient } from '@supabase/supabase-js';
import type { EllieInference } from 'enerlectra-core/ai/ellie.js';
import { whoseItems } from './commerceResponsibilities.js';
import { listNativeResponsibilities } from './nativeResponsibilities.js';
import { loadMonitoringAttention } from './monitoringAttention.js';
import { connectedTools, downLine, fixLine, isDown } from './ellieTools.js';
import { loadHomeBriefCounts, type HomeBriefCounts } from './homeBriefCounts.js';

type Caller = Parameters<typeof listNativeResponsibilities>[1];
type Item = { ref: string; capability: string; label: string; id: string; title: string; nextStep: string; dueAt: string | null; rank: number };
const LISTED = 6;
const ATTENTION_REFERENCE = /^attention:([A-Z_]+):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

export function parseAttentionReference(value: string): { capability: string; id: string } | null {
  const match = ATTENTION_REFERENCE.exec(value);
  return match ? { capability: match[1].toUpperCase(), id: match[2].toLowerCase() } : null;
}

/** Only a plain question about the person's own day. Anything narrower still goes to Ellie's usual answer. */
export function isAttentionQuestion(message: string): boolean {
  const clean = message.trim().toLowerCase().replace(/[’']/g, '').replace(/[?!.\s]+$/, '')
    .replace(/^(?:(?:hi|hello|hey)\s+)?(?:ellie[,:]?\s+)?(?:please\s+)?(?:(?:can|could) you\s+)?(?:(?:tell|show) me\s+)?/, '');
  const when = '(?: (?:today|now|right now|this morning|this afternoon|first|next|first today))?';
  return [
    '(?:what|anything|is there anything|does anything)(?: that)? needs? (?:my |our )?attention' + when,
    'what (?:should|do) i (?:do|need to do|work on|focus on|start with)' + when,
    'what(?:s| is) (?:waiting (?:on|for) me|on my (?:plate|list))' + when,
    'how should i prioriti[sz]e (?:the rest of )?(?:today|my day)',
  ].some(pattern => new RegExp('^' + pattern + '$').test(clean));
}

const due = (value: string | null, now: number) => {
  const time = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return '';
  const day = new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return time < now ? 'overdue since ' + day : 'due ' + day;
};
const plural = (count: number, one: string, many: string) => count + ' ' + (count === 1 ? one : many);
const list = (parts: string[]) => parts.length < 2 ? parts.join('') : parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1);

function businessLine(counts: HomeBriefCounts): string {
  const parts = [
    counts.overduePaymentsCount ? plural(counts.overduePaymentsCount, 'payment is overdue', 'payments are overdue') : '',
    counts.unmatchedPaymentsCount ? plural(counts.unmatchedPaymentsCount, 'payment needs checking', 'payments need checking') : '',
    counts.outOfCreditCount ? plural(counts.outOfCreditCount, 'PAYGo account is out of credit', 'PAYGo accounts are out of credit') : '',
    counts.openSituationsCount ? plural(counts.openSituationsCount, 'alert is open', 'alerts are open') : '',
    counts.openWorkCount ? plural(counts.openWorkCount, 'job is open', 'jobs are open') : '',
  ].filter(Boolean);
  return parts.length ? 'Across the business, ' + list(parts) + '.' : '';
}

/**
 * "What needs my attention?" is answered from the same records as Needs you on Home, so Ellie and Home
 * never disagree. It is read straight from the records: no model writes, ranks or guesses any of it.
 */
export async function attentionReply(db: SupabaseClient, tenant: Caller, now = new Date()): Promise<EllieInference> {
  const time = now.getTime();
  const readsAlerts = tenant.operatingContext.capabilities.includes('MONITORING') && tenant.permissions.includes('situation.read');
  const [work, alerts, approvals, counts, tools] = await Promise.allSettled([
    listNativeResponsibilities(db, tenant, now),
    readsAlerts ? loadMonitoringAttention(db, tenant) : Promise.resolve(null),
    tenant.permissions.includes('action.authorize') ? pendingApprovals(db, tenant, now) : Promise.resolve(0),
    loadHomeBriefCounts(db, tenant, {}, now),
    connectedTools(db, tenant, now),
  ]);
  const items: Item[] = [];
  let more = false;
  if (alerts.status === 'fulfilled' && alerts.value) {
    const { items: mine, routing } = alerts.value;
    for (const alert of [...mine, ...(routing?.items ?? [])]) items.push({ ref: 'MONITORING', capability: 'MONITORING', label: 'Equipment alert', id: alert.id,
      title: alert.title, nextStep: alert.nextStep ?? '', dueAt: null, rank: ['HIGH', 'CRITICAL'].includes(alert.severity) ? 0 : 2 });
    more ||= alerts.value.more || Boolean(routing?.more);
  }
  if (work.status === 'fulfilled') {
    for (const item of work.value.items) items.push({ ref: item.ref ?? item.capability, capability: item.capability, label: item.capabilityLabel, id: item.id,
      title: item.title, nextStep: item.nextStep, dueAt: item.dueAt, rank: 1 });
    more ||= work.value.more.length > 0;
  }
  // Array sort is stable, so each source keeps its own order: overdue first, then what is due soonest.
  const ordered = [...new Map(items.map(item => [item.ref + ':' + item.id, item])).values()].sort((a, b) => a.rank - b.rank);
  const shown = await whoseItems(db, tenant, ordered.slice(0, LISTED));
  more ||= ordered.length > LISTED;
  const waiting = approvals.status === 'fulfilled' ? approvals.value : 0;
  const unchecked = [work.status === 'rejected' ? 'the work given to you' : '', alerts.status === 'rejected' ? 'equipment alerts' : '',
    approvals.status === 'rejected' ? 'approvals' : ''].filter(Boolean);
  const down = tools.status === 'fulfilled' ? tools.value.filter(isDown) : [];
  const overdue = shown.filter(item => item.dueAt && Date.parse(item.dueAt) < time).length;
  const summary = shown.length
    ? (more ? 'Here are the first ' + plural(shown.length, 'thing', 'things') + ' that need you' : plural(shown.length, 'thing needs you', 'things need you'))
      + (!overdue ? '' : overdue < shown.length ? ', ' + overdue + ' of them overdue' : shown.length === 1 ? ', and it’s overdue' : ', all overdue') + '.'
    : waiting ? plural(waiting, 'request is', 'requests are') + ' waiting for a decision.'
    : down.length ? plural(down.length, 'connected tool needs', 'connected tools need') + ' attention.'
    : unchecked.length ? 'I couldn’t check everything just now.' : 'Nothing is waiting on you right now.';
  const lines = shown.map((item, index) => (index + 1) + '. ' + item.title + ' (' + [item.label, due(item.dueAt, time)].filter(Boolean).join(', ') + ')'
    + (item.nextStep ? '\n   Next: ' + item.nextStep : ''));
  const rationale = [
    lines.join('\n'),
    [waiting && shown.length ? plural(waiting, 'request is', 'requests are') + ' also waiting for a decision.' : '',
      waiting ? 'Open Settings, then Approvals.' : ''].filter(Boolean).join(' '),
    // While a tool is down, this list may be short of something.
    down.length ? 'Tools\n' + down.map(tool => '- ' + downLine(tool, now) + ' ' + fixLine(tenant, tool)).join('\n') : '',
    more ? 'There is more waiting. Home shows the full list.' : '',
    counts.status === 'fulfilled' ? businessLine(counts.value) : '',
    unchecked.length ? 'I couldn’t check ' + list(unchecked) + '. Ask me again in a moment.' : '',
  ].filter(Boolean).join('\n\n');
  return { summary, rationale, recommendationType: 'NO_ACTION', confidence: 1, targetResourceIds: [],
    // A separate job is an ordinary work item, which Ellie already links to by its own id.
    evidenceUsed: shown.map(item => item.capability === 'WORK' ? item.id : 'attention:' + item.ref + ':' + item.id) };
}

async function pendingApprovals(db: SupabaseClient, tenant: Caller, now: Date): Promise<number> {
  const { data, error } = await db.from('agent_approval_requests').select('id,expires_at,requested_by_actor_id')
    .eq('organization_id', tenant.organizationId).eq('status', 'PENDING').limit(100);
  if (error) throw error;
  // Nobody approves their own request, so those are not waiting on this person.
  return (data ?? []).filter((row: any) => row.requested_by_actor_id !== tenant.actorId &&
    (!row.expires_at || Date.parse(row.expires_at) > now.getTime())).length;
}
