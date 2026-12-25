import test from 'node:test';
import assert from 'node:assert/strict';
import { startAdaptivePoller } from '../server/src/services/adaptivePoller.ts';
import { onWorkSignal, signalWork, requestMaySignalWork } from '../server/src/services/workSignal.ts';
import { startAgentWorker } from '../server/src/services/agentRuntimeWorker.ts';
import { startIntegrationEventWorker } from '../server/src/services/integrationEventWorker.ts';
import { startWebhookRelayDrain } from '../server/src/services/webhookRelayDrain.ts';
import { announce, handle } from '../workers/webhook-relay/worker.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function recordingDb() {
  const calls = [];
  return {
    calls,
    count: (name) => calls.filter((call) => call === name).length,
    rpc: async (name) => { calls.push(name); return { data: name.startsWith('materialize_') ? 0 : [], error: null }; },
    from: () => { throw new Error('no table reads expected'); },
  };
}

test('an idle poller backs off to its idle gap, and a wake-up looks at once', async () => {
  let runs = 0;
  const poller = startAdaptivePoller({ activeMs: 20, idleMaxMs: 160, activeWindowMs: 0, run: async () => { runs++; return 0; } });
  await sleep(700);
  // 0, 20?, 40, 80, 160, 160 ... -> well under the 35 runs a fixed 20 ms timer would make.
  const idleRuns = runs;
  assert.ok(idleRuns >= 4 && idleRuns <= 9, 'idle runs: ' + idleRuns);
  poller.wake();
  await sleep(15);
  assert.equal(runs, idleRuns + 1, 'a wake-up runs straight away');
  await poller.stop();
});

test('a poller that keeps finding work stays at its active pace', async () => {
  let runs = 0;
  const poller = startAdaptivePoller({ activeMs: 20, idleMaxMs: 1000, activeWindowMs: 0, run: async () => { runs++; return 1; } });
  await sleep(230);
  assert.ok(runs >= 8, 'active runs: ' + runs);
  await poller.stop();
});

test('wake-ups arriving together cost one run, and runs never overlap', async () => {
  let running = 0, overlaps = 0, runs = 0;
  const poller = startAdaptivePoller({ activeMs: 1000, idleMaxMs: 1000, minWakeGapMs: 50, runAtStart: false,
    run: async () => { running++; if (running > 1) overlaps++; runs++; await sleep(10); running--; return 0; } });
  for (let i = 0; i < 20; i++) poller.wake();
  await sleep(40);
  assert.equal(runs, 1);
  assert.equal(overlaps, 0);
  await poller.stop();
});

test('only writes to the API raise the work signal', () => {
  assert.equal(requestMaySignalWork('POST', '/api/agent-approvals/abc/decision'), true);
  assert.equal(requestMaySignalWork('POST', '/api/integrations/whatsapp/webhook'), true);
  assert.equal(requestMaySignalWork('PATCH', '/api/resources/customers/1'), true);
  assert.equal(requestMaySignalWork('GET', '/api/health'), false);
  assert.equal(requestMaySignalWork('HEAD', '/'), false);
  assert.equal(requestMaySignalWork('GET', '/api/public/market/opportunities'), false);
  assert.equal(requestMaySignalWork('POST', '/api/integrations/relay/nudge'), false);
  assert.equal(requestMaySignalWork('POST', '/assets/index.js'), false);
});

test('the agent worker stops asking every 5 seconds once idle, and a work signal brings it straight back', async () => {
  const db = recordingDb();
  const listeners = new Set();
  const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
  const stop = startAgentWorker(db, {
    pollIntervalMs: 20, idlePollIntervalMs: 160, activeWindowMs: 0, minuteMaterializerIntervalMs: 400, dailyMaterializerIntervalMs: 4000, subscribe,
  });
  await sleep(150);
  const before = db.count('claim_agent_runs');
  await sleep(600);
  const idleClaims = db.count('claim_agent_runs') - before;
  // The original loop would have made 30 claims in 600 ms at a 20 ms pace.
  assert.ok(idleClaims <= 12, 'idle claims in 600 ms: ' + idleClaims);
  assert.ok(db.count('materialize_due_agent_schedules') <= 3, 'minute materializers keep their own pace');
  assert.equal(db.count('materialize_due_agent_schedules'), db.count('materialize_due_operational_signals'));
  const claimsBeforeSignal = db.count('claim_agent_runs');
  for (const listener of listeners) listener('POST /api/agent-approvals/x/decision');
  await sleep(15);
  assert.equal(db.count('claim_agent_runs'), claimsBeforeSignal + 1, 'a signal claims at once');
  await stop();
  assert.equal(listeners.size, 0, 'stopping unsubscribes');
});

test('the agent worker still processes every materializer in a full batch', async () => {
  const { runAgentWorkerBatch } = await import('../server/src/services/agentRuntimeWorker.ts');
  const saved = { ...process.env };
  Object.assign(process.env, {
    ELLIE_NOTIFICATIONS_ENABLED: 'true', CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED: 'true', WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED: 'true',
    MONITORING_ALERT_NOTIFICATIONS_ENABLED: 'true', PORTFOLIO_SCHEDULED_DELIVERY_ENABLED: 'true', COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED: 'true',
  });
  try {
    const db = recordingDb();
    await runAgentWorkerBatch(db, {}, { limit: 2 });
    assert.deepEqual(db.calls, [
      'materialize_due_operational_signals', 'materialize_contract_deadline_notifications', 'materialize_due_agent_schedules',
      'materialize_warranty_expiry_notifications', 'materialize_monitoring_alert_notifications', 'due_portfolio_report_schedules',
      'materialize_collection_overdue_notifications', 'claim_agent_wakeups', 'claim_agent_runs',
    ]);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

test('integration events: idle backoff, and processed events wake the agent worker', async () => {
  let events = [{ id: 'e1' }];
  const db = { rpc: async (name) => {
    if (name === 'claim_integration_events') { const batch = events; events = []; return { data: batch, error: null }; }
    return { data: null, error: null };
  } };
  const signals = [];
  const stopListening = onWorkSignal((reason) => signals.push(reason));
  let claims = 0;
  const counting = { ...db, rpc: async (name, args) => { if (name === 'claim_integration_events') claims++; return db.rpc(name, args); } };
  const stop = startIntegrationEventWorker(counting, { pollIntervalMs: 250, idlePollIntervalMs: 250, subscribe: () => () => undefined, onError: () => undefined });
  await sleep(100);
  assert.ok(signals.includes('integration-events'), 'a processed event signals the agent worker');
  await stop();
  stopListening();
  assert.ok(claims >= 1);
});

test('the relay drain keeps its 10-second check until the relay announces, then waits a minute between checks', async () => {
  let claims = 0;
  const db = { rpc: async (name) => { if (name === 'claim_relayed_webhooks') claims++; return { data: [], error: null }; } };
  const drain = startWebhookRelayDrain(db, 'http://127.0.0.1:1', () => undefined, {}, { checkMs: 20, announcedCheckMs: 400, activeWindowMs: 0, minWakeGapMs: 0 });
  await sleep(215);
  const unannounced = claims;
  assert.ok(unannounced >= 8, 'unannounced checks: ' + unannounced);
  drain.nudge();
  await sleep(5);
  const afterNudge = claims;
  assert.equal(afterNudge, unannounced + 1, 'an announcement drains at once');
  await sleep(1300);
  assert.ok(claims - afterNudge <= 8, 'announced checks back off: ' + (claims - afterNudge));
  await drain.stop();
});

test('the relay announces a stored notification only when configured', async () => {
  assert.equal(announce({}), null);
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return new Response('"STORED"', { status: 200 }); };
  await announce({ NUDGE_URL: 'https://api.example/api/integrations/relay/nudge', NUDGE_SECRET: 's3cret' }, fetchImpl);
  assert.equal(calls[0].url, 'https://api.example/api/integrations/relay/nudge');
  assert.equal(calls[0].init.headers['x-relay-nudge'], 's3cret');
  const failing = async () => { throw new Error('down'); };
  assert.equal(await announce({ NUDGE_URL: 'https://x', NUDGE_SECRET: 's' }, failing), undefined, 'a failed announcement is swallowed');
});

test('a stored Lenco notification is answered OK and announced', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    if (url.endsWith('/rpc/relay_webhook')) return new Response('"STORED"', { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(null, { status: 202 });
  };
  const env = { SUPABASE_URL: 'https://db.example', SUPABASE_ANON_KEY: 'anon', RELAY_SECRET: 'r', NUDGE_URL: 'https://api.example/api/integrations/relay/nudge', NUDGE_SECRET: 'n' };
  const waited = [];
  const request = new Request('https://relay.example/api/integrations/mobile-money/lenco', { method: 'POST', body: '{}', headers: { 'x-lenco-signature': 'sig', 'content-type': 'application/json' } });
  const response = await handle(request, env, fetchImpl, { waitUntil: (promise) => waited.push(promise) });
  assert.equal(response.status, 200);
  await Promise.all(waited);
  assert.deepEqual(calls, ['https://db.example/rest/v1/rpc/relay_webhook', 'https://api.example/api/integrations/relay/nudge']);
});

test('the work signal survives a failing listener', () => {
  const seen = [];
  const a = onWorkSignal(() => { throw new Error('boom'); });
  const b = onWorkSignal((reason) => seen.push(reason));
  signalWork('POST /api/x');
  a(); b();
  assert.deepEqual(seen, ['POST /api/x']);
});
