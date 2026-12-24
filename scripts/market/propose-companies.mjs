#!/usr/bin/env node
// Proposes Enerlectra Market companies from the parties on published deals (migration 261).
// Dry run by default: it writes nothing and prints a review list. Nothing goes public until a person
// publishes a company by its slug.
//
//   node --import tsx scripts/market/propose-companies.mjs                       # review list only
//   node --import tsx scripts/market/propose-companies.mjs --apply               # save proposals and deal links (all private)
//   node --import tsx scripts/market/propose-companies.mjs --publish afdb,eaaif  # make those company pages public
//   node --import tsx scripts/market/propose-companies.mjs --not-company kenyan-smes,chimpili
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. Migration 261 must be applied first.
// A party links to an existing company only by an exact name key, so re-running is safe.
import process from 'node:process';
import { createClient } from '@supabase/supabase-js';
import { planCompanyLinks } from '../../server/src/services/marketCompanies.ts';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const listArg = (flag) => { const i = args.indexOf(flag); return i >= 0 ? String(args[i + 1] ?? '').split(',').map(s => s.trim()).filter(Boolean) : []; };
const publish = listArg('--publish'), notCompany = listArg('--not-company');
for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])
  if (!process.env[name]?.trim()) { console.error(`Missing ${name}.`); process.exit(2); }
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const fail = (what, error) => { console.error(what + ':', error.message); process.exit(1); };

async function setStatus(slugs, status) {
  const { data, error } = await db.from('market_companies').update({ status, reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .in('slug', slugs).select('slug');
  if (error) fail('Could not update companies', error);
  const done = new Set((data ?? []).map(r => r.slug));
  for (const slug of slugs) console.log(done.has(slug) ? `${status}: ${slug}` : `No company with slug ${slug}`);
}
if (publish.length || notCompany.length) {
  if (publish.length) await setStatus(publish, 'PUBLISHED');
  if (notCompany.length) await setStatus(notCompany, 'NOT_A_COMPANY');
  process.exit(0);
}

const { data: deals, error: dealError } = await db.from('market_items').select('id,headline,parties').eq('status', 'PUBLISHED');
if (dealError) fail('Could not read deals', dealError);
const { data: names, error: nameError } = await db.from('market_company_names').select('name_key,company_id,market_companies(slug,status)');
if (nameError) fail('Could not read company names', nameError);
const known = (names ?? []).map(n => ({ key: n.name_key, companyId: n.company_id, slug: n.market_companies.slug, status: n.market_companies.status }));
const { links, proposed, skipped } = planCompanyLinks(deals ?? [], known);
const headline = new Map((deals ?? []).map(d => [d.id, d.headline]));

console.log(`# Market companies: ${proposed.length} to propose, ${links.length} deal links, ${skipped.length} names left out\n`);
console.log('| Company | Slug | Written as | Deals |\n|---|---|---|---|');
for (const p of proposed) console.log(`| ${p.name} | ${p.slug} | ${p.writtenAs.join('; ')} | ${p.dealIds.map(id => headline.get(id)).join('<br>')} |`);
if (skipped.length) {
  console.log('\nLeft out:');
  for (const s of skipped) console.log(`- ${s.party}: ${s.reason} (${headline.get(s.dealId)})`);
}
const empty = (deals ?? []).filter(d => !(d.parties ?? []).length);
if (empty.length) {
  console.log(`\n${empty.length} published deals name no company; a person can add one only from what the deal itself says:`);
  for (const d of empty) console.log(`- ${d.headline}`);
}
if (!apply) { console.log('\nDry run: nothing written. Re-run with --apply to save these as private proposals.'); process.exit(0); }

const companyIds = new Map(known.map(k => [k.key, k.companyId]));
for (const p of proposed) {
  const { data, error } = await db.from('market_companies').insert({ slug: p.slug, name: p.name, status: 'PROPOSED' }).select('id').single();
  if (error) fail(`Could not save ${p.name}`, error);
  const { error: keyError } = await db.from('market_company_names').insert({ name_key: p.key, company_id: data.id, written_as: p.name });
  if (keyError) fail(`Could not save the name of ${p.name}`, keyError);
  companyIds.set(p.key, data.id);
}
const rows = links.map(l => ({ deal_id: l.dealId, company_id: companyIds.get(l.key), party_text: l.party, matched_by: l.matchedBy }));
const { error: linkError } = await db.from('market_deal_companies').upsert(rows, { onConflict: 'deal_id,company_id', ignoreDuplicates: true });
if (linkError) fail('Could not save deal links', linkError);
console.log(`\nSaved ${proposed.length} proposed companies and ${rows.length} deal links. All are private until published with --publish.`);
