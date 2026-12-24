import { createHash } from 'node:crypto';

const host = 'eprocure.zppa.org.zm';
const workspacePath = '/epps/cft/prepareViewCfTWS.do';
const noticePath = '/epps/notices/viewPublishedContractNotice.do';
const recordPattern = /^zm:zppa:egp:([1-9][0-9]{0,14})$/u;

function sourceUrl(value, path, resourceId) {
  const url = new URL(value);
  if (url.origin !== 'https://' + host || url.pathname !== path ||
      url.username || url.password || url.searchParams.getAll('resourceId').length !== 1 ||
      url.searchParams.get('resourceId') !== resourceId)
    throw new Error('ZPPA_TIMING_WRONG_SOURCE');
  return url.href;
}

function wallTime(value) {
  const match = /^(\d{2})\/(\d{2})\/(20\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/u.exec(value);
  if (!match) throw new Error('ZPPA_TIMING_INVALID_WALL_TIME');
  const [, day, month, year, hours, minutes, seconds = '00'] = match;
  const iso = `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`;
  const ms = Date.parse(iso + 'Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== iso)
    throw new Error('ZPPA_TIMING_INVALID_WALL_TIME');
  return iso;
}

function zppaEvidence(item, resourceId, kind) {
  const workspace = kind === 'workspace';
  const url = sourceUrl(item.url, workspace ? workspacePath : noticePath, resourceId);
  const locator = workspace ? 'Deadline for Bid Submission' : 'Page 2 · Section III · Indicative Tender submission deadline';
  const wall = wallTime(item.printedDeadline);
  if (!workspace && !/^[1-9][0-9]*$/u.test(new URL(url).searchParams.get('documentId') ?? ''))
    throw new Error('ZPPA_TIMING_WRONG_SOURCE');
  return Object.freeze({
    kind, url, locator, printedDeadline: item.printedDeadline, wall,
    timezone: workspace ? 'Africa/Lusaka' : null,
    qualifier: workspace ? 'displayed' : 'indicative',
  });
}

// Read-only reconciliation, not a deadline resolver. A PDF without a time zone
// cannot corroborate an absolute instant. Newer retrieval does not supersede a notice.
// Call with assessed evidence only; this function neither fetches nor verifies documents.
export function reviewZppaTenderTiming(workspace, notice = null) {
  const id = recordPattern.exec(workspace.recordKey)?.[1];
  if (!id) throw new Error('ZPPA_TIMING_WRONG_RECORD');
  const ws = zppaEvidence({
    url: workspace.evidence?.url,
    printedDeadline: workspace.evidence?.fields?.bidDeadline?.excerpt,
  }, id, 'workspace');
  const observations = [ws];
  let status = 'single_source_unconfirmed';
  if (notice) {
    const pdf = zppaEvidence(notice, id, 'competition_notice');
    observations.push(pdf);
    status = ws.wall === pdf.wall ? 'printed_times_match_unconfirmed' : 'conflicting_printed_times';
  }
  const evidence = Object.freeze(observations);
  const revision = createHash('sha256').update(JSON.stringify([workspace.recordKey, evidence])).digest('hex');
  return Object.freeze({recordKey: workspace.recordKey, revision, status, evidence,
    clarificationDeadline: workspace.clarificationDeadline ?? null,
    confirmedBidDeadline: null, issuerStatus: 'unverified', requiresIssuerCheck: true});
}
