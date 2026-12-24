import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { normalizeObservation } from './observation.mjs';

const HOST = 'eprocure.zppa.org.zm';
const PATH = '/epps/cft/prepareViewCfTWS.do';
const LABELS = Object.freeze({
  reference: 'Tender Unique ID:',
  title: 'Title:',
  buyer: 'Name of Procuring Entity:',
  publishedAt: 'Date of Publication/Invitation:',
  bidDeadline: 'Deadline for Bid Submission:',
  clarificationDeadline: 'End of Clarification Period:',
});
const ignored = new Set(['script', 'style', 'template', 'noscript']);
const hidden = node => ignored.has(node.tagName) ||
  node.attrs?.some(({name, value}) => name === 'hidden' || (name === 'aria-hidden' && value === 'true'));
const normalized = text => text.replace(/\s+/gu, ' ').trim();
function textOf(root) {
  const parts = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (hidden(node)) continue;
    if (node.nodeName === '#text') parts.push(node.value);
    const children = node.childNodes ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return parts.join('');
}

function tenderLists(root) {
  const lists = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (hidden(node)) continue;
    if (node.tagName === 'dl') lists.push(node);
    for (const child of node.childNodes ?? []) stack.push(child);
  }
  return lists;
}

// The official ZPPA page displays Zambia local time, UTC+02:00.
// Reject invalid calendar dates; do not infer a deadline from the countdown.
function zambiaTimestamp(value) {
  const parts = /^(\d{2})\/(\d{2})\/(20\d{2}) (\d{2}):(\d{2}):(\d{2})$/u.exec(value);
  if (!parts) throw new Error('ZPPA_DATE_INVALID');
  const [, day, month, year, hour, minute, second] = parts;
  const wall = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const ms = Date.parse(`${wall}+02:00`);
  if (!Number.isFinite(ms) || new Date(ms + 7_200_000).toISOString().slice(0, 19) !== wall)
    throw new Error('ZPPA_DATE_INVALID');
  return new Date(ms).toISOString();
}

function readFields(document) {
  const lists = tenderLists(document).filter(list => list.childNodes.some(
    n => n.tagName === 'dt' && normalized(textOf(n)) === LABELS.reference));
  if (lists.length !== 1) throw new Error('ZPPA_TENDER_LAYOUT_UNRECOGNIZED');
  const nodes = lists[0].childNodes.filter(n => n.tagName && !hidden(n));
  const values = {};
  for (const [key, label] of Object.entries(LABELS)) {
    const positions = nodes.flatMap((n, i) => n.tagName === 'dt' && normalized(textOf(n)) === label ? [i] : []);
    if (!positions.length && key === 'clarificationDeadline') continue;
    const value = positions.length === 1 && nodes[positions[0] + 1]?.tagName === 'dd'
      ? normalized(textOf(nodes[positions[0] + 1])) : '';
    if (!value || value.length > 600) throw new Error('ZPPA_TENDER_FIELD_INVALID');
    values[key] = value;
  }
  return values;
}

// This produces attributed evidence for review, not an inference, authorization,
// published article, or proof that the issuer is still accepting bids.
export function readZppaTender(source, response, observedAt) {
  const evidence = normalizeObservation(source, response, observedAt);
  const uri = new URL(evidence.url);
  const id = uri.searchParams.get('resourceId');
  if (uri.hostname !== HOST || uri.pathname !== PATH || !/^[1-9]\d{0,14}$/u.test(id ?? '') ||
      [...uri.searchParams].length !== 1 || evidence.mediaType !== 'text/html')
    throw new Error('ZPPA_TENDER_SOURCE_INVALID');

  const fields = readFields(parse(evidence.text));
  if (!/^\d+(?:\/\d+){3}$/u.test(fields.reference)) throw new Error('ZPPA_TENDER_ID_INVALID');
  const publishedAt = zambiaTimestamp(fields.publishedAt);
  const bidDeadline = zambiaTimestamp(fields.bidDeadline);
  const clarificationDeadline = fields.clarificationDeadline ? zambiaTimestamp(fields.clarificationDeadline) : null;
  if (publishedAt > observedAt || bidDeadline < publishedAt ||
      (clarificationDeadline && (clarificationDeadline < publishedAt || clarificationDeadline > bidDeadline)))
    throw new Error('ZPPA_TENDER_TIMELINE_INVALID');
  const record = {reference: fields.reference, title: fields.title, buyer: fields.buyer,
    publishedAt, bidDeadline, clarificationDeadline};
  const materialRevision = createHash('sha256').update(JSON.stringify(record)).digest('hex');
  const citations = Object.fromEntries(Object.entries(fields).map(([key, excerpt]) =>
    [key, Object.freeze({label: LABELS[key], excerpt})]));
  return Object.freeze({
    kind: 'public_procurement_notice', recordKey: `zm:zppa:egp:${id}`,
    materialRevision, ...record, observedAt, deadlineElapsed: bidDeadline <= observedAt,
    issuerStatus: 'unverified', reviewRequired: true,
    evidence: Object.freeze({sourceId: evidence.sourceId, url: evidence.url,
      contentHash: evidence.contentHash, parserVersion: 'zppa-tender-v1',
      fields: Object.freeze(citations)}),
  });
}
