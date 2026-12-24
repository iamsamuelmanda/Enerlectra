#!/usr/bin/env node
// Re-reads every published Enerlectra Market card with the source-checked rules
// (QA report 18 Dec 2026, B2) and says what should change. Dry run by default:
// it writes nothing and prints the plan. With --apply it updates the cards.
//
//   node --import tsx scripts/market/re-review-published.mjs            # plan only
//   node --import tsx scripts/market/re-review-published.mjs --apply    # change the live feed
//
// Needs SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CF_ACCOUNT_ID and CF_API_TOKEN
// in the environment. Migration 257 must be applied first.
//
// Nothing is deleted. A card that no longer passes is taken off the feed by
// setting it to HELD with the reason, so it can be put back by hand. Where two
// cards report one deal, the earliest card that still passes stays.
import process from 'node:process';
import { writeFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';
import { createInferenceAdapter } from 'enerlectra-core/ai/inference-adapter.js';
import { inferenceEnvFor } from '../../server/src/services/ellieModelSetting.ts';
import { DEFAULT_MARKET_MODEL, reviewItem, sameDeal, sourceReader } from '../../server/src/services/marketDealFeed.ts';

const apply = process.argv.includes('--apply');
const env = process.env;
for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'CF_ACCOUNT_ID', 'CF_API_TOKEN'])
  if (!env[name]?.trim()) { console.error(`Missing ${name}.`); process.exit(2); }

const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const model = env.MARKET_DEAL_MODEL?.trim() || DEFAULT_MARKET_MODEL;
const { adapter } = createInferenceAdapter({ ...inferenceEnvFor('cloudflare', model, env), PLATFORM_ELLIE_INFERENCE_TIMEOUT_MS: '30000' });
const readSource = sourceReader();
const now = new Date();

const { data: cards, error } = await db.from('market_items')
  .select('id,url,source_id,source_title,source_excerpt,source_text,original_url,publisher,published_at,collected_at,attempts,headline,deal_type,amount_text')
  .eq('status', 'PUBLISHED').order('published_at', { ascending: true, nullsFirst: false });
if (error) { console.error('Could not read the published cards:', error.message); process.exit(1); }

const plan = [], kept = [];
for (const card of cards ?? []) {
  const { reading, originalUrl, sourceText, failure } = await reviewItem({ ...card, attempts: 0 }, { adapter, model, readSource, now });
  const base = { id: card.id, was: { headline: card.headline, type: card.deal_type, amount: card.amount_text }, originalUrl };
  if (!reading || !reading.publish) {
    plan.push({ ...base, action: 'TAKE_DOWN', reason: failure ?? reading?.skipReason ?? 'Not a concrete deal in Africa' });
    continue;
  }
  const twin = kept.find(k => sameDeal(reading, { headline: k.reading.headline, parties: k.reading.parties, amount_text: k.reading.amountText,
    amount_usd: k.reading.amountUsd, countries: k.reading.countries }));
  if (twin) { plan.push({ ...base, action: 'MERGE', reason: 'Same deal as ' + twin.id, duplicateOf: twin.id }); continue; }
  kept.push({ id: card.id, reading });
  plan.push({ ...base, action: 'UPDATE', now: { headline: reading.headline, type: reading.dealType, amount: reading.amountText },
    update: { original_url: originalUrl, source_text: sourceText, headline: reading.headline, summary: reading.summary || null,
      why_it_matters: reading.whyItMatters || null, deal_type: reading.dealType, amount_text: reading.amountText, amount_usd: reading.amountUsd,
      tender_deadline: reading.tenderDeadline, countries: reading.countries, technologies: reading.technologies, parties: reading.parties,
      relevance: reading.relevance, reviewed_at: now.toISOString(), model } });
}

const count = action => plan.filter(p => p.action === action).length;
console.log(`${cards?.length ?? 0} published cards: ${count('UPDATE')} stay (rewritten from the source), ${count('MERGE')} merged into another card, ${count('TAKE_DOWN')} taken down.`);
for (const p of plan) console.log(`${p.action.padEnd(9)} ${p.id}  ${p.was.type ?? '-'} → ${p.now?.type ?? '-'}  ${(p.now?.headline ?? p.was.headline ?? '').slice(0, 80)}${p.reason ? '  (' + p.reason + ')' : ''}`);
await writeFile('market-re-review-plan.json', JSON.stringify(plan, null, 2));
console.log('Plan written to market-re-review-plan.json.');

if (!apply) { console.log('Dry run: nothing changed. Run again with --apply to update the live feed.'); process.exit(0); }
let failed = 0;
for (const p of plan) {
  const change = p.action === 'UPDATE' ? p.update
    : { status: 'HELD', original_url: p.originalUrl, duplicate_of: p.duplicateOf ?? null, skip_reason: ('Taken down after re-review: ' + p.reason).slice(0, 200) };
  const { error: updateError } = await db.from('market_items').update(change).eq('id', p.id).eq('status', 'PUBLISHED');
  if (updateError) { failed++; console.error('Could not update', p.id, updateError.message); }
}
console.log(failed ? `${failed} updates failed.` : 'All changes applied.');
process.exit(failed ? 1 : 0);
