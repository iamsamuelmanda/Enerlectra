import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const absent = (path) => assert.rejects(read(path), { code: 'ENOENT' }, `retired path must remain absent: ${path}`);

test('Enerlectra migration versions are unique and contiguous', async () => {
  const files = (await readdir(new URL('../supabase/v2/migrations/', import.meta.url)))
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const versions = files.map((file) => {
    const match = file.match(/^(\d{3})_.+\.sql$/);
    assert.ok(match, `migration filename lacks a three-digit version prefix: ${file}`);
    return Number(match[1]);
  });
  assert.equal(new Set(versions).size, versions.length, 'duplicate migration version detected');
  const contiguous = versions.every((version, index) => version === index + 1);
  // 202 is reserved by the unreleased `fix/customer-import-execution-recovery`
  // branch; the security branch uses 203 so the test project's recorded 202 is
  // never replayed under a different name.
  const reserved202 = versions.length === 202
    && versions[201] === 203
    && versions.slice(0, 201).every((version, index) => version === index + 1);
  assert.ok(contiguous || reserved202, 'migration versions must be contiguous with 202 optionally reserved');
});

test('active server composition root contains only canonical operational routes', async () => {
  const source = await read('../server/src/index.ts');
  for (const retired of [
    'stakingRoutes', 'ledgerRoutes', 'marketplaceRoutes', 'settlementRoutes',
    'settlementCron', 'matchingCron', 'payoutProcessorCron', 'pcuMinting',
    'clusterSettlementEngine', 'GET \/api\/clusters',
  ]) assert.equal(source.includes(retired), false, `legacy runtime reference remains: ${retired}`);
  assert.match(source, /SUPABASE_URL/);
  assert.match(source, /SUPABASE_ANON_KEY/);
  assert.match(source, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(source, /createCustomerOperationalIssuesRouter/);
  assert.match(source, /createActionsRouter/);
  assert.match(source, /createEllieRouter/);
});

test('retired non-ICP server routes, jobs, and economic services are physically absent', async () => {
  for (const path of [
    '../server/src/routes/clusters.ts',
    '../server/src/routes/contributions.ts',
    '../server/src/routes/distribution.ts',
    '../server/src/routes/distributionFinalize.ts',
    '../server/src/routes/ledger.ts',
    '../server/src/routes/marketplace.ts',
    '../server/src/routes/ownership.ts',
    '../server/src/routes/ownershipLedger.ts',
    '../server/src/routes/settlement.ts',
    '../server/src/routes/staking.ts',
    '../server/src/routes/lifecycle.ts',
    '../server/src/jobs/matchingCron.ts',
    '../server/src/jobs/payoutProcessorCron.ts',
    '../server/src/jobs/settlementCron.ts',
    '../server/src/services/clusterSettlementEngine.ts',
    '../server/src/services/contributionsSupabase.ts',
    '../server/src/services/distributionSupabase.ts',
    '../server/src/services/matchingEngine.ts',
    '../server/src/services/pcuMinting.ts',
    '../server/src/services/settlementStateSupabase.ts',
    '../server/src/services/settlementSupabase.ts',
    '../server/src/services/staking.ts',
    '../server/src/services/batchPayoutProcessor.ts',
  ]) await absent(path);
});

test('Ellie depends on canonical Core API and enforces evidence-backed learning', async () => {
  const source = await read('../server/src/routes/ellie.ts');
  assert.match(source, /import \{ askEllieStructured \} from 'enerlectra-core\/ai\/ellie\.js'/);
  assert.match(source, /import type \{ EllieOperationalDigest \} from 'enerlectra-core\/domain\/intelligence\/ellie-context\.js'/);
  assert.equal(source.includes('enerlectra-core/src/'), false);
  assert.match(source, /createTenantContextResolver/);
  assert.match(source, /buildCanonicalEllieContext/);
  assert.match(source, /record_ellie_feedback/);
  assert.match(source, /knowledge\.manage/);
  const learningMigration = await read('../supabase/v2/migrations/062_atomic_ellie_feedback_learning.sql');
  assert.match(learningMigration, /ELLIE_VERIFICATION_OUTCOME_EVIDENCE_REQUIRED/);
  assert.match(learningMigration, /idempotency_key/);
});

test('Core kernel does not register legacy PCU, cluster, token, or redemption handlers', async () => {
  const source = await read('../enerlectra-core/src/bootstrap/create-kernel.ts');
  for (const retired of [
    'ShowBalanceHandler', 'ShowHistoryHandler', 'StartRedemptionHandler',
    'GenerateTokenHandler', 'ProcessMeterReadingImageHandler',
    'TelegramSender', 'WhatsAppSender',
  ]) assert.equal(source.includes(retired), false, `legacy kernel registration remains: ${retired}`);
});

test('WhatsApp Business uses the canonical signed integration ingress, not the retired legacy endpoint', async () => {
  const source = await read('../server/src/index.ts');
  const ingress = await read('../server/src/routes/integrationIngress.ts');
  assert.match(source, /app\.use\('\/api\/integrations', createIntegrationIngressRouter\(supabase\)\)/);
  assert.match(ingress, /router\.post\('\/whatsapp\/webhook'/);
  assert.match(ingress, /x-hub-signature-256/);
  assert.equal(source.includes("app.post('/api/webhooks/whatsapp'"), false);
});

test('legacy command factory fails closed without actor and organization context', async () => {
  const source = await read('../enerlectra-core/src/core/translation/command-factory.ts');
  assert.match(source, /TRUSTED_TENANT_CONTEXT_REQUIRED/);
  assert.equal(source.includes("'default-org'"), false);
});

test('active client router exposes only the canonical operational entrypoints', async () => {
  const source = await read('../client/src/routes/router.tsx');
  for (const retired of [
    'ClusterDetailPage', 'LaunchClusterPage', 'EnergyWalletPage',
    'TradingPage', 'TransactionsPage', 'PilotDashboard',
    'SignUp', 'ForgotPassword', 'ResetPassword',
  ]) assert.equal(source.includes(retired), false, `legacy client route remains: ${retired}`);
  for (const expected of [
    "import { Navigate, Route, Routes } from 'react-router-dom';",
    "import SignIn, { AuthGate } from '@/pages/SignIn';",
    "import Workspace from '@/pages/Workspace';",
    '<Route path="/" element={<Navigate to="/workspace" replace />} />',
    '<Route path="/signin" element={<SignIn />} />',
    '<Route path="/onboarding" element={<AuthGate><Onboarding /></AuthGate>} />',
    '<Route path="/workspace/*" element={<AuthGate><Workspace /></AuthGate>} />',
  ]) assert.ok(source.includes(expected), `canonical route contract missing: ${expected}`);
  assert.equal(source.includes('import Home from'), false);

  const googleSignIn = await read('../client/src/features/auth/components/GoogleSignIn.tsx');
  assert.match(googleSignIn, /redirectTo: window\.location\.origin \+ \(visitProviderReturnPath\(visitReturnTo\) \?\? '\/workspace'\)/);

  const signIn = await read('../client/src/pages/SignIn.tsx');
  assert.match(signIn, /const returnTo = params\.get\('redirect'\)/);
  assert.match(signIn, /const safeReturnTo = returnTo && returnTo\.startsWith\('\/'\) && !returnTo\.startsWith\('\/\/'\) \? returnTo : '\/workspace'/);
  assert.match(signIn, /if \(user && !reauth\) return <Navigate to=\{safeReturnTo\} replace \/>/);
});

test('Core Ellie worker fails closed without canonical tenant context', async () => {
  const worker = await read('../enerlectra-core/src/domain/intelligence/workers/ellie-worker.ts');
  assert.match(worker, /CANONICAL_ELLIE_CONTEXT_REQUIRED/);
  assert.doesNotMatch(worker, /captureMessageContext|Legacy Adapter Context|transactionHistory|systemAlerts/);
  await absent('../enerlectra-core/src/domain/intelligence/workers/context-builder.ts');

  const service = await read('../enerlectra-core/src/domain/intelligence/intelligence-service.ts');
  assert.doesNotMatch(service, /senderPhone/);
  assert.match(service, /this\.ellieWorker\.execute\(userText, context\)/);
});

test('V2 landing does not link users into the legacy authentication client', async () => {
  const source = await read('../client/src/pages/Home.tsx');
  assert.equal(source.includes('Legacy sign-in'), false);
  assert.equal(source.includes('LegacySignIn'), false);
});

test('legacy WhatsApp handler remains inert until canonical channel identity exists', async () => {
  const source = await read('../enerlectra-core/src/adapters/whatsapp/webhook-handler.ts');
  for (const retired of [
    'communication_messages', 'resolveWhatsAppUserId',
    'processIncomingMessage', 'default-org',
  ]) assert.equal(source.includes(retired), false, `unsafe WhatsApp dependency remains: ${retired}`);
  assert.match(source, /WHATSAPP_V2_IDENTITY_ADAPTER_NOT_CONFIGURED/);
});


test('Telegram bot runtime and legacy channel adapters are absent from Enerlectra', async () => {
  for (const path of [
    '../integrations/telegram-bot/package.json',
    '../integrations/enerlectra-bot/package.json',
    '../enerlectra-core/src/adapters/telegram/telegram-adapter.ts',
    '../enerlectra-core/src/adapters/telegram/telegram-sender.ts',
    '../enerlectra-core/src/core/services/resolve-user.ts',
    '../enerlectra-core/src/core/services/pcuMinting.ts',
    '../enerlectra-core/src/core/services/pcuTransfer.ts',
    '../enerlectra-core/src/core/services/cluster.service.ts',
    '../enerlectra-core/src/core/handlers/handlers/commands/clusters.handler.ts',
  ]) await absent(path);

  const rootPackage = JSON.parse(await read('../package.json'));
  const corePackage = JSON.parse(await read('../enerlectra-core/package.json'));
  assert.equal(rootPackage.dependencies?.telegraf, undefined);
  assert.equal(rootPackage.devDependencies?.telegraf, undefined);
  assert.equal(corePackage.dependencies?.telegraf, undefined);
  assert.equal(corePackage.devDependencies?.telegraf, undefined);

  const coreEntry = await read('../enerlectra-core/src/index.ts');
  for (const retired of [
    'resolveUserId', 'resolveCluster', 'getUserBalance', 'getUserClusters',
    'WithdrawalWorkflow', 'LedgerService', 'ContributionRepository',
    'SettlementRepository', 'ClusterRepository',
  ]) assert.equal(coreEntry.includes(retired), false, `legacy Core export remains: ${retired}`);

  const workflow = await read('../enerlectra-core/src/core/workflow/workflow-engine.ts');
  const mapper = await read('../enerlectra-core/src/core/translation/result-mapper.ts');
  for (const retired of ['PCU', 'REDEMPTION', 'SHOW_BALANCE', 'SHOW_HISTORY', 'GENERATE_TOKEN', 'Telegram']) {
    assert.equal(workflow.includes(retired), false, `legacy workflow concept remains: ${retired}`);
    assert.equal(mapper.includes(retired), false, `legacy result mapping remains: ${retired}`);
  }
});


test('Core event persistence is injected and cannot bypass the trusted server boundary', async () => {
  const store = await read('../enerlectra-core/src/core/eventing/event-store.ts');
  const publisher = await read('../enerlectra-core/src/core/eventing/event-publisher.ts');
  assert.match(store, /export interface EventStore/);
  assert.doesNotMatch(store, /createClient|SUPABASE_SERVICE_KEY|SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(publisher, /constructor\([\s\S]*EventStore/);
  assert.match(publisher, /TRUSTED_EVENT_CONTEXT_REQUIRED/);
  assert.doesNotMatch(publisher, /static async publish/);
});

test('startup diagnostics probe the canonical organization boundary, not retired economic tables', async () => {
  const source = await read('../server/src/utils/startup-validation.ts');
  assert.match(source, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(source, /from\('organizations'\)/);
  assert.doesNotMatch(source, /pcu_balances|cluster_id|settlement|staking/i);
});

test('obsolete prototype deployment, blockchain, DynamoDB and backup artifacts are absent', async () => {
  for (const path of [
    '../scripts/balance.js',
    '../scripts/deploy.js',
    '../scripts/deploy.sh',
    '../scripts/deploy_phase1.cjs',
    '../scripts/dynamodb_schema.json',
    '../scripts/fundAccount.js',
    '../server.js',
    '../check-deployment-status.js',
    '../data/magic_links.json',
    '../data/otp_codes.json',
    '../data/qr_tokens.json',
    '../data/sessions.json',
    '../data/users.json',
    '../store/audit-log.json',
    '../server-esm.js',
    '../server-final.js',
    '../server-fixed.js',
    '../server-simple.js',
    '../fix-errors.ps1',
    '../fix-imports.js',
    '../fixed-test.ps1',
    '../start-server.bat',
    '../test-connection.js',
    '../test-crud.ps1',
    '../test-import.ts',
    '../test-production.js',
    '../test-security.js',
    '../test-system.ps1',
    '../test-type-import.ts',
    '../test-ussd.ps1',
    '../public/index.html',
    '../package.json.backup',
    '../test/api-tests.js',
    '../test-database-security-simple.js',
    '../test-database-security.js',
    '../test-security-simple.js',
    '../start-fixed.js',
    '../start-with-dns-fix.bat',
    '../patch-server.js',
    '../fix-debug-users.js',
    '../enerlectra-tests.ps1',
    '../run-tests.bat',
    '../scripts/seed_data_script.js',
    '../scripts/fix-dist-imports.cjs',
    '../scripts/fix-double-js.js',
    '../scripts/fix-imports.js',
    '../enerlectra-core/scripts/seed-kabwe.js',
    '../server/src/index.update.txt',
    '../server/src/admin/index.html',
    '../server/src/admin/backup.html',
    '../server/src/admin/backup.html2',
    '../server/src/admin/backup.html3',
  ]) await absent(path);
});

test('retired prototype setup and deployment guidance is absent', async () => {
  for (const path of [
    '../setup-free-production.js',
    '../start-dev.js',
    '../deploy/production.yml',
    '../BLOCKCHAIN_HYBRID_SYSTEM.md',
    '../DOWNLOAD_PACKAGE.md',
    '../EXPORT_INSTRUCTIONS.md',
    '../GITHUB_SETUP.md',
  ]) await absent(path);
});
