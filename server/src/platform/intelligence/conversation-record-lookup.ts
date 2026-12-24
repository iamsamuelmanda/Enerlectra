import type { EllieInference } from 'enerlectra-core/ai/ellie.js';
import type { WorkspaceSearchHit, WorkspaceSearchKind } from '../../services/workspaceRecordSearch.js';

type LookupIntent = { kind?: WorkspaceSearchKind; query: string; currentAlert?: true };
const maxResults = 6;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Recognise explicit read requests only. Keep general analysis and action
// requests on their existing paths; the user's prose is never a DB predicate.
export function conversationRecordLookup(message: string): LookupIntent | null {
  const clean = message.trim().replace(/\?$/, '').trim()
    .replace(/^(?:ellie,?\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, '')
    .replace(/,?\s+please$/i, '');
  if (/^(?:(?:show(?: me)?|list|find|what(?:'s| is))\s+(?:the\s+)?)?(?:recent|latest)\s+(?:(?:workspace|operational)\s+)?activity$/i.test(clean) ||
      /^what (?:happened recently|changed recently)$/i.test(clean)) return { kind: 'activity', query: '' };
  // Status plus next step is a read of one named Monitoring record, not a
  // general inference over the Work queue. Require an explicit alert noun or
  // a title ending in “alert” so status questions about other domains are unchanged.
  const alertState = [
    /^(?:(?:what(?:'s| is)|show(?: me)?)\s+(?:the\s+)?)?(?:current\s+)?status\s+and\s+(?:the\s+)?next\s+step\s+(?:for|of|on)\s+(.+)$/i,
    /^for\s+(.+?),?\s+(?:what(?:'s| is)|show(?: me)?)\s+(?:its\s+|the\s+)?(?:current\s+)?status\s+and\s+(?:the\s+)?next\s+step$/i,
    /^is\s+(.+?)\s+(?:still\s+)?open\s*[,?]?\s*and\s+(?:what(?:'s| is)\s+(?:its\s+|the\s+)?next\s+step|what should (?:I|we|the team) do next)$/i,
  ].map(pattern => pattern.exec(clean)).find(match => match !== null);
  if (alertState) {
    const label = alertState[1].trim().replace(/^the\s+/i, '');
    const prefix = /^(?:monitoring\s+)?alert(?:\s+(?:named|titled|title))?(?:\s*:\s*|\s+)/i;
    const isAlert = prefix.test(label) || /\balert["”’']?$/i.test(label);
    const query = label.replace(prefix, '').replace(/^(?:"([^"]+)"|“([^”]+)”|‘([^’]+)’|'([^']+)')$/, '$1$2$3$4').trim();
    if (isAlert && query.length >= 2 && query.length <= 120) return { kind: 'alert', query, currentAlert: true };
  }
  const read = /^(?:find(?: me)?|show(?: me)?|look up|search for|open|where is|what(?:'s| is) the status of)\s+(?:the\s+)?(.+)$/i.exec(clean);
  const words = read?.[1] ?? clean;
  if (!read && !/^(?:(?:customer|client|site|location|asset|equipment|inverter|serial|payment|transaction|settlement|(?:monitoring\s+)?alert)\s*:|serial(?:\s+number)?\s+|(?:payment|transaction|settlement)\s+(?:reference|ref)\s+)/i.test(words)) return null;
  const forms: [WorkspaceSearchKind, RegExp][] = [
    ['customer', /^(?:customer|client)(?:\s+(?:named|name|reference|ref|email|phone))?(?:\s*:\s*|\s+)(.+)$/i],
    ['site', /^(?:site|location)(?:\s+(?:named|name|address))?(?:\s*:\s*|\s+)(.+)$/i],
    ['asset', /^(?:asset|equipment|inverter|serial)(?:\s+serial)?(?:\s+(?:number|named|reference))?(?:\s*:\s*|\s+)(.+)$/i],
    ['alert', /^(?:monitoring\s+)?alert(?:\s+(?:named|title))?(?:\s*:\s*|\s+)(.+)$/i],
    ['payment', /^(?:payment|transaction|settlement)(?:\s+(?:transaction|settlement))?(?:\s+(?:reference|ref|number))?(?:\s*:\s*|\s+)(.+)$/i],
  ];
  for (const [kind, pattern] of forms) {
    const match = pattern.exec(words);
    if (!match) continue;
    const raw = match[1].trim();
    const quoted = /^(?:"([^"]+)"|“([^”]+)”|‘([^’]+)’)$/;
    const query = raw.replace(quoted, '$1$2$3').trim();
    // A domain noun is not enough to turn an aggregate or history request
    // into an identifier. Explicit quoted names still work (e.g. "Total Solar").
    const subject = /^(?:totals?|counts?|breakdowns?|summar(?:y|ies)|trends?|reports?|analytics|metrics|activity|history|performance|statistics|averages?|volume|changes?|exceptions?|overdue(?:\s+payments?)?)\b/i;
    const scope = /(?:['’]s\s+(?:(?:payment|transaction|service|support)\s+(?:activity|history)|activity|history|payments|performance|totals?)\b|\s+(?:for|during|in|over)\s+(?:this|last|the past|today|yesterday)\b|\s+(?:by day|by week|by month|by quarter|by year)\b)/i;
    if (!quoted.test(raw) && (subject.test(query) || scope.test(query))) return null;
    return query.length >= 2 && query.length <= 120 ? { kind, query } : null;
  }
  // A bare identifier is safe after an explicit request; do not send entire
  // conversational prose to all record queries.
  if (read && words.length <= 120 && /^(?:[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\+?[0-9][0-9 ()-]{5,}|[a-z0-9]+(?:[-_][a-z0-9]+)+)$/i.test(words)) {
    return { query: words };
  }
  return null;
}

export function recordLookupReference(record: Pick<WorkspaceSearchHit, 'kind' | 'id'>): string {
  return 'visibility:' + record.kind + ':' + record.id.toLowerCase();
}

export function parseRecordLookupReference(value: string): { kind: WorkspaceSearchKind; id: string } | null {
  const parts = /^visibility:(customer|site|asset|payment|alert|activity):(.+)$/.exec(value);
  if (!parts || !idPattern.test(parts[2])) return null;
  return { kind: parts[1] as WorkspaceSearchKind, id: parts[2].toLowerCase() };
}

export function scopeRecordLookup(intent: LookupIntent, result: { results: WorkspaceSearchHit[]; partial: boolean }) {
  if (!intent.currentAlert) return result;
  const title = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  return { ...result, results: result.results.filter(row => row.kind === 'alert' && title(row.title) === title(intent.query)) };
}

export function recordLookupReply(intent: LookupIntent, result: { results: WorkspaceSearchHit[]; partial: boolean }): EllieInference {
  const evidenceUsed = [...new Set(result.results.map(recordLookupReference))].slice(0, maxResults);
  const summary = evidenceUsed.length ? intent.currentAlert
    ? evidenceUsed.length === 1 ? 'Here’s the exact alert. Its current status and next step are below.'
      : 'More than one alert has that name. Open the one you meant.'
    : 'Open the matching records below.' :
    result.partial ? 'I couldn’t finish that lookup.' : 'I didn’t find a match in the records I can read.';
  const rationale = [
    result.partial ? 'Some records could not be checked. Try again in a moment.' :
      !evidenceUsed.length ? 'Try the exact name, serial number, transaction reference or alert title in Search.' : '',
    (intent.kind === 'payment' || (!intent.kind && result.results.some(row => row.kind === 'payment'))) ?
      'These are Enerlectra reconciliation records, not independent confirmation that funds settled.' : '',
    intent.currentAlert && evidenceUsed.length > 1 ? 'Check the alert before acting; these are separate records.' : '',
    result.results.some(row => row.kind === 'alert') ? 'An alert’s status does not verify service restoration.' : '',
    intent.kind === 'activity' && evidenceUsed.length ? 'This is recent activity from business records you can access, not a complete audit log.' : '',
  ].filter(Boolean).join(' ');
  return { summary, rationale, recommendationType: 'NO_ACTION', confidence: 1, evidenceUsed, targetResourceIds: [] };
}
