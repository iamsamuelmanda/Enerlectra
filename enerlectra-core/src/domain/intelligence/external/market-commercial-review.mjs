// Pure private projection. Caller must supply server-verified session, consent ledger,
// and issuer evidence; never pass public request bodies as that trusted context.
const MINUTE = 60_000;
const FRESHNESS = 7 * 24 * 60 * MINUTE;
const key = v => typeof v === 'string' && /^[a-z0-9][a-z0-9:_-]{1,99}$/u.test(v);
const opaqueRef = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(v);
const purposes = new Set(['pilot', 'partnership']);
function time(v) {
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) && new Date(ms).toISOString() === v ? ms : NaN;
}

function officialUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    // Support reviewed publisher URLs; do not fetch any URL from this projection.
    return u.href;
  } catch {
    return null;
  }
}

function capitalReview(item, now) {
  if (!item || !key(item.recordKey) || !key(item.revision)) return null;
  const evidenceUrl = officialUrl(item.issuerEvidence?.url);
  const deadline = time(item.deadline);
  const checked = time(item.issuerEvidence?.checkedAt);
  let disposition;
  // Conflicting/unconfirmed dates cannot establish either an open or a closed call.
  if (!evidenceUrl || item.issuerEvidence?.relation !== 'issuer' || item.timing !== 'confirmed' ||
      !Number.isFinite(deadline) || !Number.isFinite(checked) || checked > now)
    disposition = 'verify_source';
  else if (item.issuerStatus === 'closed' || deadline <= now)
    disposition = 'archive_closed';
  else if (item.issuerStatus !== 'open' || now - checked > FRESHNESS)
    disposition = 'verify_source';
  else if (item.fit !== 'documented')
    disposition = 'verify_eligibility';
  else
    disposition = 'review_internally';
  return {recordKey: item.recordKey, revision: item.revision, evidenceUrl, disposition,
    // Purposeful non-action: no application, no outreach, no approval token.
    nextAction: disposition === 'review_internally' ? 'review_with_capital_owner' : null};
}

function audienceReviews(events, workspaceId, now) {
  const latest = new Map();
  for (const e of events) {
    if (!e || !['explicit_opt_in', 'withdrawal'].includes(e.type) ||
        e.origin !== 'verified_consent_ledger' || e.workspaceId !== workspaceId ||
        !opaqueRef(e.requestRef) || !purposes.has(e.purpose)) continue;
    const at = time(e.time);
    if (!Number.isFinite(at) || at > now) continue;
    const k = e.requestRef + ':' + e.purpose;
    const previous = latest.get(k);
    if (!previous || at > previous.at || (at === previous.at && e.type === 'withdrawal')) {
      latest.set(k, {requestRef: e.requestRef, purpose: e.purpose, at, type: e.type});
    }
  }
  return [...latest.values()].filter(e => e.type === 'explicit_opt_in')
    .sort((a, b) => a.at - b.at || a.requestRef.localeCompare(b.requestRef) || a.purpose.localeCompare(b.purpose))
    .map(({requestRef, purpose}) => ({requestRef, purpose, disposition: 'review_inbound_request'}));
}

export function buildPrivateMarketReview({workspaceId, verifiedContext, consentEvents = [], capitalItems = [], now} = {}) {
  if (!key(workspaceId) || verifiedContext?.isAuthenticated !== true ||
      verifiedContext.workspaceId !== workspaceId || !Array.isArray(verifiedContext.permissions))
    throw new Error('MARKET_REVIEW_DENIED');
  const canReviewInbound = verifiedContext.permissions.includes('market:inbound:review');
  const canReviewCapital = verifiedContext.permissions.includes('market:capital:review');
  if (!canReviewInbound && !canReviewCapital) throw new Error('MARKET_REVIEW_DENIED');
  const clock = time(now);
  if (!Number.isFinite(clock)) throw new Error('MARKET_REVIEW_INVALID_CLOCK');
  if (!Array.isArray(consentEvents) || consentEvents.length > 500 ||
      !Array.isArray(capitalItems) || capitalItems.length > 500)
    throw new Error('MARKET_REVIEW_INVALID_BATCH');

  const result = {workspaceId};
  if (canReviewInbound) {
    result.inbound = audienceReviews(consentEvents, workspaceId, clock);
    result.metrics = {consentedRequestsForReview: result.inbound.length};
    // Visits and clicks belong to aggregate analytics, not this private review.
  }
  if (canReviewCapital) {
    const records = new Map();
    for (const item of capitalItems) {
      const reviewed = item?.workspaceId === workspaceId ? capitalReview(item, clock) : null;
      if (!reviewed) continue;
      const previous = records.get(reviewed.recordKey);
      // Multiple accepted observations are not proof of supersession. Require the
      // upstream evidence reviewer to supply a resolved current revision.
      if (previous && (previous.revision !== reviewed.revision ||
          previous.disposition !== reviewed.disposition || previous.evidenceUrl !== reviewed.evidenceUrl)) {
        records.set(reviewed.recordKey, {recordKey: reviewed.recordKey, revision: null,
          evidenceUrl: null, disposition: 'verify_source', nextAction: null});
      } else if (!previous) records.set(reviewed.recordKey, reviewed);
    }
    result.capital = [...records.values()].sort((a, b) => a.recordKey.localeCompare(b.recordKey));
  }
  return result;
}
