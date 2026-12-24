import test from 'node:test';
import assert from 'node:assert/strict';
import { runEllieModelProbe, sampleWorkspaceContext, PROBE_QUESTIONS, DEFAULT_PROBE_MODEL } from '../server/src/services/ellieModelProbe.ts';
import { ellieInferenceEnv, inferenceEnvFor, resetEllieInferenceEnvCache } from '../server/src/services/ellieModelSetting.ts';

const db = (recent = [], inserts = []) => ({
  inserts,
  from(table) {
    const q = { _t: table, select() { return q; }, eq() { return q; }, gte() { return q; }, limit() { return Promise.resolve({ data: recent, error: null }); },
      insert(row) { inserts.push({ table, row }); return Promise.resolve({ error: null }); } };
    return q;
  },
});
const creds = { CF_ACCOUNT_ID: 'acct', CF_API_TOKEN: 'token', PLATFORM_ELLIE_INFERENCE_PROVIDER: 'huggingface', PLATFORM_ELLIE_COUNCIL_ENABLED: 'true' };

test('the probe asks Ellie\'s real questions on Cloudflare without touching the live setting', async () => {
  const seen = []; let clock = 1000;
  const d = db();
  const result = await runEllieModelProbe(d, { env: creds, now: () => clock, ask: async (question, context, ops, options) => {
    seen.push({ question, env: options.env, context });
    clock += 900;
    if (question === 'Hello') throw new Error('Inference provider "cloudflare" returned HTTP 403: Authentication error Bearer abc123');
    return { summary: 'Collections fell 78%.', rationale: 'Call Kabwe Farms first.' };
  } });
  assert.equal(result.ran, true);
  assert.deepEqual(seen.map(s => s.question), PROBE_QUESTIONS.map(([, q]) => q));
  for (const s of seen) {
    assert.equal(s.env.PLATFORM_ELLIE_INFERENCE_PROVIDER, 'cloudflare');
    assert.equal(s.env.PLATFORM_ELLIE_CLOUDFLARE_MODEL, DEFAULT_PROBE_MODEL);
    assert.equal(s.env.PLATFORM_ELLIE_COUNCIL_ENABLED, 'false');
  }
  assert.equal(creds.PLATFORM_ELLIE_INFERENCE_PROVIDER, 'huggingface', 'the live environment is untouched');
  const rows = d.inserts.map(i => i.row);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].ok, false); assert.equal(rows[0].error_kind, 'request_failed'); assert.match(rows[0].error_detail, /Bearer \[redacted\]/);
  assert.ok(rows.slice(1).every(r => r.ok && r.latency_ms === 900 && r.answer_sample.includes('Kabwe Farms')));
  assert.ok(new Set(rows.map(r => r.probe_run)).size === 1);
  assert.ok(sampleWorkspaceContext().length > 2500, 'a realistic context size');
});

test('the probe needs credentials, can be switched off and does not repeat within six hours', async () => {
  const never = async () => { throw new Error('must not ask'); };
  assert.equal((await runEllieModelProbe(db(), { env: {}, ask: never })).ran, false);
  assert.equal((await runEllieModelProbe(db(), { env: { ...creds, ELLIE_MODEL_PROBE_DISABLED: 'true' }, ask: never })).ran, false);
  assert.equal((await runEllieModelProbe(db([{ created_at: 'recent' }]), { env: creds, ask: never })).ran, false);
});

test('the stored platform setting chooses Ellie\'s model only when enabled', async () => {
  const row = data => ({ from() { const q = { select() { return q; }, eq() { return q; }, maybeSingle: async () => ({ data, error: null }) }; return q; } });
  resetEllieInferenceEnvCache();
  assert.equal(await ellieInferenceEnv(row({ enabled: false, provider: 'cloudflare', model: 'm' }), 0), undefined);
  resetEllieInferenceEnvCache();
  const env = await ellieInferenceEnv(row({ enabled: true, provider: 'cloudflare', model: '@cf/x' }), 0);
  assert.equal(env.PLATFORM_ELLIE_INFERENCE_PROVIDER, 'cloudflare'); assert.equal(env.PLATFORM_ELLIE_CLOUDFLARE_MODEL, '@cf/x');
  assert.equal(inferenceEnvFor('groq', 'openai/gpt-oss-20b', {}).PLATFORM_ELLIE_MODEL, 'openai/gpt-oss-20b');
  resetEllieInferenceEnvCache();
  assert.equal(await ellieInferenceEnv({ from() { throw new Error('down'); } }, 0), undefined, 'a database problem falls back to the environment');
  resetEllieInferenceEnvCache();
});
