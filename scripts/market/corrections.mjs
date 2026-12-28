#!/usr/bin/env node
// Reviewable corrections to Enerlectra Market records (audit of 28 Dec 2026).
//
// Every change goes through public.market_corrections: it is proposed with the value the
// record holds now, approved by a named person, and applied by market_apply_correction(),
// which refuses (STALE) if the record changed in between. Nothing is deleted; a card that
// comes off the feed is HELD with the reason, and a duplicate keeps its row and points at
// the card it repeats.
//
//   node scripts/market/corrections.mjs plan    <decisions.json>              # read-only: list what would change, flag drift
//   node scripts/market/corrections.mjs propose <decisions.json>              # write PROPOSED rows (no record changes)
//   node scripts/market/corrections.mjs approve <batch> --by "Name" [--only id,id]
//   node scripts/market/corrections.mjs apply   <batch>                       # apply APPROVED rows
//   node scripts/market/corrections.mjs report  <batch>                       # status of each row
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. Migration 285 must be applied first.
import process from 'node:process';
import { readFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';

const ITEM_FIELDS = new Set(['status', 'evidence_quote', 'original_url', 'publisher', 'duplicate_of', 'headline', 'summary',
  'why_it_matters', 'deal_type', 'amount_text', 'amount_usd', 'countries', 'technologies', 'parties', 'project_key', 'milestone']);

/** Turns the decisions file into correction rows. `current` maps item id → the record as it is now. */
export function correctionRows(decisions, current, companies = new Map()) {
  const rows = [], drift = [];
  const batch = decisions.batch;
  for (const card of decisions.cards) {
    const now = current.get(card.id);
    if (!now) { drift.push({ id: card.id, field: '*', note: 'record not found' }); continue; }
    // Apply the status change last, so a card is only taken off or merged after its other fields are right.
    const fields = Object.keys(card.changes).sort((a, b) => (a === 'status') - (b === 'status'));
    for (const field of fields) {
      if (!ITEM_FIELDS.has(field)) throw new Error(`Unsupported field ${field} on ${card.id}`);
      const oldValue = now[field] ?? null;
      const expected = card.old?.[field] ?? null;
      if (!same(oldValue, expected)) drift.push({ id: card.id, field, expected, now: oldValue });
      if (same(oldValue, card.changes[field])) continue;
      rows.push({ batch, target: 'ITEM', item_id: card.id, field, old_value: oldValue, new_value: card.changes[field] ?? null,
        reason: clip(card.reason, 400), evidence: card.evidence_quote ? clip(card.evidence_quote, 2000) : null,
        evidence_url: /^https:\/\//.test(card.evidence_url ?? '') ? card.evidence_url : null, proposed_by: 'market-audit-2026-12-28' });
    }
  }
  for (const change of decisions.company_changes ?? []) {
    const company = companies.get(change.company);
    if (!company) { drift.push({ id: change.company, field: change.field, note: 'company not found' }); continue; }
    const column = change.field === 'company_name' ? 'name' : 'status';
    if (company[column] !== change.from) drift.push({ id: change.company, field: change.field, expected: change.from, now: company[column] });
    rows.push({ batch, target: 'COMPANY', company_id: company.id, field: change.field, old_value: company[column], new_value: change.to,
      reason: clip(change.reason, 400), evidence: null, evidence_url: null, proposed_by: 'market-audit-2026-12-28' });
  }
  return { rows, drift };
}

/** A plain-text list of the corrections for a person to read before approving. */
export function correctionReport(decisions, rows) {
  const byCard = new Map();
  for (const row of rows.filter(r => r.target === 'ITEM')) byCard.set(row.item_id, [...(byCard.get(row.item_id) ?? []), row]);
  const lines = [`# Market corrections, batch ${decisions.batch}`, ''];
  const counts = {};
  for (const card of decisions.cards) counts[card.action] = (counts[card.action] ?? 0) + 1;
  lines.push(`${decisions.cards.length} published cards reviewed: ` + Object.entries(counts).map(([a, n]) => `${n} ${a.toLowerCase()}`).join(', ') + '.', '');
  for (const action of ['HOLD', 'MERGE', 'FIX', 'KEEP']) {
    const cards = decisions.cards.filter(c => c.action === action);
    if (!cards.length) continue;
    lines.push(`## ${action} (${cards.length})`, '');
    for (const card of cards) {
      lines.push(`### ${card.headline_now}`, `id ${card.id}`, '', card.reason, '');
      if (card.evidence_quote) lines.push(`> ${card.evidence_quote}`, '');
      if (card.evidence_url) lines.push(`Source: ${card.evidence_url}`, '');
      for (const row of byCard.get(card.id) ?? []) {
        if (row.field === 'evidence_quote') continue;
        lines.push(`- ${row.field}: ${show(row.old_value)} → ${show(row.new_value)}`);
      }
      lines.push('');
    }
  }
  const companyRows = rows.filter(r => r.target === 'COMPANY');
  if (companyRows.length) {
    lines.push('## Company profiles', '');
    for (const row of companyRows) lines.push(`- ${row.field}: ${show(row.old_value)} → ${show(row.new_value)}. ${row.reason}`);
  }
  return lines.join('\n') + '\n';
}

function same(a, b) { return JSON.stringify(normal(a)) === JSON.stringify(normal(b)); }
function normal(v) { return v === undefined ? null : typeof v === 'number' ? String(v) : v; }
function clip(text, n) { return String(text ?? '').slice(0, n); }
function show(v) { return v === null || v === undefined ? 'none' : Array.isArray(v) ? (v.length ? v.join(', ') : 'none') : String(v).length > 140 ? String(v).slice(0, 137) + '…' : String(v); }

async function main() {
  const [command, arg] = process.argv.slice(2);
  const flag = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])
    if (!process.env[name]?.trim()) { console.error(`Missing ${name}.`); process.exit(2); }
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  if (command === 'plan' || command === 'propose') {
    const decisions = JSON.parse(await readFile(arg, 'utf8'));
    const ids = decisions.cards.map(c => c.id);
    const { data: items, error } = await db.from('market_items').select(['id', ...ITEM_FIELDS].join(',')).in('id', ids);
    if (error) throw error;
    const slugs = (decisions.company_changes ?? []).map(c => c.company);
    const { data: companies, error: companyError } = slugs.length
      ? await db.from('market_companies').select('id,slug,name,status').in('slug', slugs) : { data: [] };
    if (companyError) throw companyError;
    const { rows, drift } = correctionRows(decisions, new Map(items.map(i => [i.id, i])), new Map(companies.map(c => [c.slug, c])));
    process.stdout.write(correctionReport(decisions, rows));
    if (drift.length) {
      console.error(`\n${drift.length} values differ from the snapshot the decisions were written against; those rows will be proposed against today's value:`);
      for (const d of drift) console.error(`  ${d.id} ${d.field}: ${d.note ?? `expected ${show(d.expected)}, now ${show(d.now)}`}`);
    }
    if (command === 'plan') return;
    const { count } = await db.from('market_corrections').select('id', { count: 'exact', head: true }).eq('batch', decisions.batch);
    if (count) { console.error(`Batch ${decisions.batch} already has ${count} rows; not proposing again.`); process.exit(1); }
    const { error: insertError } = await db.from('market_corrections').insert(rows);
    if (insertError) throw insertError;
    console.error(`Proposed ${rows.length} corrections in batch ${decisions.batch}. Nothing has changed on the feed.`);
  } else if (command === 'approve') {
    const by = flag('--by');
    if (!by || by.length < 2) { console.error('Say who approves with --by "Name".'); process.exit(2); }
    let query = db.from('market_corrections').update({ status: 'APPROVED', decided_by: by, decided_at: new Date().toISOString() })
      .eq('batch', arg).eq('status', 'PROPOSED');
    const only = flag('--only');
    if (only) query = query.in('id', only.split(','));
    const { data, error } = await query.select('id');
    if (error) throw error;
    console.log(`Approved ${data.length} corrections in batch ${arg}.`);
  } else if (command === 'apply') {
    const { data, error } = await db.from('market_corrections').select('id,item_id,company_id,field').eq('batch', arg).eq('status', 'APPROVED')
      .order('proposed_at').order('id');
    if (error) throw error;
    // Status rows last, so merges and take-downs happen after the card's other fields are corrected.
    data.sort((a, b) => (a.field === 'status') - (b.field === 'status'));
    const result = { APPLIED: 0, STALE: 0 };
    for (const row of data) {
      const { data: outcome, error: applyError } = await db.rpc('market_apply_correction', { p_id: row.id });
      if (applyError) { console.error(`Failed ${row.id} (${row.field}): ${applyError.message}`); process.exit(1); }
      result[outcome] = (result[outcome] ?? 0) + 1;
      if (outcome === 'STALE') console.error(`STALE ${row.item_id ?? row.company_id} ${row.field}: the record changed since this was proposed.`);
    }
    console.log(`Batch ${arg}: ${result.APPLIED} applied, ${result.STALE} stale.`);
  } else if (command === 'report') {
    const { data, error } = await db.from('market_corrections').select('status').eq('batch', arg);
    if (error) throw error;
    const counts = {};
    for (const r of data) counts[r.status] = (counts[r.status] ?? 0) + 1;
    console.log(`Batch ${arg}:`, counts);
  } else {
    console.error('Usage: corrections.mjs plan|propose <decisions.json> | approve <batch> --by "Name" | apply <batch> | report <batch>');
    process.exit(2);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
