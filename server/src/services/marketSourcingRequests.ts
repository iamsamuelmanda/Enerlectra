import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { discoverListings, type DiscoveryNote, type FoundListing, type PermittedSource } from './marketSourcingDiscovery.js';
import { modelKey, type FetchText, type ShortlistExclusion } from './marketSourcingSearch.js';
import type { EquipmentRequirement } from './marketEquipmentRequirements.js';
import { composeEnquiry, runApprovedSends, sourcingSendConfig, type ResendMessageId, type ResendSend } from './marketSourcingSend.js';
import { approveEnquiries, planShortlist, requestAnswer, supabaseSourcingWorkStore, type SourcingWorkStore } from './marketSourcingWork.js';
import type { RequestAnswer } from './marketSourcingQuotes.js';
import { openOpportunity, type Opportunity } from './marketOpportunities.js';
import { sourcingInboundConfig } from './marketSourcingReplies.js';

// Enerlectra Market sourcing: the installer's private request, start to finish, with no workspace
// account and nobody from Enerlectra in the loop (migration 266).
//   1. The installer submits the exact item, quantity, delivery place and need-by date, and an email.
//   2. Ellie emails a private link. Opening it proves the address; the link's key is never stored.
//   3. Ellie then reads the permitted sources, shortlists suppliers and explains each pick, and shows
//      the exact enquiry each supplier would get.
//   4. The installer approves once. Ellie sends, follows up within that approval, and brings back a
//      priced, dated option or says what she couldn't confirm.
// The page is closed unless MARKET_SOURCING_REQUESTS_ENABLED=true and the sourcing email settings exist.

export const SOURCING_CONSENT = 'Ellie will look for suppliers and, only after you approve, email them about this request. '
  + 'Suppliers see the item, quantity, place and date, not your name or email. We email you a private link to confirm your address.';

export type RequestFlowConfig = { apiKey: string; from: string; replyDomain: string; site: string };

export function requestFlowConfig(env: NodeJS.ProcessEnv): RequestFlowConfig | null {
  if (env.MARKET_SOURCING_REQUESTS_ENABLED !== 'true') return null;
  const apiKey = env.RESEND_SOURCING_API_KEY?.trim(); const from = env.MARKET_SOURCING_FROM?.trim();
  const replyDomain = env.MARKET_SOURCING_REPLY_DOMAIN?.trim().toLowerCase();
  const site = (env.MARKET_SITE_URL?.trim() || 'https://enerlectra.com').replace(/\/+$/, '');
  if (!apiKey || !from || !replyDomain || !/^https:\/\/[^\s/]+$/.test(site)) return null;
  return { apiKey, from, replyDomain, site };
}

/**
 * Whether a request can be carried through to a usable answer, not only accepted: requests open,
 * the worker running, approved enquiries able to send, supplier replies able to come back, and at
 * least one supplier source Ellie may read. Market shows "Find equipment" only when this is true.
 */
export function sourcingCarriesThrough(env: NodeJS.ProcessEnv, permittedSourceCount: number): boolean {
  return Boolean(requestFlowConfig(env)) && env.MARKET_SOURCING_WORKER_ENABLED === 'true'
    && Boolean(sourcingSendConfig(env)) && Boolean(sourcingInboundConfig(env)) && permittedSourceCount > 0;
}

export type NewRequestInput = {
  item_model: unknown; alternatives?: unknown; quantity: unknown; destination_city: unknown; destination_country: unknown; need_by: unknown; email: unknown; opportunity_id?: unknown; opportunity_line_id?: unknown; opportunity_line_confirmed?: unknown;
};

export type RequestRow = {
  id: string; buyer_email: string; status: string; item_model: string; alternatives: string[]; quantity: number; destination_city: string;
  destination_country: string; need_by: string; request_key_hash: string | null; email_verified_at: string | null; verify_sent_at: string | null;
  search_ran_at: string | null; search_notes: SearchNotes; created_at: string;
};

export type SearchNotes = { sources?: DiscoveryNote[]; excluded?: ShortlistExclusion[]; picks?: number; commercial_terms_v1?: boolean; commercial_terms_v2?:boolean; opportunity?: Opportunity; opportunityLine?:EquipmentRequirement };

export interface RequestFlowStore extends SourcingWorkStore {
  insertRequest(row: Omit<RequestRow, 'id' | 'created_at' | 'email_verified_at' | 'search_ran_at' | 'search_notes'> & { summary: string; consent_text: string; search_notes?: SearchNotes }): Promise<RequestRow>;
  requestRow(id: string): Promise<RequestRow | null>;
  sourceOpportunity?(id:string,now:Date):Promise<Opportunity|null>;
  recentRequestsFor(email: string, sinceIso: string): Promise<number>;
  markVerified(id: string, at: string): Promise<boolean>;
  saveSearch(id: string, at: string, notes: SearchNotes): Promise<void>;
  setStatus(id: string, status: 'CANCELLED' | 'CLOSED'): Promise<void>;
  permittedSources(): Promise<PermittedSource[]>;
  upsertListings(listings: FoundListing[]): Promise<void>;
}

export type FlowDeps = {
  store: RequestFlowStore; config: RequestFlowConfig; env: NodeJS.ProcessEnv; now: () => Date;
  sendEmail: (input: { idempotencyKey: string; from: string; to: string; subject: string; text: string }) => Promise<void>;
  resend?: { send: ResendSend; messageIdOf: ResendMessageId };
  fetchText: FetchText;
  fetchJson?: (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
};

export class FlowError extends Error { constructor(public code: string, public status = 400) { super(code); } }

const EMAIL = /^[^\s@<>"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$/;
const text = (v: unknown, min: number, max: number) => (typeof v === 'string' && v.trim().length >= min && v.trim().length <= max ? v.trim().replace(/\s+/g, ' ') : null);
export const keyHash = (key: string) => createHash('sha256').update(key).digest('hex');

function sameKey(key: unknown, hash: string | null): boolean {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key) || !hash) return false;
  return timingSafeEqual(Buffer.from(keyHash(key), 'hex'), Buffer.from(hash, 'hex'));
}

export function validateRequest(input: NewRequestInput, now: Date) {
  const item_model = text(input.item_model, 2, 200);
  const destination_city = text(input.destination_city, 2, 120);
  const destination_country = text(input.destination_country, 2, 120);
  const quantity = Number(input.quantity);
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const needBy = typeof input.need_by === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.need_by) ? input.need_by : null;
  const today = now.toISOString().slice(0, 10);
  const latest = new Date(now.getTime() + 365 * 86_400_000).toISOString().slice(0, 10);
  const alternatives = (Array.isArray(input.alternatives) ? input.alternatives : []).map(a => text(a, 2, 200)).filter((a): a is string => Boolean(a)).slice(0, 3);
  if (!item_model) throw new FlowError('ITEM_REQUIRED');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100_000) throw new FlowError('QUANTITY_INVALID');
  if (!destination_city || !destination_country) throw new FlowError('DESTINATION_REQUIRED');
  if (!needBy || needBy <= today || needBy > latest) throw new FlowError('NEED_BY_INVALID');
  if (!EMAIL.test(email) || email.includes('..')) throw new FlowError('EMAIL_INVALID');
  return { item_model, alternatives, quantity, destination_city, destination_country, need_by: needBy, email };
}

/** Step 1: save the request as PENDING_EMAIL and email the private link. Answers the same either way. */
export async function submitRequest(deps: FlowDeps, input: NewRequestInput): Promise<{ accepted: true }> {
  const now = deps.now();
  const r = validateRequest(input, now);
  if (await deps.store.recentRequestsFor(r.email, new Date(now.getTime() - 86_400_000).toISOString()) >= 5) throw new FlowError('TOO_MANY_REQUESTS', 429);
  const key = randomBytes(32).toString('base64url');
  let opportunity: Opportunity|null = null;let opportunityLine:EquipmentRequirement|null=null;
  if(input.opportunity_id != null && input.opportunity_id !== ''){
    if(typeof input.opportunity_id !== 'string'||!/^([0-9a-f]{8}-){1}[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.opportunity_id) || !deps.store.sourceOpportunity)
      throw new FlowError('OPPORTUNITY_NOT_OPEN',409);
    opportunity=await deps.store.sourceOpportunity(input.opportunity_id,now);
    if(!opportunity)throw new FlowError('OPPORTUNITY_NOT_OPEN',409);
  }
  if(input.opportunity_line_id!=null&&input.opportunity_line_id!==''){
    if(typeof input.opportunity_line_id!=='string'||!opportunity||!/^([0-9a-f]{24})$/.test(input.opportunity_line_id)||!(input.opportunity_line_confirmed===true||input.opportunity_line_confirmed==='true'))
      throw new FlowError('OPPORTUNITY_LINE_REVIEW',409);
    opportunityLine=opportunity.equipment?.find(l=>l.id===input.opportunity_line_id)??null;
    if(!opportunityLine||opportunityLine.quantity!==r.quantity||(opportunityLine.model&&(modelKey(opportunityLine.model)!==modelKey(r.item_model)||r.alternatives.length>0)))
      throw new FlowError('OPPORTUNITY_LINE_CHANGED',409);
  }
  const row = await deps.store.insertRequest({ buyer_email: r.email, status: 'PENDING_EMAIL', item_model: r.item_model, alternatives: r.alternatives, quantity: r.quantity,
    destination_city: r.destination_city, destination_country: r.destination_country, need_by: r.need_by, request_key_hash: keyHash(key), verify_sent_at: now.toISOString(),
    summary: `${r.quantity} x ${r.item_model} to ${r.destination_city}, ${r.destination_country} by ${r.need_by}`, consent_text: SOURCING_CONSENT, ...(opportunity?{search_notes:{opportunity,...(opportunityLine?{opportunityLine}:{})}}:{}) });
  const link = `${deps.config.site}/market/source/#r=${row.id}&k=${key}`;
  await deps.sendEmail({ idempotencyKey: `market-sourcing-verify-${row.id}`, from: deps.config.from, to: r.email,
    subject: `Confirm your request: ${r.quantity} x ${r.item_model}`,
    text: [
      'Hello,', '',
      `You asked Enerlectra Market to find ${r.quantity} x ${r.item_model} delivered to ${r.destination_city}, ${r.destination_country} by ${r.need_by}.`, '',
      'Open this private link to confirm your email. Ellie, our AI sourcing assistant, then looks for suppliers and shows you who she would ask before anyone is contacted:', link, '',
      'Keep this link to yourself: anyone with it can see and approve this request. If you did not ask for this, ignore this email and nothing happens.', '',
      'Ellie, Enerlectra Market',
    ].join('\n') });
  return { accepted: true };
}

async function openRequest(deps: FlowDeps, id: unknown, key: unknown): Promise<RequestRow> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new FlowError('NOT_FOUND', 404);
  const row = await deps.store.requestRow(id);
  if (!row || !sameKey(key, row.request_key_hash)) throw new FlowError('NOT_FOUND', 404); // same answer for a wrong key
  return row;
}

/** Step 2 and 3: the link was opened. Mark the email verified, then let Ellie search. */
export async function verifyAndSearch(deps: FlowDeps, id: unknown, key: unknown): Promise<RequestView> {
  const row = await openRequest(deps, id, key);
  const now = deps.now();
  if (row.status === 'PENDING_EMAIL') {
    if (now.getTime() - Date.parse(row.verify_sent_at ?? row.created_at) > 72 * 3_600_000) throw new FlowError('LINK_EXPIRED', 410);
    await deps.store.markVerified(row.id, now.toISOString());
  }
  const fresh = await deps.store.requestRow(row.id) as RequestRow;
  if (fresh.status === 'OPEN' && !fresh.search_ran_at) { await checkOpportunityForAction(deps,fresh); await searchForRequest(deps, fresh); }
  return viewRequest(deps, id, key);
}

/** Ellie's search: read the permitted sources for this item, keep what she found, shortlist and draft. */
export async function searchForRequest(deps: Pick<FlowDeps, 'store' | 'env' | 'now' | 'fetchText' | 'fetchJson'>, row: RequestRow): Promise<void> {
  const now = deps.now();
  const found = await discoverListings(await deps.store.permittedSources(), [row.item_model, ...row.alternatives], { env: deps.env, fetchText: deps.fetchText, fetchJson: deps.fetchJson, now });
  if (found.listings.length) await deps.store.upsertListings(found.listings);
  const plan = await planShortlist(deps.store, row.id, now);
  await deps.store.saveSearch(row.id, now.toISOString(), { sources: found.notes, excluded: plan.excluded, picks: plan.picks.length, commercial_terms_v1: true,commercial_terms_v2:true, ...(row.search_notes?.opportunity?{opportunity:row.search_notes.opportunity}:{}), ...(row.search_notes?.opportunityLine?{opportunityLine:row.search_notes.opportunityLine}:{}) });
}

export type RequestView = {
  id: string; status: string; item: { model: string; alternatives: string[]; quantity: number; destination: string; needBy: string };
  stage: 'CONFIRM_EMAIL' | 'SEARCHING' | 'NO_MATCH' | 'READY_TO_APPROVE' | 'IN_PROGRESS' | 'CANCELLED' | 'CLOSED';
  picks: Array<{ enquiryId: string; supplier: string; reason: string; unknowns: string[]; status: string; message: { to: string; subject: string; text: string } }>;
  excluded: Array<{ supplier: string; why: string }>; sources: DiscoveryNote[]; answer: RequestAnswer | null;
  opportunity?: Opportunity & { stillOpen:boolean };
  opportunityLine?: EquipmentRequirement & { stillCurrent:boolean };
  approval: { followUpMax: number; followUpAfterDays: number; validUntil: string; revoked: boolean } | null;
};

/** What the private link shows. The buyer's email is never echoed back. */
export async function viewRequest(deps: FlowDeps, id: unknown, key: unknown): Promise<RequestView> {
  const row = await openRequest(deps, id, key);
  const now = deps.now();
  const [enquiries, approval] = await Promise.all([deps.store.enquiries(row.id), deps.store.latestApproval(row.id)]);
  const notes = row.search_notes ?? {};
  const excluded = (notes.excluded ?? []).map(e => ({ supplier: e.supplierName, why: e.why }));
  const picks = enquiries.map(e => ({ enquiryId: e.id, supplier: e.supplier_name, reason: e.shortlist_reason, unknowns: e.shortlist_unknowns, status: e.status,
    message: (({ to, subject, text: body }) => ({ to, subject, text: body }))(composeEnquiry(row, e, deps.config.replyDomain)) }));
  let stage: RequestView['stage']; let answer: RequestAnswer | null = null;
  if (row.status === 'CANCELLED' || row.status === 'CLOSED') stage = row.status;
  else if (row.status === 'PENDING_EMAIL') stage = 'CONFIRM_EMAIL';
  else if (!row.search_ran_at) stage = 'SEARCHING';
  else if (!enquiries.length) {
    stage = 'NO_MATCH';
    const sourceNotes = (notes.sources ?? []).filter(n => n.note).map(n => `${n.source} ${n.note}`);
    answer = { state: 'NO_CONFIRMED_OPTION', reasons: excluded.length || sourceNotes.length ? [...excluded.map(e => `${e.supplier} ${e.why}`), ...sourceNotes]
      : [`none of the permitted sources lists ${row.item_model}`], nextStep: 'You can try an alternative model, a later date, or stop here. No supplier was contacted.' };
  } else if (!approval) stage = 'READY_TO_APPROVE';
  else { stage = 'IN_PROGRESS'; answer = await requestAnswer(deps.store, row.id, now); }
  // The link can remain useful after a notice closes. It must not imply an active tender.
  const source=notes.opportunity;
  const current=source&&deps.store.sourceOpportunity?await deps.store.sourceOpportunity(source.id,now).catch(()=>null):null;
  return {
    ...(source?{opportunity:{...(current??source),stillOpen:Boolean(current)}}:{}), ...(notes.opportunityLine?{opportunityLine:{...notes.opportunityLine,stillCurrent:Boolean(current?.equipment?.some(l=>l.id===notes.opportunityLine!.id))}}:{}), id: row.id, status: row.status, stage, picks, excluded, sources: notes.sources ?? [], answer,
    item: { model: row.item_model, alternatives: row.alternatives, quantity: row.quantity, destination: `${row.destination_city}, ${row.destination_country}`, needBy: row.need_by },
    approval: approval ? { followUpMax: approval.follow_up_max, followUpAfterDays: approval.follow_up_after_days, validUntil: approval.valid_until, revoked: Boolean(approval.revoked_at) } : null,
  };
}

async function checkOpportunityForAction(deps:FlowDeps,row:RequestRow):Promise<void>{
 const source=row.search_notes?.opportunity;if(!source)return;
 const current=deps.store.sourceOpportunity?await deps.store.sourceOpportunity(source.id,deps.now()):null;
 if(!current)throw new FlowError('OPPORTUNITY_NOT_OPEN',409);
 const line=row.search_notes?.opportunityLine;
 if(line&&!current.equipment?.some(l=>l.id===line.id&&l.quantity===row.quantity&&(!l.model||modelKey(l.model)===modelKey(row.item_model))))
   throw new FlowError('OPPORTUNITY_LINE_CHANGED',409);
}

/** Step 4: the buyer approves the exact enquiries once. Sends at once when sending is switched on. */
export async function approveRequest(deps: FlowDeps, id: unknown, key: unknown, input: { enquiry_ids?: unknown; follow_up_max?: unknown; follow_up_after_days?: unknown }): Promise<RequestView> {
  const row = await openRequest(deps, id, key);
  if (row.status !== 'OPEN') throw new FlowError('REQUEST_NOT_OPEN', 409);
  await checkOpportunityForAction(deps,row);
  if (await deps.store.latestApproval(row.id)) throw new FlowError('ALREADY_APPROVED', 409);
  const ids = Array.isArray(input.enquiry_ids) ? input.enquiry_ids.filter((v): v is string => typeof v === 'string') : [];
  const followUpMax = input.follow_up_max === undefined ? 1 : Number(input.follow_up_max);
  const followUpAfterDays = input.follow_up_after_days === undefined ? 2 : Number(input.follow_up_after_days);
  const now = deps.now();
  try {
    await approveEnquiries(deps.store, { requestId: row.id, approverEmail: row.buyer_email, enquiryIds: ids, followUpMax, followUpAfterDays,
      validUntil: `${row.need_by}T23:59:59Z` }, deps.config.replyDomain, now);
  } catch (error) { throw new FlowError(error instanceof Error ? error.message : 'APPROVAL_INVALID'); }
  const sendConfig = sourcingSendConfig(deps.env);
  if (sendConfig && deps.resend) {
    await runApprovedSends({ config: sendConfig, store: deps.store, resend: deps.resend }, row, await deps.store.latestApproval(row.id), await deps.store.enquiries(row.id), now);
  }
  return viewRequest(deps, id, key);
}

export async function cancelRequest(deps: FlowDeps, id: unknown, key: unknown): Promise<RequestView> {
  const row = await openRequest(deps, id, key);
  if (row.status === 'PENDING_EMAIL' || row.status === 'OPEN') {
    await deps.store.revokeApproval(row.id, deps.now().toISOString());
    await deps.store.setStatus(row.id, 'CANCELLED');
  }
  return viewRequest(deps, id, key);
}

// ---------- Supabase ----------

export function supabaseRequestFlowStore(db: SupabaseClient): RequestFlowStore {
  const work = supabaseSourcingWorkStore(db);
  const must = <T>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(`SOURCING_STORE: ${r.error.message}`); return r.data as T; };
  const columns = 'id,buyer_email,status,item_model,alternatives,quantity,destination_city,destination_country,need_by,request_key_hash,email_verified_at,verify_sent_at,search_ran_at,search_notes,created_at';
  return {
    ...work,
    async sourceOpportunity(id,now){return openOpportunity(db,id,now);},
    async insertRequest(row) { return must(await db.from('market_sourcing_requests').insert(row).select(columns).single()) as RequestRow; },
    async requestRow(id) { return must(await db.from('market_sourcing_requests').select(columns).eq('id', id).maybeSingle()) as RequestRow | null; },
    async recentRequestsFor(email, since) {
      const { count, error } = await db.from('market_sourcing_requests').select('id', { count: 'exact', head: true }).eq('buyer_email', email).gte('created_at', since);
      if (error) throw new Error(`SOURCING_STORE: ${error.message}`);
      return count ?? 0;
    },
    async markVerified(id, at) {
      const rows = must(await db.from('market_sourcing_requests').update({ status: 'OPEN', email_verified_at: at }).eq('id', id).eq('status', 'PENDING_EMAIL').select('id')) as unknown[];
      return rows.length > 0;
    },
    async saveSearch(id, at, notes) { must(await db.from('market_sourcing_requests').update({ search_ran_at: at, search_notes: notes }).eq('id', id).is('search_ran_at', null)); },
    async setStatus(id, status) { must(await db.from('market_sourcing_requests').update({ status, closed_at: new Date().toISOString() }).eq('id', id)); },
    async permittedSources() {
      return must(await db.from('market_supply_sources').select('id,name,kind,permission,enabled,supplier_id,base_url,sitemap_url,feed_url').eq('enabled', true)) as PermittedSource[];
    },
    async upsertListings(listings) {
      if (listings.length) must(await db.from('market_supply_listings').upsert(listings, { onConflict: 'supplier_id,source_id,model_key' }));
    },
  };
}

/** Runs Ellie's sourcing work on a timer. Off unless MARKET_SOURCING_WORKER_ENABLED=true. */
export function startMarketSourcingWorker(run: () => Promise<unknown>, env: NodeJS.ProcessEnv, onError: (error: unknown) => void, everyMs = 10 * 60_000): (() => void) | null {
  if (env.MARKET_SOURCING_WORKER_ENABLED !== 'true') return null;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return; busy = true;
    run().catch(onError).finally(() => { busy = false; });
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
