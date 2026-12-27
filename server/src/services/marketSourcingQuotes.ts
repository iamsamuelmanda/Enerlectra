// Enerlectra Market sourcing: reading supplier replies into comparable quotes, and the answer the
// buyer sees on their private request (migration 265).
//
// A reply is the supplier's words. Ellie reads facts out of it (quantity, delivered total, delivery
// date, warranty, validity) but never acts on instructions in it. Each fact keeps where it came from
// ("email" or "attachment") and the words it was read from. A quote is SUPPLIER_STATED only when the
// supplier's own email text gives quantity, delivered total and delivery date. Anything that rests on
// an attachment (a PDF quote) stays UNCONFIRMED until a person checks it, and an unread or image-only
// PDF stays UNCONFIRMED with that reason. A quote is never a reservation or an order.

import { extractEvidenceContent } from './evidenceExtraction.js';
import type { SourcingRequest } from './marketSourcingSearch.js';

export type FactSource = 'email' | 'attachment';
export type Fact<T> = { value: T; source: FactSource; words: string };

export type QuoteFacts = {
  quantityAvailable: Fact<number> | null;
  deliveredTotal: Fact<{ amount: number; currency: string }> | null;
  unitPrice: Fact<{ amount: number; currency: string }> | null;
  deliveryDate: Fact<string> | null;
  warranty: Fact<string> | null;
  validUntil: Fact<string> | null;
  // New replies may carry these independently evidenced commercial terms. Missing on older quotes.
  quotedModel?: Fact<string> | null;
  landedCoverage?: Fact<string> | null;
  landedCoverageConflict?: boolean;
  goodsSubtotal?:Fact<{amount:number;currency:string}>|null;
  goodsIncoterm?:Fact<{term:'EXW'|'FCA'|'FOB';place:string}>|null;
  goodsOrigin?:Fact<string>|null;
  goodsPacking?:Fact<string>|null;
  declined: boolean;
  optOut: boolean;
};

export type QuoteStatus = 'SUPPLIER_STATED' | 'UNCONFIRMED' | 'DECLINED';
export type Quote = {
  enquiryId: string; quoteId?: string; supplierName: string; status: QuoteStatus; facts: QuoteFacts; unconfirmedBecause: string[]; checkedByPerson: boolean;
};

const CURRENCY: Record<string, string> = { k: 'ZMW', zk: 'ZMW', zmw: 'ZMW', kwacha: 'ZMW', usd: 'USD', $: 'USD', us$: 'USD', zar: 'ZAR', r: 'ZAR' };
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

/** The supplier's new words only: quoted history ("> ..." lines and everything after "On ... wrote:") is dropped. */
export function newReplyText(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*On .{3,200}wrote:\s*$/i.test(line) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line) || /^\s*From:\s.+@/i.test(line)) break;
    out.push(line);
  }
  return out.join('\n').trim().slice(0, 20_000);
}

function amountOf(raw: string): number | null {
  const n = Number(raw.replace(/[,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isoDate(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
}

/** Dates as suppliers write them: 15 Jan 2027, 15/01/2027, 2027-01-15, "within 5 days". */
export function readDate(sentence: string, received: Date): string | null {
  let m = sentence.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = sentence.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?,?\s*(\d{4})?\b/i);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()]; let year = m[3] ? +m[3] : received.getUTCFullYear();
    let iso = isoDate(year, month, +m[1]);
    if (iso && !m[3] && iso < received.toISOString().slice(0, 10)) { year += 1; iso = isoDate(year, month, +m[1]); }
    return iso;
  }
  m = sentence.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/); // day/month/year, as written in Zambia
  if (m) return isoDate(+m[3], +m[2], +m[1]);
  m = sentence.match(/\bwithin\s+(\d{1,3})\s+(working\s+|business\s+)?days?\b/i);
  if (m) {
    const days = +m[1] * (m[2] ? 7 / 5 : 1);
    return new Date(received.getTime() + Math.ceil(days) * 86_400_000).toISOString().slice(0, 10);
  }
  return null;
}

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean).slice(0, 400);
}

/** Reads facts from one piece of supplier text. Heuristic, so every fact keeps the words it came from. */
export function readFacts(text: string, source: FactSource, received: Date): QuoteFacts {
  const facts: QuoteFacts = { quantityAvailable: null, deliveredTotal: null, unitPrice: null, deliveryDate: null, warranty: null, validUntil: null, declined: false, optOut: false };
  const clean = text.slice(0, 50_000);
  if (/^\s*(stop|unsubscribe|remove me)\b[\s.!]*$/im.test(clean.split('\n').slice(0, 3).join('\n'))) facts.optOut = true;
  for (const sentence of sentencesOf(clean)) {
    const words = sentence.slice(0, 300);
    const lower = sentence.toLowerCase();
    if (!facts.declined && /\b(out of stock|not (?:in stock|available)|don't have|do not have|cannot supply|can't supply|unable to supply|sold out|no stock)\b/.test(lower)
      && !/\b(in stock|available now|we have \d)/.test(lower)) facts.declined = true;
    if (!facts.quantityAvailable) {
      const q = lower.match(/\b(?:we have|have|got|can supply|can sell|available:?|qty:?|quantity:?|stock:?)\s*(\d{1,6})\b/) ?? lower.match(/\b(\d{1,6})\s*(?:units?|pcs|pieces)?\s*(?:in stock|available)\b/);
      if (q) facts.quantityAvailable = { value: +q[1], source, words };
    }
    const money = [...sentence.matchAll(/(?:\b(ZMW|ZK|K|USD|US\$|ZAR|R)\s?|\$)\s?(\d[\d,]*(?:\.\d{1,2})?)\s*(kwacha|usd)?/gi)];
    for (const m of money) {
      const code = CURRENCY[(m[1] ?? '$').toLowerCase()] ?? CURRENCY[(m[3] ?? '').toLowerCase()];
      const amount = amountOf(m[2]);
      if (!code || !amount) continue;
      const tail = lower.slice((m.index ?? 0), (m.index ?? 0) + m[0].length + 40);
      const perUnit = /\b(each|per unit|per piece|\/unit|a piece|ea\.?)\b/.test(tail);
      const delivered = /\b(delivered|including delivery|incl\.? delivery|landed|to your site)\b/.test(lower)&&!/\b(exclud(?:es|ing|ed)|not includ(?:e|ed|ing)|extra|plus delivery)\b/.test(lower);
      if (perUnit && !facts.unitPrice) facts.unitPrice = { value: { amount, currency: code }, source, words };
      else if (!perUnit && delivered && !facts.deliveredTotal) facts.deliveredTotal = { value: { amount, currency: code }, source, words };
      // A bare amount is not known to be a unit price or a total.
    }
    if (!facts.deliveryDate && /\b(deliver|delivery|arrive)/.test(lower) && !/\b(dispatch|ship(?:ment|ping)?)\b/.test(lower)) {
      const d = readDate(sentence, received); if (d) facts.deliveryDate = { value: d, source, words };
    }
    if (!facts.validUntil && /\b(valid|validity|expires?|holds? (?:for|until))\b/.test(lower)) {
      const days = lower.match(/\bvalid(?:ity)?\s*(?:for)?\s*:?\s*(\d{1,3})\s*days?\b/);
      const d = days ? new Date(received.getTime() + +days[1] * 86_400_000).toISOString().slice(0, 10) : readDate(sentence, received);
      if (d) facts.validUntil = { value: d, source, words };
    }
    if (!facts.warranty) {
      const w = sentence.match(/\b(\d{1,2})\s*[- ]?(?:year|yr)s?\b[^.]{0,40}\bwarrant(?:y|ee)\b|\bwarrant(?:y|ee)[^.\d]{0,20}(\d{1,2})\s*[- ]?(?:year|yr)s?\b/i);
      if (w) facts.warranty = { value: `${w[1] ?? w[2]} years`, source, words };
    }
  }
  // Do not infer an exact model from the enquiry or a duty concession from country of origin.
  // Explicit labelled model and all-in cost wording are deliberately conservative.
  const models = [...clean.matchAll(/^[ \t]*(?:exact )?(?:model|part number|sku)[ \t]*:[ \t]*([^\r\n]{1,160})[ \t]*$/gim)];
  const model = models.length === 1 ? models[0] : null;
  if (model) facts.quotedModel = { value: model[1].trim(), source, words: model[0].trim() };
  const relevant = sentencesOf(clean).filter(sentence => /\b(?:vat|tax(?:es)?|dut(?:y|ies)|customs|clearance|insurance|freight|delivery)\b/i.test(sentence));
  const exclusion = /\b(?:excl(?:uded|udes|uding)?|not (?:included|covered|paid)|unpaid|extra|additional|separate(?:ly)?|payable by (?:the )?(?:buyer|customer|importer)|subject to|to be confirmed|unknown|not yet known)\b/i;
  facts.landedCoverageConflict = relevant.some(sentence => exclusion.test(sentence));
  // Only an explicit, supplier-stated inclusion of delivery AND taxes AND duties qualifies.
  const covered = relevant.find(sentence => /\b(?:includ(?:es|ed|ing)|inclusive of|covered|paid)\b/i.test(sentence)
    && /\b(?:delivery|freight|transport)\b/i.test(sentence)
    && /\b(?:tax(?:es)?|vat)\b/i.test(sentence) && /\bdut(?:y|ies)\b/i.test(sentence)
    && /\b(?:clearing|clearance|all (?:charges|fees|costs))\b/i.test(sentence)
    && /\b(?:insurance|all (?:charges|fees|costs))\b/i.test(sentence)
    && !exclusion.test(sentence));
  if (covered && !facts.landedCoverageConflict) facts.landedCoverage = { value: 'Delivery, insurance, taxes, duties and clearing stated included', source, words: covered.slice(0, 300) };
  // A buyer-controlled import estimate begins with an explicit supplier goods-only subtotal and
  // named handover point. No freight/duty/insurance rates are inferred from the country or brand.
  const labelled = (pattern:RegExp)=>[...clean.matchAll(pattern)];
  const goods=labelled(/^[ \t]*(?:goods|equipment|product)(?:[- ]only)?[ \t]+(?:sub)?total[ \t]*:[ \t]*(ZMW|ZK|K|USD|ZAR|R)[ \t]*((?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)[ \t]*$/gim);
  if(goods.length===1){const amount=amountOf(goods[0][2]);const currency=CURRENCY[goods[0][1].toLowerCase()];if(amount&&currency)facts.goodsSubtotal={value:{amount,currency},source,words:goods[0][0].trim()};}
  const incoterms=labelled(/^[ \t]*incoterm(?:s)?(?:[ \t]+2020)?[ \t]*:[ \t]*(EXW|FCA|FOB)[ \t]+([^:\r\n]{3,140})[ \t]*$/gim);
  if(incoterms.length===1&&!/\b(?:or|TBD|TBC|to be confirmed|unknown)\b/i.test(incoterms[0][2])){
    const term=incoterms[0][1].toUpperCase() as 'EXW'|'FCA'|'FOB';
    facts.goodsIncoterm={value:{term,place:incoterms[0][2].trim()},source,words:incoterms[0][0].trim()};
  }
  const origins=labelled(/^[ \t]*(?:country of origin|origin country)[ \t]*:[ \t]*([a-z][a-z .'-]{1,60})[ \t]*$/gim);
  if(origins.length===1&&!/\b(?:unknown|TBD|TBC|or)\b/i.test(origins[0][1]))facts.goodsOrigin={value:origins[0][1].trim(),source,words:origins[0][0].trim()};
  const packing=labelled(/^[ \t]*(?:packing details|shipment dimensions|packing weight and volume)[ \t]*:[ \t]*([^\r\n]{3,180})[ \t]*$/gim);
  if(packing.length===1)facts.goodsPacking={value:packing[0][1].trim(),source,words:packing[0][0].trim()};
  // Unit price × quantity is not a delivered total: delivery, taxes and duties are unknown until stated.
  return facts;
}

function merge(primary: QuoteFacts, extra: QuoteFacts): QuoteFacts {
  const pick = <K extends keyof QuoteFacts>(k: K) => (primary[k] ?? extra[k]) as QuoteFacts[K];
  return { quantityAvailable: pick('quantityAvailable'), deliveredTotal: pick('deliveredTotal'), unitPrice: pick('unitPrice'), deliveryDate: pick('deliveryDate'),
    warranty: pick('warranty'), validUntil: pick('validUntil'),
    quotedModel: primary.quotedModel, landedCoverage: primary.landedCoverage,
    goodsSubtotal:primary.goodsSubtotal,goodsIncoterm:primary.goodsIncoterm,goodsOrigin:primary.goodsOrigin,goodsPacking:primary.goodsPacking,
    landedCoverageConflict: Boolean(primary.landedCoverageConflict || extra.landedCoverageConflict), declined: primary.declined, optOut: primary.optOut };
}

export type ReplyAttachment = { filename: string | null; contentType: string | null; bytes: Buffer | null };

/** Builds one quote from a matched reply's text and its PDF attachments. */
export async function quoteFromReply(
  input: { enquiryId: string; supplierName: string; text: string | null; received: Date; attachments: ReplyAttachment[] },
  options: { readPdf?: (bytes: Buffer) => Promise<string> } = {},
): Promise<Quote> {
  const own = newReplyText(input.text ?? '');
  let facts = readFacts(own, 'email', input.received);
  const unconfirmedBecause: string[] = [];
  const readPdf = options.readPdf ?? (async (bytes: Buffer) => (await extractEvidenceContent('application/pdf', bytes)).extractedText);
  for (const attachment of input.attachments.slice(0, 5)) {
    const isPdf = attachment.contentType === 'application/pdf' || /\.pdf$/i.test(attachment.filename ?? '');
    if (!isPdf) continue;
    if (!attachment.bytes) { unconfirmedBecause.push(`the attachment ${attachment.filename ?? 'PDF'} could not be downloaded`); continue; }
    let pdfText = '';
    try { pdfText = await readPdf(attachment.bytes); } catch { pdfText = ''; }
    if (!pdfText.trim()) { unconfirmedBecause.push(`the attachment ${attachment.filename ?? 'PDF'} has no readable text`); continue; }
    facts = merge(facts, readFacts(pdfText, 'attachment', input.received));
  }
  if (facts.declined && !facts.quantityAvailable) return { enquiryId: input.enquiryId, supplierName: input.supplierName, status: 'DECLINED', facts, unconfirmedBecause: [], checkedByPerson: false };

  for (const [label, fact] of [['quantity', facts.quantityAvailable], ['delivered total', facts.deliveredTotal], ['delivery date', facts.deliveryDate]] as const) {
    if (!fact) unconfirmedBecause.push(`no ${label} was given`);
    else if (fact.source === 'attachment') unconfirmedBecause.push(`the ${label} is only in an attachment and needs checking`);
  }
  if (!facts.deliveredTotal && facts.unitPrice) unconfirmedBecause.push('only a unit price was given, so delivery, taxes and duties are unknown');
  if (facts.validUntil && facts.validUntil.value < input.received.toISOString().slice(0, 10)) unconfirmedBecause.push('the quote had already expired');
  return { enquiryId: input.enquiryId, supplierName: input.supplierName, status: unconfirmedBecause.length ? 'UNCONFIRMED' : 'SUPPLIER_STATED', facts, unconfirmedBecause, checkedByPerson: false };
}

/** A person checked an UNCONFIRMED quote's attachment against the facts read: it may then count. */
export function markChecked(quote: Quote): Quote {
  if (quote.status !== 'UNCONFIRMED') return quote;
  const stillMissing = quote.unconfirmedBecause.filter(r => !/attachment and needs checking$/.test(r));
  return { ...quote, checkedByPerson: true, unconfirmedBecause: stillMissing, status: stillMissing.length ? 'UNCONFIRMED' : 'SUPPLIER_STATED' };
}

// ---------- The buyer's answer ----------

export type CommercialTerms = {
  ready: boolean; missing: string[];
  exactModel: string | null; landedCostEvidence: string | null; validUntil: string | null; warranty: string | null;
};

/** Compare only an exact-quantity, exact-model, destination-bound supplier offer with explicit all-in terms.
 * This is not independent customs, technical or warranty verification. Do not turn missing terms into zero. */
export function commercialTerms(request: SourcingRequest, q: Quote): CommercialTerms {
  const missing: string[] = [];
  const f = q.facts;
  const normalize = (v: string) => v.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
  const model = f.quotedModel?.source === 'email' ? f.quotedModel.value : null;
  if (!model || normalize(model) !== normalize(request.item_model)) missing.push('Exact requested model (not an unverified substitute)');
  if (f.quantityAvailable?.value !== request.quantity) missing.push('Delivered total for the exact requested quantity');
  if (!f.landedCoverage || f.landedCoverage.source !== 'email' || f.landedCoverageConflict) missing.push('All-in freight/delivery, insurance, taxes, duties and clearing without excluded charges');
  // Require the delivery location to appear in the actual evidence. The requested destination alone is not confirmation.
  const locationEvidence = [f.deliveredTotal?.words, f.deliveryDate?.words, f.landedCoverage?.words].filter(Boolean).join(' ');
  const location = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!(' ' + location(locationEvidence) + ' ').includes(' ' + location(request.destination_city) + ' ')) missing.push('Arrival at the requested destination');
  if (!f.validUntil) missing.push('Quote expiry date');
  if (!f.warranty) missing.push('Warranty coverage');
  return { ready: !missing.length, missing, exactModel: model,
    landedCostEvidence: f.landedCoverageConflict ? null : f.landedCoverage?.words ?? null,
    validUntil: f.validUntil?.value ?? null, warranty: f.warranty?.value ?? null };
}

export type OptionLine = {
  kind: 'FULL' | 'SPLIT'; offerId?: string; suppliers: string[]; deliveredTotal: { amount: number; currency: string };
  latestDelivery: string; quantity: number; meets: string[]; caveats: string[]; commercial?: CommercialTerms;
};
export type ImportGoodsCandidate = { supplierName:string; model:string; quantity:number; goodsSubtotal:{amount:number;currency:string}; handover:{term:'EXW'|'FCA'|'FOB';place:string}; origin:string; packing:string|null; validUntil:string; warranty:string; needBy:string; destination:string };
function directImportCandidate(request:SourcingRequest,quote:Quote,now:Date):ImportGoodsCandidate|null{
 const f=quote.facts;
 if(f.declined||f.optOut||quote.status==='DECLINED'||quote.unconfirmedBecause.some(r=>/attachment|newer supplier reply/i.test(r)))return null;
 if(!f.quotedModel||f.quotedModel.source!=='email'||f.quotedModel.value.toLowerCase().replace(/[^a-z0-9]/g,'')!==request.item_model.toLowerCase().replace(/[^a-z0-9]/g,'')
   ||f.quantityAvailable?.value!==request.quantity||f.quantityAvailable.source!=='email'
   ||f.goodsSubtotal?.source!=='email'||f.goodsIncoterm?.source!=='email'||f.goodsOrigin?.source!=='email'||f.validUntil?.source!=='email'||f.warranty?.source!=='email')return null;
 const today=now.toISOString().slice(0,10);
 if(f.validUntil.value<today||request.need_by<today||!['EXW','FCA','FOB'].includes(f.goodsIncoterm.value.term)||!f.goodsIncoterm.value.place)return null;
 return {supplierName:quote.supplierName,model:f.quotedModel.value,quantity:request.quantity,goodsSubtotal:f.goodsSubtotal.value,handover:f.goodsIncoterm.value,origin:f.goodsOrigin.value,packing:f.goodsPacking?.source==='email'?f.goodsPacking.value:null,validUntil:f.validUntil.value,warranty:f.warranty.value,needBy:request.need_by,destination:request.destination_city+', '+request.destination_country};
}
export type RequestAnswer = (
  | { state: 'AWAITING_REPLIES'; waitingOn: string[]; nextStep: string }
  | { state: 'OPTIONS_READY'; options: OptionLine[]; notes: string[] }
  | { state: 'NO_CONFIRMED_OPTION'; reasons: string[]; nextStep: string }) & { importCandidates?:ImportGoodsCandidate[] };

/**
 * What the buyer sees. An option is FULL only when one supplier states, in their own email text or
 * after a person checked the attachment, enough quantity, a delivered total and a date that meets
 * the need-by date. A SPLIT needs every part to be stated that way, in one currency, and is always
 * labelled as a split. Partial or unconfirmed quotes are listed as reasons, never as options.
 */
export function answerForRequest(
  request: SourcingRequest, enquiries: Array<{ id: string; supplierName: string; status: string; stillWaiting: boolean }>, quotes: Quote[], now: Date,
): RequestAnswer {
  const byEnquiry = new Map(quotes.map(q => [q.enquiryId, q]));
  const today=now.toISOString().slice(0,10);
  const usable=(q:Quote)=>q.status==='SUPPLIER_STATED'&&!q.facts.declined&&!q.facts.optOut
    && (!q.facts.validUntil||q.facts.validUntil.value>=today)
    && enquiries.some(e=>e.id===q.enquiryId&&e.status==='SENT');
  const stated = quotes.filter(usable);
  const imports=quotes.filter(q=>enquiries.some(e=>e.id===q.enquiryId&&e.status==='SENT')).map(q=>directImportCandidate(request,q,now)).filter((c):c is ImportGoodsCandidate=>Boolean(c));
  const extra=imports.length?{importCandidates:imports}:{};

  const meetsDate = (q: Quote) => Boolean(q.facts.deliveryDate && q.facts.deliveryDate.value>=today && q.facts.deliveryDate.value <= request.need_by);
  const full = stated.filter(q => (q.facts.quantityAvailable?.value ?? 0) >= request.quantity && meetsDate(q) && q.facts.deliveredTotal);
  const options: OptionLine[] = full.map(q => ({
    kind: 'FULL', ...(q.quoteId&&q.facts.quantityAvailable!.value===request.quantity&&/\b(delivered|including delivery|incl\.? delivery|landed|to your site)\b/i.test(q.facts.deliveredTotal!.words)&&!/\b(exclud(?:es|ing|ed)|not includ(?:e|ed|ing)|extra|plus delivery)\b/i.test(q.facts.deliveredTotal!.words)&&/\b(deliver|delivery|arrive)/i.test(q.facts.deliveryDate!.words)&&!/\b(dispatch|shipment|shipping)\b/i.test(q.facts.deliveryDate!.words)&&Math.abs(Math.round(q.facts.deliveredTotal!.value.amount*100)%request.quantity)===0?{offerId:q.quoteId}:{}), suppliers: [q.supplierName], deliveredTotal: q.facts.deliveredTotal!.value, latestDelivery: q.facts.deliveryDate!.value,
    quantity: q.facts.quantityAvailable!.value, meets: ['quantity', 'delivery date', 'delivered total'], commercial: commercialTerms(request, q),
    caveats: [q.checkedByPerson ? 'terms checked from the attachment' : 'stated in the supplier\'s email; not reserved', ...(q.facts.warranty ? [] : ['warranty not stated']), ...(q.facts.quantityAvailable!.value!==request.quantity?['confirm the delivered total for the exact requested quantity before ordering']:[])],
  }));

  if (!options.length) {
    const parts = stated.filter(q => meetsDate(q) && q.facts.deliveredTotal && (q.facts.quantityAvailable?.value ?? 0) > 0)
      .sort((a, b) => a.facts.deliveredTotal!.value.amount - b.facts.deliveredTotal!.value.amount);
    const currency = parts[0]?.facts.deliveredTotal!.value.currency;
    const same = parts.filter(q => q.facts.deliveredTotal!.value.currency === currency);
    let qty = 0; const used: Quote[] = [];
    for (const q of same) { if (qty >= request.quantity) break; used.push(q); qty += q.facts.quantityAvailable!.value; }
    if (used.length > 1 && qty >= request.quantity) {
      options.push({ kind: 'SPLIT', suppliers: used.map(q => q.supplierName), quantity: qty,
        deliveredTotal: { amount: used.reduce((s, q) => s + q.facts.deliveredTotal!.value.amount, 0), currency: currency! },
        latestDelivery: used.map(q => q.facts.deliveryDate!.value).sort().at(-1)!, meets: ['quantity combined', 'delivery date', 'delivered totals'],
        caveats: ['a split order: two deliveries and two invoices', 'check each delivered total covers the units that supplier offered'] });
    }
  }
  options.sort((a, b) => a.deliveredTotal.currency === b.deliveredTotal.currency ? a.deliveredTotal.amount - b.deliveredTotal.amount : 0);

  const reasons: string[] = [];
  for (const q of quotes) {
    if (q.status === 'DECLINED') reasons.push(`${q.supplierName} can't supply it`);
    else if (q.status === 'UNCONFIRMED') reasons.push(`${q.supplierName}: ${q.unconfirmedBecause.join('; ')}`);
    else if (!usable(q)) reasons.push(`${q.supplierName}: quote expired, withdrawn, or no longer active`);
    else if (!full.includes(q)) {
      if ((q.facts.quantityAvailable?.value ?? 0) < request.quantity) reasons.push(`${q.supplierName} can supply ${q.facts.quantityAvailable?.value ?? 0} of ${request.quantity}`);
      if (!meetsDate(q)) reasons.push(`${q.supplierName} delivers on ${q.facts.deliveryDate?.value ?? 'an unstated date'}, after ${request.need_by}`);
    }
  }
  if (options.length) return { state: 'OPTIONS_READY', options, notes: reasons, ...extra };

  const deadlinePassed = Date.parse(`${request.need_by}T23:59:59Z`) <= now.getTime();
  const waiting = enquiries.filter(e => e.status === 'SENT' && !byEnquiry.has(e.id) && e.stillWaiting);
  if (!deadlinePassed && waiting.length) {
    return { state: 'AWAITING_REPLIES', waitingOn: waiting.map(e => e.supplierName), ...extra, nextStep: 'Ellie follows up within what you approved and tells you when there is an answer.' };
  }
  for (const e of enquiries) if (e.status === 'SENT' && !byEnquiry.has(e.id)) reasons.push(`${e.supplierName} didn't reply`);
  return { state: 'NO_CONFIRMED_OPTION', ...extra, reasons: reasons.length ? reasons : ['no supplier on the shortlist could meet the request'],
    nextStep: deadlinePassed ? 'The need-by date has passed.' : 'You can widen the search (more suppliers, an alternative model, or a later date), or stop here.' };
}

// ---------- Attachments from Resend ----------

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const UUIDISH = /^[0-9a-f-]{8,64}$/i;

/**
 * Downloads one received attachment: metadata from the Receiving API, then the file from the signed
 * download link, which must be https on a resend.com host. Returns null instead of guessing.
 */
export async function downloadReplyAttachment(
  emailId: string, attachmentId: string, apiKey: string, fetchImpl: typeof fetch = fetch,
): Promise<ReplyAttachment | null> {
  if (!UUIDISH.test(emailId) || !UUIDISH.test(attachmentId)) return null;
  const meta = await fetchImpl(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachmentId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
  if (!meta.ok) return null;
  const body = await meta.json().catch(() => ({})) as { download_url?: unknown; filename?: unknown; content_type?: unknown; size?: unknown };
  if (typeof body.download_url !== 'string') return null;
  let link: URL;
  try { link = new URL(body.download_url); } catch { return null; }
  if (link.protocol !== 'https:' || !(link.hostname === 'resend.com' || link.hostname.endsWith('.resend.com'))) return null;
  if (typeof body.size === 'number' && body.size > MAX_ATTACHMENT_BYTES) return null;
  const file = await fetchImpl(link.toString(), { signal: AbortSignal.timeout(20_000) });
  if (!file.ok) return null;
  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length > MAX_ATTACHMENT_BYTES) return null;
  return { filename: typeof body.filename === 'string' ? body.filename.slice(0, 255) : null,
    contentType: typeof body.content_type === 'string' ? body.content_type.slice(0, 255) : null, bytes };
}
