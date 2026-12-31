// Enerlectra production backend — canonical runtime composition root.

import 'dotenv/config';
import { drainHttpServer } from './services/drainHttpServer.js';
import express from 'express';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { rateLimitKey } from './services/rateLimitKey.js';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { boundedFetch } from './platform/supabase/bounded-fetch.js';
import crypto from 'node:crypto';
import prometheus from 'prom-client';
import pino from 'pino';
import { posthog } from './services/posthog.js';
import { setupExpressRequestContext, setupExpressErrorHandler } from 'posthog-node';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import { createCustomerOperationalIssuesRouter } from './routes/customerOperationalIssues.js';
import { createActionsRouter } from './routes/actions.js';
import { createVerificationsRouter } from './routes/verifications.js';
import { createOperationsRouter } from './routes/operations.js';
import { createOrganizationContextRouter } from './routes/organizationContext.js';
import { createOrganizationMembersRouter } from './routes/organizationMembers.js';
import { createOrganizationTeamsRouter } from './routes/organizationTeams.js';
import { createOrganizationWorkRoutingRouter } from './routes/organizationWorkRouting.js';
import { createOrganizationAuditRouter } from './routes/organizationAudit.js';
import { createOrganizationSecurityRouter } from './routes/organizationSecurity.js';
import { createOrganizationBillingRouter } from './routes/organizationBilling.js';
import { createResourcesRouter } from './routes/resources.js';
import { createEvidenceDocumentsRouter } from './routes/evidenceDocuments.js';
import { createGoogleCalendarRouter } from './routes/googleCalendar.js';
import { createMicrosoft365Router } from './routes/microsoft365.js';
import { createCommunicationHistoryRouter } from './routes/communicationHistory.js';
import { createMessageSupportLinksRouter } from './routes/messageSupportLinks.js';
import { createWhatsAppSupportCasesRouter } from './routes/whatsappSupportCases.js';
import { createMessageSupportRoutingRouter } from './routes/messageSupportRouting.js';
import { createAgreementRelationshipsRouter } from './routes/agreementRelationships.js';
import { createPartyRelationshipsRouter } from './routes/partyRelationships.js';
import { createEllieRouter } from './routes/ellie.js';
import { createEllieTranscriptionRouter } from './routes/ellieTranscription.js';
import { phoneAlertsAfterSaving } from './services/visitAlerts.js';
import { createEllieNotificationsRouter } from './routes/ellieNotifications.js';
import { startEllieOperationalLearning } from './services/ellieOperationalLearning.js';
import { startEllieModelProbe } from './services/ellieModelProbe.js';
import { startMarketFollow } from './services/marketFollow.js';
import { createDemoRequestRouter } from './routes/demoRequest.js';
import {createRatePolicies} from './services/ratePolicies.js';
import type {CounterNamespace} from './services/durableRateStore.js';
import { createPublicMarketFollowRouter } from './routes/publicMarketFollow.js';
import { startMarketDealFeed } from './services/marketDealFeed.js';
import { startPaygoTokenWatch } from './services/paygoTokenWatch.js';
import { startWebhookRelayDrain } from './services/webhookRelayDrain.js';
import { requestMaySignalWork, signalWork } from './services/workSignal.js';
import { createPublicMarketRouter } from './routes/publicMarket.js';
import { createPublicMarketCompanyRouter } from './routes/publicMarketCompanies.js';
import { createPublicMarketSourcingRouter } from './routes/publicMarketSourcing.js';
import { startMarketSourcingWorker, supabaseRequestFlowStore } from './services/marketSourcingRequests.js';
import { sourcingTick } from './services/marketSourcingWork.js';
import { createOnboardingRouter } from './routes/onboarding.js';
import { createIntegrationIngressRouter } from './routes/integrationIngress.js';
import { createEquipmentConnectionsRouter } from './routes/equipmentConnections.js';
import { EQUIPMENT_ADAPTERS, equipmentCheckerEnabled } from './services/equipment/index.js';
import { startEquipmentChecker } from './services/equipment/checker.js';
import { createIntegrationConnectionsRouter } from './routes/integrationConnections.js';
import { createConnectedAppsRouter } from './routes/connectedApps.js';
import { createPawapayConnectionsRouter } from './routes/pawapayConnections.js';
import { startPaymentWatch } from './services/providerPayments.js';
import { createPawapayIngressRouter } from './routes/pawapayIngress.js';
import { createMarketSourcingIngressRouter } from './routes/marketSourcingIngress.js';
import { createMarketDemandIngressRouter } from './routes/marketDemandIngress.js';
import { publicDemandPdf } from './services/marketDemandPdf.js';
import { demandTick, safeFetchText, startMarketDemandWorker, supabaseDemandStore } from './services/marketDemandWork.js';
import { portalTick, supabasePortalStore } from './services/marketPortalNotices.js';
import { demandConfig, resendDemandSender } from './services/marketDemandIntro.js';
import { createWorkspaceCapabilitiesRouter } from './routes/workspaceCapabilities.js';
import { createWorkspaceRecordSearchRouter } from './routes/workspaceRecordSearch.js';
import { createCollectionsRouter } from './routes/collections.js';
import { createCustomerSmsRouter } from './routes/customerSms.js';
import { createCustomerMessagesRouter } from './routes/customerMessages.js';
import { createStockRouter } from './routes/stock.js';
import { createPaygoRouter } from './routes/paygo.js';
import { createSalesRouter } from './routes/sales.js';
import {createProjectFundingRouter} from './routes/projectFunding.js';
import { createPublicCustomerStatusRouter } from './routes/publicCustomerStatus.js';
import { createPublicQuoteReviewRouter } from './routes/publicQuoteReview.js';
import { createCapabilityOperationsRouter } from './routes/capabilityOperations.js';
import { processPendingIntegrationIdentityJobs } from './services/integrationIdentityResolutionWorker.js';
import { createAgentApprovalsRouter } from './routes/agentApprovals.js';
import { createAgentRuntimeRouter } from './routes/agentRuntime.js';
import { createAgentEventTriggersRouter } from './routes/agentEventTriggers.js';
import { createAgentScheduleTriggersRouter } from './routes/agentScheduleTriggers.js';
import { createAgentStepHandlers, startAgentWorker } from './services/agentRuntimeWorker.js';
import { createEllieActionAdapters } from './services/agentActionAdapters.js';
import { startGmailSyncWorker } from './services/gmailSyncScheduler.js';
import { startIntegrationEventWorker } from './services/integrationEventWorker.js';
import { runCloudflareProductionProbe } from './services/cloudflareInferenceProbe.js';

export function startServer(options: {workerMode?:boolean; rateNamespace?:CounterNamespace} = {}) {
const workerMode=options.workerMode===true, namespace=options.rateNamespace;
if(workerMode&&!namespace)throw Error('DURABLE_RATE_LIMIT_BINDING_REQUIRED');
const app = express();
// Render terminates TLS and forwards requests through one trusted proxy hop.
// Trust only that hop so req.ip is derived safely for express-rate-limit.
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT || 4000);
const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
const isProduction = process.env.NODE_ENV === 'production';

// Browser origins allowed to call the API directly. The primary frontend is
// served through a same-origin Vercel rewrite, so normal traffic does not need
// CORS; this allowlist exists for direct frontend-to-API calls and local
// development. Webhook providers (Lenco, Meta/WhatsApp) call server-to-server
// without an Origin header and are unaffected.
const configuredOrigins = (process.env.ALLOWED_ORIGINS || process.env.CORS_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const defaultOrigins = ['https://enerlectra.com', 'https://www.enerlectra.com'];
if (!isProduction) defaultOrigins.push('http://localhost:5173', 'http://localhost:3000');
const allowedOrigins = new Set(configuredOrigins.length > 0 ? configuredOrigins : defaultOrigins);

const corsOptions: cors.CorsOptions = {
  origin(origin, callback) {
    // No Origin header: same-origin, curl, or a server-to-server provider call.
    if (!origin) return callback(null, true);
    return callback(null, allowedOrigins.has(origin));
  },
  credentials: false,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Authorization',
    'Content-Type',
    'Accept',
    'apikey',
    'X-Organization-ID',
    'X-Request-ID',
    'X-Correlation-ID',
    'X-Client-Info',
  ],
  maxAge: 86_400,
};

function constantTimeTokenMatches(candidate: string | undefined, expected: string): boolean {
  if (!candidate || !expected) return false;
  const candidateBuffer = Buffer.from(candidate);
  const expectedBuffer = Buffer.from(expected);
  return candidateBuffer.length === expectedBuffer.length
    && crypto.timingSafeEqual(candidateBuffer, expectedBuffer);
}

function bearerToken(req: express.Request): string | undefined {
  const authorization = req.header('authorization');
  return authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : undefined;
}

function hasDiagnosticsAccess(req: express.Request, tokenEnvName: 'METRICS_TOKEN' | 'DOCS_TOKEN'): boolean {
  const expected = process.env[tokenEnvName] || process.env.METRICS_TOKEN;
  // Fail closed in production when no token is configured; keep local
  // development usable so the endpoints remain observable while building.
  if (!expected) return !isProduction;
  return constantTimeTokenMatches(bearerToken(req) ?? req.header('x-metrics-token'), expected);
}

// Coarse protection for the whole API, counted per signed-in person (see rateLimitKey). Route-specific limits below are
// stricter for expensive operations.
function createLocalApiPolicies(){
const apiLimiter = rateLimit({
  windowMs: 60_000,
  limit: Number(process.env.API_RATE_LIMIT_PER_MINUTE || 300),
  keyGenerator: req => rateLimitKey(req.header('authorization'), req.ip),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED' },
});

// Reads under /api/intelligence only load saved records; no GET calls a model. Home refreshes one every
// minute, so counting them used up a person's daily Ellie allowance just by leaving the app open.
const spendsAiAllowance = (req: express.Request) => req.method !== 'GET' && req.method !== 'HEAD';

const aiLimiter = rateLimit({
  windowMs: 60_000,
  skip: req => !spendsAiAllowance(req),
  limit: Number(process.env.AI_RATE_LIMIT_PER_MINUTE || 20),
  keyGenerator: req => rateLimitKey(req.header('authorization'), req.ip),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'AI_RATE_LIMITED' },
});

// Instance-local daily budget keyed by the token subject. The authoritative
// check remains the upstream provider quota; this bounds accidental or abusive
// spend from a single authenticated actor and fails closed across restarts.
const aiDailyQuota = new RateLimiterMemory({
  points: Number(process.env.AI_DAILY_QUOTA_PER_ACTOR || 200),
  duration: 86_400,
});

function tokenSubject(req: express.Request): string | null {
  const token = bearerToken(req);
  const payloadSegment = token?.split('.')[1];
  if (!payloadSegment) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8')) as { sub?: unknown };
    return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
  } catch {
    return null;
  }
}

async function enforceAiDailyQuota(req: express.Request, res: express.Response, next: express.NextFunction): Promise<void> {
  if (!spendsAiAllowance(req)) return next();
  const subject = tokenSubject(req);
  if (!subject) return next();
  try {
    await aiDailyQuota.consume(subject, 1);
    next();
  } catch {
    res.status(429).json({ error: 'AI_DAILY_QUOTA_EXCEEDED' });
  }
}

return {apiLimiter,aiLimiter,enforceAiDailyQuota};
}
const workerLimits=namespace?createRatePolicies(process.env,namespace):null;
const {apiLimiter,aiLimiter,enforceAiDailyQuota}=workerLimits??createLocalApiPolicies();

// Canonical Supabase boundary. Enerlectra is one platform; database configuration
// is not versioned by environment variable name.
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
  throw new Error(
    'SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required; refusing to start without the canonical database boundary.',
  );
}

const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
  global: { fetch: boundedFetch },
});
logger.info('Canonical Supabase connected');

const register = new prometheus.Registry();
if (!workerMode) prometheus.collectDefaultMetrics({ register });

const httpRequestsTotal = new prometheus.Counter({
  name: 'http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'path', 'status'],
  registers: [register],
});

app.use((req, res, next) => {
  res.on('finish', () => {
    httpRequestsTotal.inc({ method: req.method, path: req.path.replace(/(\/sms\/delivery-reports\/)[^/]+/g, '$1:redacted'), status: res.statusCode.toString() });
  });
  next();
});

app.get('/metrics', async (req, res) => {
  if (!hasDiagnosticsAccess(req, 'METRICS_TOKEN')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

app.disable('x-powered-by');
app.use(cors(corsOptions));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // Render and Vercel terminate TLS; only assert HSTS when the request was HTTPS.
  if (req.secure || req.header('x-forwarded-proto') === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  }
  next();
});
if(workerLimits) app.use('/api',workerLimits.apiLimiter);
else app.use('/api', apiLimiter);
app.use(express.json({ verify: (req, _res, buffer) => { (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer); } }));

setupExpressRequestContext(posthog, app);

app.use((req, res, next) => {
  const requestId = crypto.randomUUID();
  res.setHeader('X-Request-ID', requestId);
  logger.info({ requestId, method: req.method, path: req.path.replace(/(\/sms\/delivery-reports\/)[^/]+/g, '$1:redacted') }, 'Request received');
  next();
});

// A finished write to the API may have created work (an approval, a provider notification, a new
// record with a deadline), so the background workers look at once instead of on their next poll.
app.use((req, res, next) => {
  if (requestMaySignalWork(req.method, req.path)) res.once('finish', () => signalWork(req.method + ' ' + req.path));
  next();
});

async function getExchangeRate(from: string = 'USD', to: string = 'ZMW'): Promise<{ rate: number; live: boolean; error?: string }> {
  const FALLBACK_RATE = 28.45;
  const API_KEY = process.env.EXCHANGE_RATE_API_KEY;

  if (!API_KEY) {
    logger.warn('⚠️ EXCHANGE_RATE_API_KEY not configured, using fallback');
    return { rate: FALLBACK_RATE, live: false, error: 'API key not configured' };
  }

  try {
    const axios = (await import('axios')).default;
    const url = `https://v6.exchangerate-api.com/v6/${API_KEY}/latest/${from}`;
    const response = await axios.get(url, { timeout: 5000 });

    if (response.data.result !== 'success') {
      return { rate: FALLBACK_RATE, live: false, error: response.data['error-type'] || 'API error' };
    }

    const rate = response.data.conversion_rates[to];
    if (!rate) {
      return { rate: FALLBACK_RATE, live: false, error: `Currency ${to} not found` };
    }

    logger.info(`✅ [EXCHANGE RATE] Live rate: ${rate}`);
    return { rate, live: true };
  } catch (error: any) {
    logger.error({ err: error?.message ?? error }, '[EXCHANGE RATE ERROR]');
    return { rate: FALLBACK_RATE, live: false, error: error.message || 'Unknown error' };
  }
}

app.get('/api/info', (_req, res) => {
  res.json({
    status: 'OK',
    message: 'Enerlectra Production Backend',
    version: '4.0.0',
    timestamp: new Date().toISOString(),
  });
});

// Render checks /api/health every few seconds, day and night. Asking the database each time was
// about 840 database calls an hour with nobody using the product, so the answer is reused for a
// minute while the database is healthy and for 5 seconds while it is not (an outage still shows
// within seconds and recovery is noticed quickly).
const HEALTH_DB_HEALTHY_REUSE_MS = 60_000;
const HEALTH_DB_UNHEALTHY_REUSE_MS = 5_000;
let lastDatabaseCheck: { at: number; healthy: boolean } | null = null;
let databaseCheckInFlight: Promise<{ at: number; healthy: boolean }> | null = null;

async function databaseHealth(): Promise<{ at: number; healthy: boolean }> {
  const reuseMs = lastDatabaseCheck?.healthy ? HEALTH_DB_HEALTHY_REUSE_MS : HEALTH_DB_UNHEALTHY_REUSE_MS;
  if (lastDatabaseCheck && Date.now() - lastDatabaseCheck.at < reuseMs) return lastDatabaseCheck;
  databaseCheckInFlight ??= Promise.resolve(supabase.from('organizations').select('id').limit(1))
    .then((result) => !result.error, () => false)
    .then((healthy) => (lastDatabaseCheck = { at: Date.now(), healthy }))
    .finally(() => { databaseCheckInFlight = null; });
  return databaseCheckInFlight;
}

app.get('/api/health', async (_req, res) => {
  const databaseCheck = await databaseHealth();
  const databaseHealthy = databaseCheck.healthy;
  const statusCode = databaseHealthy ? 200 : 503;

  res.status(statusCode).json({
    status: databaseHealthy ? 'healthy' : 'unhealthy',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    databaseCheckedAt: new Date(databaseCheck.at).toISOString(),
    environment: process.env.NODE_ENV || 'development',
    services: {
      supabase: databaseHealthy,
      exchangeRate: !!process.env.EXCHANGE_RATE_API_KEY,
      prometheus: true,
      posthog: true,
    },
    ...(!databaseHealthy
      ? { databaseError: 'Canonical database health check failed' }
      : {}),
  });
});

// The webhook relay announces each notification it has stored, so the drain runs at once.
// Off unless WEBHOOK_RELAY_NUDGE_SECRET is set; the relay sends the same value.
app.post('/api/integrations/relay/nudge', (req, res) => {
  const expected = process.env.WEBHOOK_RELAY_NUDGE_SECRET;
  if (!expected) { res.status(404).json({ error: 'API endpoint not found' }); return; }
  if (!constantTimeTokenMatches(req.header('x-relay-nudge'), expected)) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
  webhookRelayDrain.nudge();
  res.status(202).end();
});

app.get('/api/exchange-rate/:from/:to', async (req, res) => {
  try {
    const { from, to } = req.params;
    const result = await getExchangeRate(from, to);
    res.json({
      rate: result.rate,
      from,
      to,
      timestamp: new Date().toISOString(),
      live: result.live,
      source: result.live ? 'ExchangeRate-API' : 'Fallback',
      ...(result.error && { error: result.error }),
    });
  } catch (error: any) {
    res.status(500).json({ rate: 28.45, fallback: true, error: error.message });
  }
});

app.get('/api/docs', (req, res) => {
  if (!hasDiagnosticsAccess(req, 'DOCS_TOKEN')) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  res.json({
    name: 'Enerlectra API',
    endpoints: [
      'GET /api/health',
      'POST /api/integrations/events',
      'POST /api/operational-issues',
      'POST /api/actions',
      'POST /api/actions/:id/authorize',
      'POST /api/actions/:id/transition',
      'POST /api/actions/:id/attempts',
      'POST /api/actions/:id/attempts/:attemptId/transition',
      'POST /api/agent-approvals/:approvalId/decision',
      'POST /api/agent-runs/:runId/cancel',
      'GET /api/agent-event-triggers',
      'POST /api/agent-event-triggers',
      'PATCH /api/agent-event-triggers/:triggerId/enabled',
      'GET /api/agent-schedules',
      'POST /api/agent-schedules',
      'PATCH /api/agent-schedules/:scheduleId/enabled',
      'GET /api/operations/queue',
      'GET /api/organization/context',
      'GET /api/organization/members',
      'GET /api/organization/teams',
      'POST /api/organization/teams',
      'GET /api/organization/work-routing',
      'POST /api/organization/work-routing/rules',
      'POST /api/organization/work-routing/assignments/:workItemId',
      'GET /api/organization/members/invitations',
      'POST /api/organization/members/invitations/:invitationId/revoke',
      'POST /api/organization/members/invitations',
      'POST /api/organization/members/invitations/accept',
      'PATCH /api/organization/members/:membershipId',
      'PUT /api/organization/context',
      'GET /api/resources/customers',
      'POST /api/resources/customers',
      'GET /api/resources/sites',
      'POST /api/resources/sites',
      'PUT /api/resources/sites/:siteId/location',
      'POST /api/resources/sites/route',
      'GET /api/resources/assets',
      'POST /api/resources/assets',
      'POST /api/verifications',
      'GET /api/intelligence/ellie/organization',
      'POST /api/intelligence/ellie',
      'POST /api/intelligence/ellie/:recommendationId/feedback',
      'GET /metrics',
    ],
    note: 'All operational endpoints require authenticated tenant context.',
  });
});
app.use('/api/public/market/demo-request', createDemoRequestRouter(workerLimits?.demoLimiter));

app.use('/api/public/market/companies', createPublicMarketCompanyRouter(supabase));
// Market sourcing requests (no account). Closed unless MARKET_SOURCING_REQUESTS_ENABLED=true; the worker runs only with MARKET_SOURCING_WORKER_ENABLED=true.
if(workerMode) app.use('/api/public/market/sourcing', createPublicMarketSourcingRouter(supabase,{},namespace));
else app.use('/api/public/market/sourcing', createPublicMarketSourcingRouter(supabase));
if (!workerMode) startMarketSourcingWorker(() => sourcingTick({ store: supabaseRequestFlowStore(supabase), env: process.env }, new Date()), process.env,
  (error) => logger.error({ err: error }, 'Market sourcing worker failed'));
if(workerMode) app.use('/api/public/market', createPublicMarketRouter(supabase,namespace));
else app.use('/api/public/market', createPublicMarketRouter(supabase));
app.use('/api/operational-issues', createCustomerOperationalIssuesRouter(supabase));
app.use('/api/actions', createActionsRouter(supabase));
app.use('/api/agent-approvals', createAgentApprovalsRouter(supabase, supabase));
app.use('/api/agent-runs', createAgentRuntimeRouter(supabase, supabase));
app.use('/api/agent-event-triggers', createAgentEventTriggersRouter(supabase, supabase));
// Follow Enerlectra Market by email (migration 263); the deal routes above are mounted at /api/public/market.
if(workerMode) app.use('/api/public/market/follow', createPublicMarketFollowRouter(supabase,{},namespace));
else app.use('/api/public/market/follow', createPublicMarketFollowRouter(supabase));
app.use('/api/agent-schedules', createAgentScheduleTriggersRouter(supabase, supabase));
app.use('/api', phoneAlertsAfterSaving(supabase));
app.use('/api/operations', createOperationsRouter(supabase));
app.use('/api/organization/context', createOrganizationContextRouter(supabase));
app.use('/api/organization/members', createOrganizationMembersRouter(supabase, supabase));
app.use('/api/organization/teams', createOrganizationTeamsRouter(supabase, supabase));
app.use('/api/organization/work-routing', createOrganizationWorkRoutingRouter(supabase, supabase));
app.use('/api/organization/audit', createOrganizationAuditRouter(supabase));
app.use('/api/organization/security', createOrganizationSecurityRouter(supabase, supabase));
app.use('/api/organization/billing', createOrganizationBillingRouter(supabase, supabase));
app.use('/api/resources', createResourcesRouter(supabase));
app.use('/api/evidence/documents', createEvidenceDocumentsRouter(supabase));
app.use('/api/communications', createCommunicationHistoryRouter(supabase));
app.use('/api/calendar', createGoogleCalendarRouter(supabase));
app.use('/api/microsoft', createMicrosoft365Router(supabase));
app.use('/api/communications', createMessageSupportLinksRouter(supabase));
app.use('/api/communications', createWhatsAppSupportCasesRouter(supabase));
app.use('/api/communications', createMessageSupportRoutingRouter(supabase));
app.use('/api/resources', createPartyRelationshipsRouter(supabase));
app.use('/api/verifications', createVerificationsRouter(supabase));
// Notifications are tenant-scoped database operations, not model calls.
// Keep the global API limit above and reserve AI budgets for intelligence routes.
app.use('/api/intelligence/ellie/notifications', createEllieNotificationsRouter(supabase, supabase));
if(workerLimits) app.use('/api/intelligence',workerLimits.aiLimiter,workerLimits.enforceAiDailyQuota);
else app.use('/api/intelligence', aiLimiter, enforceAiDailyQuota);
app.use('/api/intelligence', createEllieRouter(supabase));
app.use('/api/intelligence/ellie', createEllieTranscriptionRouter(supabase));
app.use('/api/onboarding', createOnboardingRouter(supabase));
if(workerMode) app.use('/api/integrations', createIntegrationIngressRouter(supabase,namespace));
else app.use('/api/integrations', createIntegrationIngressRouter(supabase));
if(workerMode) app.use('/api/integrations', createPawapayIngressRouter(supabase,{},namespace));
else app.use('/api/integrations', createPawapayIngressRouter(supabase));
// Market sourcing: supplier replies via Resend. Returns 404 until MARKET_SOURCING_INBOUND_ENABLED=true (see routes/marketSourcingIngress.ts).
app.use('/api/integrations', createMarketSourcingIngressRouter(supabase, { log: (event, detail) => logger.info({ event, ...detail }, 'Market sourcing webhook') },namespace));
// Market demand finder: installer and buyer replies via Resend. Returns 404 until MARKET_DEMAND_INBOUND_ENABLED=true (see routes/marketDemandIngress.ts).
app.use('/api/integrations', createMarketDemandIngressRouter(supabase, { log: (event, detail) => logger.info({ event, ...detail }, 'Market demand webhook') },namespace));
// Its worker runs only with MARKET_DEMAND_WORKER_ENABLED=true; watching and sending each have their own switch.
if (!workerMode) startMarketDemandWorker(async () => {
  const config = demandConfig(process.env);
  // Official portal tenders (ZPPA e-GP) are read with watching; they are listed, never emailed.
  if (config.watch) {
    const portal = await portalTick(supabasePortalStore(supabase), safeFetchText(), new Date());
    if (portal.read || portal.added || portal.errors.length) logger.info({ event: 'market_portal_tick', ...portal }, 'Market portal tenders read');
  }
  return demandTick({ store: supabaseDemandStore(supabase), config, fetchText: safeFetchText(), readPdf: publicDemandPdf(), sender: config.send && config.apiKey ? resendDemandSender(config.apiKey) : null }, new Date());
}, process.env, (error) => logger.error({ err: error }, 'Market demand worker failed'));
app.use('/api/integrations/connections', createPawapayConnectionsRouter(supabase, supabase));
app.use('/api/integrations/connections', createIntegrationConnectionsRouter(supabase, supabase));
app.use('/api/integrations/equipment', createEquipmentConnectionsRouter(supabase, supabase));
app.use('/api/integrations/connected-apps', createConnectedAppsRouter(supabase));
app.use('/api/workspace/capabilities', createWorkspaceCapabilitiesRouter(supabase));
app.use('/api/workspace/search', createWorkspaceRecordSearchRouter(supabase));
app.use('/api/collections', createCollectionsRouter(supabase, supabase));
app.use('/api/customer-messages', createCustomerSmsRouter(supabase, supabase));
app.use('/api/customer-messages', createCustomerMessagesRouter(supabase, supabase));
app.use('/api/stock', createStockRouter(supabase));
app.use('/api/paygo', createPaygoRouter(supabase));
if(workerMode) app.use('/api/public/quote-review', createPublicQuoteReviewRouter(supabase,namespace));
else app.use('/api/public/quote-review', createPublicQuoteReviewRouter(supabase));
if(workerMode) app.use('/api/public/customer-status', createPublicCustomerStatusRouter(supabase,namespace));
else app.use('/api/public/customer-status', createPublicCustomerStatusRouter(supabase));
app.use('/api/sales/quotes/:quoteId/funding-evidence',createProjectFundingRouter(supabase));
app.use('/api/sales', createSalesRouter(supabase));
app.use('/api/capability-operations', createAgreementRelationshipsRouter(supabase, supabase));
app.use('/api/capability-operations', createCapabilityOperationsRouter(supabase, supabase));

// Follow-up work creation is the first narrowly-scoped execution capability.
// The released main commit passed the isolated authenticated gate for approval ->
// execution -> immutable receipt -> independent verification against the canonical schema.
// No model-selected provider, URL, or arbitrary action type is executable here.
const ellieActionAdapters = process.env.DISABLE_ELLIE_FOLLOW_UP_EXECUTION === 'true'
  ? {}
  : createEllieActionAdapters(supabase);

// The worker registry is deliberately narrow: unknown step types fail closed.
// Consequential actions still require the governed Actions/approval path.
const stopAgentWorker = workerMode || process.env.DISABLE_AGENT_WORKER === 'true'
  ? async () => undefined
  : startAgentWorker(supabase, {
      handlers: createAgentStepHandlers(ellieActionAdapters),
      pollIntervalMs: 5000,
      batchSize: 5,
      leaseSeconds: 90,
      onError: (error) => logger.error({ err: error }, 'Agent worker cycle failed'),
    });

const stopIntegrationEventWorker = workerMode || process.env.DISABLE_INTEGRATION_EVENT_WORKER === 'true'
  ? async () => undefined
  : startIntegrationEventWorker(supabase, {
      pollIntervalMs: 5000,
      batchSize: 10,
      leaseSeconds: 60,
      maxAttempts: 8,
      retryAfterSeconds: 60,
      onError: (error) => logger.error({ err: error }, 'Integration event worker cycle failed'),
    });

const stopGmailSyncWorker = workerMode || process.env.NODE_ENV === 'test' || process.env.DISABLE_GMAIL_SYNC_WORKER === 'true'
  ? async () => undefined
  : startGmailSyncWorker(supabase, error => logger.warn({ err: error }, 'Gmail background sync failed'));

const stopIdentityResolutionWorker = workerMode || process.env.ENABLE_INTEGRATION_IDENTITY_WORKER !== 'true'
  ? undefined
  : setInterval(() => {
      void processPendingIntegrationIdentityJobs(supabase, undefined, 50)
        .catch((error) => logger.error({ err: error }, 'Integration identity-resolution worker cycle failed'));
    }, 15_000);

// Ellie's own cycle: learn from each business's records and watch how it is doing.
const stopEllieOperationalLearning = workerMode || process.env.NODE_ENV === 'test'
  ? undefined
  : startEllieOperationalLearning(supabase, {
      onError: (error) => logger.error({ err: error }, 'Ellie operational learning cycle failed'),
    });
void stopEllieOperationalLearning;
// Measure candidate models for Ellie from production without changing her live model.
const stopEllieModelProbe = workerMode || process.env.NODE_ENV === 'test' ? undefined
  : startEllieModelProbe(supabase, (error) => logger.error({ err: error }, 'Ellie model probe failed'));
void stopEllieModelProbe;
// Enerlectra Market: collect public energy news and let Ellie publish the deals.
const stopMarketDealFeed = workerMode || process.env.NODE_ENV === 'test' ? undefined
  : startMarketDealFeed(supabase, (error) => logger.error({ err: error }, 'Market deal feed cycle failed'));
void stopMarketDealFeed;
// Enerlectra Market's weekly email: a Sunday draft for review, sent Monday only once approved.
const stopMarketFollow = workerMode || process.env.NODE_ENV === 'test' ? undefined
  : startMarketFollow(supabase, (error) => logger.error({ err: error }, 'Market follow cycle failed'));
void stopMarketFollow;
// Connected equipment: read each maker's system for devices and faults. Read-only, and off until switched on.
const stopEquipmentChecker = workerMode || process.env.NODE_ENV === 'test' || !equipmentCheckerEnabled() ? undefined
  : startEquipmentChecker(supabase, EQUIPMENT_ADAPTERS, { onError: (error) => logger.error({ err: error }, 'Equipment check failed') });
void stopEquipmentChecker;
// PAYGo: a payment with no token after the deadline opens a support case.
const stopPaygoTokenWatch = workerMode || process.env.NODE_ENV === 'test' ? undefined
  : startPaygoTokenWatch(supabase, (error) => logger.error({ err: error }, 'PAYGo token watch failed'));
void stopPaygoTokenWatch;
// Payments: ask providers about requests whose notification never arrived, and finish recording any answer.
const stopPaymentWatch = workerMode || process.env.NODE_ENV === 'test' ? undefined
  : startPaymentWatch(supabase, (error) => logger.error({ err: error }, 'Payment watch failed'));
void stopPaymentWatch;
// Webhook relay: notifications kept at Cloudflare while this server was unavailable are run
// through this server's own notification routes (see services/webhookRelayDrain.ts).
const webhookRelayDrain = workerMode || process.env.NODE_ENV === 'test' ? { nudge: () => undefined, stop: async () => undefined }
  : startWebhookRelayDrain(supabase, 'http://127.0.0.1:' + PORT, (error) => logger.error({ err: error }, 'Webhook relay drain failed'));

// WhatsApp Cloud API webhook is handled by the tenant-scoped integration ingress route.

// Payment-provider callbacks are deliberately not acknowledged until a provider-specific
// signature verifier, transaction lookup and idempotent tenant-scoped processor are wired.
// Returning 503 asks providers to retry; returning 200 here would silently lose payments.
app.post('/api/webhooks/mtn', (_req, res) => {
  res.status(503).json({ error: 'MTN payment webhook is not yet configured for verified processing' });
});

app.post('/api/webhooks/airtel', (_req, res) => {
  res.status(503).json({ error: 'Airtel payment webhook is not yet configured for verified processing' });
});

app.get('/api/webhooks/status', (_req, res) => {
  res.status(200).json({
    status: 'degraded',
    paymentProviders: {
      mtn: { enabled: false, reason: 'signature verification and reconciliation adapter pending' },
      airtel: { enabled: false, reason: 'signature verification and reconciliation adapter pending' },
    },
  });
});

const distPath = path.resolve(__dirname, '../../client/dist');
app.use(express.static(distPath));

app.all('/api/*', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

app.get('*', (_req, res) => {
  const indexPath = path.join(distPath, 'index.html');
  res.sendFile(indexPath, (err) => {
    if (err) {
      res.status(503).type('text/plain').send(
        'Enerlectra frontend is unavailable because the production build is missing.',
      );
    }
  });
});

setupExpressErrorHandler(posthog, app);

if(!workerMode) process.once('SIGTERM', async () => {
  logger.info('Finishing active requests before shutdown');
  if (stopIdentityResolutionWorker) clearInterval(stopIdentityResolutionWorker);
  const stopped = await Promise.allSettled([drainHttpServer(httpServer), stopAgentWorker(), stopIntegrationEventWorker(), stopGmailSyncWorker(), webhookRelayDrain.stop()]);
  if (stopped.some(task => task.status === 'rejected')) logger.warn('A worker failed to stop cleanly');
  await posthog.shutdown();
  process.exit(0);
});

const httpServer = app.listen(PORT, '0.0.0.0', () => {
  if(workerMode)return;
  void runCloudflareProductionProbe();
  logger.info('═'.repeat(70));
  logger.info('⚡ ENERLECTRA BACKEND – OPERATIONAL KERNEL');
  logger.info('═'.repeat(70));
  logger.info(`🌐 Server: http://0.0.0.0:${PORT}`);
  logger.info(`📅 Started: ${new Date().toISOString()}`);
  logger.info('📊 SERVICES: Canonical Supabase, Prometheus, PostHog');
  logger.info('═'.repeat(70));
});

return httpServer;
}
// The Node entry point starts the same application and original timers. A Worker imports explicitly.
if(process.argv[1] && path.resolve(process.argv[1])===__filename) startServer();
