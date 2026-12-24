import { createHash } from 'node:crypto';

export const ACCEPTED_QUOTE_DETAILS_KEY = 'acceptedQuoteHandoff';
export const MAX_QUOTE_REVISIONS = 12;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: readonly string[]) => Object.keys(v).every(key => allowed.includes(key));
const label = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const date = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v)
  && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,19) === v.slice(0,19);
export type AcceptedQuote = {
  schemaVersion: 1; status: 'ACCEPTED';
  source: { system: string; quoteId: string; revision: string; acceptanceReference: string };
  acceptedAt: string;
  equipment: Array<{ description: string; quantity: number }>;
};
export type AcceptedQuoteSnapshot = {
  quote: AcceptedQuote; digest: string; linkedByActorId: string; linkedAt: string;
  agreementId: string | null; verification: 'HUMAN_REVIEWED';
};
export function normalizeAcceptedQuote(value: unknown): AcceptedQuote {
  if (!record(value) || !keys(value,['schemaVersion','status','source','acceptedAt','equipment']) ||
    value.schemaVersion !== 1 || value.status !== 'ACCEPTED' || !date(value.acceptedAt) ||
    !record(value.source) || !keys(value.source,['system','quoteId','revision','acceptanceReference']) ||
    !label(value.source.system,80) || !label(value.source.quoteId,140) || !label(value.source.revision,80) ||
    !label(value.source.acceptanceReference,180) || !Array.isArray(value.equipment) ||
    value.equipment.length < 1 || value.equipment.length > 100) throw new Error('ACCEPTED_QUOTE_INVALID');
  const equipment = value.equipment.map((item: unknown) => {
    if (!record(item) || !keys(item,['description','quantity']) || !label(item.description,200) ||
      typeof item.quantity !== 'number' || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000) {
      throw new Error('ACCEPTED_QUOTE_INVALID');
    }
    return {description:item.description.trim(),quantity:item.quantity};
  });
  return { schemaVersion:1,status:'ACCEPTED',
    source:{system:value.source.system.trim(),quoteId:value.source.quoteId.trim(),revision:value.source.revision.trim(),acceptanceReference:value.source.acceptanceReference.trim()},
    acceptedAt:new Date(value.acceptedAt).toISOString(),equipment };
}
export function acceptedQuoteDigest(quote: AcceptedQuote): string {
  return createHash('sha256').update(JSON.stringify(quote)).digest('hex');
}
export function readAcceptedQuoteHistory(details: unknown): AcceptedQuoteSnapshot[] {
  if (!record(details) || !Object.hasOwn(details,ACCEPTED_QUOTE_DETAILS_KEY)) return [];
  const value = details[ACCEPTED_QUOTE_DETAILS_KEY];
  if (!Array.isArray(value) || value.length > MAX_QUOTE_REVISIONS) throw new Error('ACCEPTED_QUOTE_HISTORY_INVALID');
  return value.map(snapshot => {
    if (!record(snapshot) || snapshot.verification !== 'HUMAN_REVIEWED' || !label(snapshot.linkedByActorId,40) ||
      !date(snapshot.linkedAt) || !(snapshot.agreementId===null || label(snapshot.agreementId,40))) throw new Error('ACCEPTED_QUOTE_HISTORY_INVALID');
    const quote = normalizeAcceptedQuote(snapshot.quote);
    const digest = acceptedQuoteDigest(quote);
    if (snapshot.digest !== digest) throw new Error('ACCEPTED_QUOTE_HISTORY_INVALID');
    return {quote,digest,linkedByActorId:snapshot.linkedByActorId,linkedAt:snapshot.linkedAt,
      agreementId:snapshot.agreementId as string|null,verification:'HUMAN_REVIEWED'};
  });
}
/** Version collision is an error, never an overwrite. A replay is a no-op. */
export function prepareAcceptedQuoteLink(details: Record<string, unknown>, quote: AcceptedQuote, actorId: string,
  linkedAt: string, agreementId: string|null) {
  const history = readAcceptedQuoteHistory(details);
  const digest = acceptedQuoteDigest(quote);
  const existing = history.find(entry=>entry.quote.source.system===quote.source.system &&
    entry.quote.source.quoteId===quote.source.quoteId && entry.quote.source.revision===quote.source.revision);
  if (existing) {
    if (existing.digest !== digest) throw new Error('ACCEPTED_QUOTE_REVISION_CONFLICT');
    return {snapshot:existing,duplicate:true,details};
  }
  if (history.length >= MAX_QUOTE_REVISIONS) throw new Error('ACCEPTED_QUOTE_HISTORY_FULL');
  const snapshot:AcceptedQuoteSnapshot={quote,digest,linkedByActorId:actorId,linkedAt,agreementId,verification:'HUMAN_REVIEWED'};
  return {snapshot,duplicate:false,details:{...details,[ACCEPTED_QUOTE_DETAILS_KEY]:[...history,snapshot]}};
}
