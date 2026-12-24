# Route and API authorisation inventory

**Baseline:** `origin/main` @ `280dc2fa4`  
**Mount table:** `server/src/index.ts` lines 246–273  
**Resolver:** `createTenantContextResolver` (`server/src/platform/tenant/resolver.ts`)

## Public mounts (intentional)

| Route | Purpose | Protection | Notes |
|---|---|---|---|
| `GET /metrics` | Prometheus scrape | None | Public; consider network restriction (SEC-007) |
| `GET /api/info` | Service identity | None | No secrets |
| `GET /api/health` | Health check | None | Reports service names and uptime only |
| `GET /api/docs` | Endpoint list | None | Reveals route names (SEC-007) |
| `GET /api/exchange-rate/:from/:to` | FX helper | None | Fixed upstream; fallback rate |
| `GET /api/webhooks/status` | Provider status | None | Degraded/enabled flags only |
| `POST /api/webhooks/mtn`, `/airtel` | Payment callbacks | Fail closed with 503 | No processing until verifier exists |
| `POST /api/integrations/mobile-money/lenco` | Lenco webhook | HMAC + active connection + dedup | Tenant from matched credential |
| `GET/POST /api/integrations/whatsapp/webhook` | Meta webhook | Verify token / `X-Hub-Signature-256` + dedup | Tenant from phone/WABA, not payload |

## Authenticated operational mounts

Every route below resolves tenant context from the bearer token and `x-organization-id` (when the actor has more than one membership), then checks the permission shown. "Tenant helper" means the handler calls the shared `tenant()`/`ctx()`/`resolve()` wrapper.

| Mount | Router file | Routes | Authorisation pattern |
|---|---|---|---|
| `/api/operational-issues` | `customerOperationalIssues.ts` | 1 | Tenant helper + permission |
| `/api/actions` | `actions.ts` | 5 | Tenant helper + `action.create` / `action.authorize` / `work.execute` |
| `/api/agent-approvals` | `agentApprovals.ts` | 2 | Tenant helper + `action.authorize`; DB RPC re-checks |
| `/api/agent-runs` | `agentRuntime.ts` | 2 | Tenant helper + run permission |
| `/api/agent-event-triggers` | `agentEventTriggers.ts` | 3 | Tenant helper + permission |
| `/api/agent-schedules` | `agentScheduleTriggers.ts` | 3 | Tenant helper + permission |
| `/api/operations` | `operations.ts` | 4 | Tenant helper + operation permission |
| `/api/organization/context` | `organizationContext.ts` | 2 | Tenant helper + `organization.manage` for writes |
| `/api/organization/members` | `organizationMembers.ts` | 7 | Tenant helper + membership permissions |
| `/api/organization/teams` | `organizationTeams.ts` | 4 | Tenant helper + team permissions |
| `/api/organization/work-routing` | `organizationWorkRouting.ts` | 5 | Tenant helper + routing permissions |
| `/api/organization/audit` | `organizationAudit.ts` | 1 | Tenant helper + audit permission |
| `/api/organization/security` | `organizationSecurity.ts` | 1 | Tenant helper + session permissions |
| `/api/organization/billing` | `organizationBilling.ts` | 7 | Tenant helper + `billing.read` / `billing.manage` |
| `/api/resources` | `resources.ts` | 17 | Tenant helper + resource permissions |
| `/api/evidence/documents` | `evidenceDocuments.ts` | 7 | Tenant helper + evidence permissions; size/MIME validation |
| `/api/communications` | `communicationHistory.ts` | 5 | Tenant helper + read permissions |
| `/api/resources` (party) | `partyRelationships.ts` | 16 | Tenant helper + relationship permissions |
| `/api/verifications` | `verifications.ts` | 2 | Tenant helper + permission |
| `/api/intelligence` | `ellie.ts` | 11 | Tenant helper + `recommendation.generate` / read permissions |
| `/api/intelligence/ellie` | `ellieTranscription.ts` | 1 | Tenant helper + `recommendation.generate`; size/MIME limit |
| `/api/intelligence/ellie/notifications` | `ellieNotifications.ts` | 4 | Tenant helper + permission |
| `/api/onboarding` | `onboarding.ts` | 4 | Verified identity; tenant resolution for org context |
| `/api/integrations/connections` | `integrationConnections.ts` | 21 | Tenant helper + connection permissions; OAuth state/PKCE |
| `/api/workspace/capabilities` | `workspaceCapabilities.ts` | 1 | Tenant helper + permission |
| `/api/collections` | `collections.ts` | 9 | Tenant helper + collection permissions |
| `/api/capability-operations` | `capabilityOperations.ts` | 38 | Tenant helper + per-capability read/write gate |
| `/api/contract-payments`, `/contract-work`, `/maintenance-work`, `/service-case-visits`, `/field-service-reports` | corresponding routers | 0–2 each | Routers export helpers mounted by capability operations; all tenant-scoped |

## Unmounted files (dead code, not exposure)

| File | Routes | Status |
|---|---|---|
| `server/src/routes/protocol.ts` | `GET /market-state`, `POST /readings/ingest` | Not imported/mounted |
| `server/src/routes/simulation.ts` | `POST /run` | Not imported/mounted |
| `server/src/routes/system.ts` | `GET /api/system/ip` | Not imported/mounted |

These use an unauthenticated service-role client and should be deleted or gated before ever being mounted.

## Authorisation invariants checked

- No operational handler reads `organization_id` from the request body as authority.
- Every service-role query that follows tenant resolution filters by `organization_id`.
- Cross-tenant identifiers (site, asset, work item, connection) are validated against the resolved tenant before use.
- Permission checks are re-evaluated per request; no cached role decisions.
- Direct PostgREST access is separately constrained by RLS (see `DATABASE-TENANT-ISOLATION-ASSESSMENT.md`).

## Gaps

- `GET /metrics` and `GET /api/docs` are public (low information disclosure).
- No global API rate limiter; only integration ingress is limited.
- CORS is `*` (low impact with bearer tokens).
- The dead routers above should be removed in a non-security cleanup.
