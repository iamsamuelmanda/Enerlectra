import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { askEllieStructured } from 'enerlectra-core/ai/ellie.js';
import { classifyEllieProviderError } from './ellieProviderErrors.js';
import { inferenceEnvFor } from './ellieModelSetting.js';

// Measures how fast and how reliably a candidate model answers Ellie's real instructions
// on a sample workspace, using the server's own credentials (migration 248). It never
// changes the live model. Results go to ellie_model_probes.

export const DEFAULT_PROBE_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export const PROBE_QUESTIONS: ReadonlyArray<[string, string]> = [
  ['greeting', 'Hello'],
  ['performance', 'How is the business doing this month, and what should we do first?'],
  ['collections', 'Which customers owe us money and who should we call today?'],
  ['equipment', 'Why does the inverter at Kabwe pump house keep failing, and what should we do about it?'],
];

/** A realistic, synthetic workspace of the size Ellie normally receives. No real customer data. */
export function sampleWorkspaceContext(): string {
  const customers = ['Kabwe Farms', 'Chanda Stores', 'Mwila Lodge', 'Banda Clinic', 'Phiri Poultry', 'Lusaka Grain Mill', 'Mumba School', 'Tembo Hardware']
    .map((name, index) => ({ id: crypto.randomUUID(), name, phone: '+26097' + String(1000000 + index), status: 'ACTIVE' }));
  const site = { id: crypto.randomUUID(), name: 'Kabwe pump house', customerId: customers[0].id };
  return JSON.stringify({
    organizationProfile: { name: 'Sample Solar Ltd', businessModels: ['SOLAR_INSTALLER', 'PAYGO_PROVIDER'], capabilities: ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'FIELD_SERVICE', 'CUSTOMER_SUPPORT', 'WARRANTY', 'COLLECTIONS', 'STOCK', 'PAYGO', 'SALES', 'MONITORING'] },
    customers, sites: [site],
    assets: [{ id: crypto.randomUUID(), siteId: site.id, assetType: 'Inverter', manufacturer: 'Growatt', model: 'SPF 5000', serialNumber: 'INV-001' }],
    situations: [{ id: crypto.randomUUID(), title: 'Inverter at Kabwe pump house tripping', severity: 'HIGH', status: 'OPEN', openedAt: new Date(Date.now() - 3 * 864e5).toISOString() }],
    workItems: Array.from({ length: 6 }, (_, index) => ({ id: crypto.randomUUID(), title: ['Battery check', 'Install 3 kW system', 'Replace charge controller', 'Site survey', 'Warranty swap', 'Collect payment'][index], status: index % 2 ? 'OPEN' : 'IN_PROGRESS', dueAt: new Date(Date.now() + (index - 2) * 864e5).toISOString() })),
    memories: [
      { statement: 'Equipment Inverter Growatt SPF 5000 (serial INV-001) at Kabwe pump house has had 6 problems in the last 90 days (5 alerts, 1 support cases, 0 warranty claims).', confidence: 0.95 },
      { statement: 'Kabwe Farms has 2 overdue payments totalling 2,500.00 ZMW; the oldest was due on 25 Nov 2026.', confidence: 0.65 },
      { statement: 'Chanda Stores usually pays late: 3 of the last 3 paid amounts arrived after the due date, on average 12 days late.', confidence: 0.75 },
    ],
    businessPulse: { window: 'last 30 days against the 30 days before', measures: [
      { area: 'COLLECTIONS', key: 'collected', label: 'Money collected', kind: 'MONEY', current: 2000, previous: 9000, change: -78, status: 'WORSE' },
      { area: 'COLLECTIONS', key: 'overdue_amount', label: 'Money overdue', kind: 'MONEY', current: 6000, previous: 1000, change: 500, status: 'WORSE' },
      { area: 'CUSTOMER_SUPPORT', key: 'cases_opened', label: 'Support cases opened', kind: 'FLOW', current: 5, previous: 1, change: 400, status: 'WORSE' },
      { area: 'FIELD_SERVICE', key: 'visits_done', label: 'Field visits completed', kind: 'FLOW', current: 9, previous: 7, change: 29, status: 'BETTER' },
    ] },
    ellieProposals: [
      { title: 'Recurring faults on INV-001', next_action: 'Schedule a preventive maintenance visit and find the root cause before the next failure.', severity: 'HIGH', capability_key: 'MAINTENANCE' },
      { title: 'Money collected is getting worse', next_action: 'Check which customers have stopped paying and follow up the largest balances first.', severity: 'MEDIUM', capability_key: 'COLLECTIONS' },
    ],
  });
}

type Ask = typeof askEllieStructured;

export async function runEllieModelProbe(serviceDb: SupabaseClient, options: {
  provider?: string; model?: string; ask?: Ask; env?: NodeJS.ProcessEnv; minHoursBetween?: number; now?: () => number;
} = {}): Promise<{ ran: boolean; results: Array<{ question: string; ok: boolean; latencyMs: number }> }> {
  const env = options.env ?? process.env;
  if (env.ELLIE_MODEL_PROBE_DISABLED === 'true') return { ran: false, results: [] };
  const provider = options.provider ?? 'cloudflare';
  const model = options.model ?? (env.PLATFORM_ELLIE_PROBE_MODEL?.trim() || DEFAULT_PROBE_MODEL);
  if (provider === 'cloudflare' && !(env.CF_ACCOUNT_ID?.trim() && env.CF_API_TOKEN?.trim())) return { ran: false, results: [] };
  const hours = options.minHoursBetween ?? 6;
  const { data: recent } = await serviceDb.from('ellie_model_probes').select('created_at').eq('provider', provider).eq('model', model)
    .gte('created_at', new Date((options.now ?? Date.now)() - hours * 3600_000).toISOString()).limit(1);
  if (recent && recent.length) return { ran: false, results: [] };

  const ask = options.ask ?? askEllieStructured;
  const probeEnv = { ...inferenceEnvFor(provider, model, env), PLATFORM_ELLIE_COUNCIL_ENABLED: 'false' };
  const probeRun = crypto.randomUUID();
  const context = sampleWorkspaceContext();
  const results: Array<{ question: string; ok: boolean; latencyMs: number }> = [];
  for (const [key, question] of PROBE_QUESTIONS) {
    const started = (options.now ?? Date.now)();
    let row: Record<string, unknown>;
    try {
      const answer = await ask(question, context, undefined, { env: probeEnv });
      const text = `${answer.summary ?? ''}\n${answer.rationale ?? ''}`.trim();
      row = { ok: text.length > 0, answer_chars: text.length, answer_sample: text.slice(0, 600) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      row = { ok: false, error_kind: classifyEllieProviderError(error), error_detail: message.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 300) };
    }
    const latencyMs = Math.max(0, Math.round((options.now ?? Date.now)() - started));
    results.push({ question: key, ok: Boolean(row.ok), latencyMs });
    await serviceDb.from('ellie_model_probes').insert({ probe_run: probeRun, provider, model, question_key: key, latency_ms: latencyMs, ...row });
  }
  return { ran: true, results };
}

/** Runs once two minutes after start, then every six hours while the probe is enabled. */
export function startEllieModelProbe(serviceDb: SupabaseClient, onError: (error: unknown) => void) {
  const tick = () => { void runEllieModelProbe(serviceDb).catch(onError); };
  const first = setTimeout(tick, 120_000);
  const timer = setInterval(tick, 6 * 3600_000);
  return () => { clearTimeout(first); clearInterval(timer); };
}
