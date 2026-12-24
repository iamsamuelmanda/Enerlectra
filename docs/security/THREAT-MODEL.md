# Threat model

**System:** Enerlectra multi-tenant business operations platform  
**Assets:** tenant business records, people and contact data, financial records, provider credentials, Ellie conversations/memories, action approvals, execution receipts, audit history, Supabase service-role key, AI/provider keys.

## Trust boundaries

1. **Browser → Vercel/CDN → API.** The browser holds a Supabase access token in `localStorage`; the API verifies it and resolves tenant context server-side.
2. **API → Supabase.** The API uses a service-role client for tenant-scoped reads/writes after resolving the tenant; browser clients also hold the publishable/anon key and can call PostgREST directly, subject only to RLS.
3. **Providers → API ingress.** Lenco and Meta call signed webhooks; tenant identity must come from stored connection credentials or provider identifiers, never the payload.
4. **Ellie / model → tools.** Model output is untrusted. Only fixed server-side adapters and the governed action ledger may cause effects.
5. **CI/CD → environments.** Protected variables and manual live gates; production migration authority is separate from application deployment.

## Primary adversaries

- An authenticated member of one tenant attempting cross-tenant access.
- A revoked, suspended or low-privilege actor attempting to regain or escalate access.
- A malicious or compromised external provider or webhook sender.
- A user who can write tenant records attempting to manipulate Ellie or an approval.
- An attacker with repository access or a leaked clone.
- A compromised dependency or CI credential.

## Threat register

| ID | Threat | Preconditions | Impact | Controls | Residual |
|---|---|---|---|---|---|
| T1 | Cross-tenant read/write via API | Valid account | Data disclosure/corruption | Server resolver + permission checks; tenant-scoped queries | Low |
| T2 | Cross-tenant via direct PostgREST | Valid account + anon key | Data disclosure/corruption | RLS + `has_org_permission` | Low; see T4 |
| T3 | Forged `x-organization-id` | Valid account | Cross-tenant | Header only selects among verified memberships | Low |
| T4 | Suspended/archived organisation still readable via PostgREST | Valid member token | Continued access after suspension | API resolver blocks; **RLS helpers did not** | High until migration 203 deployed |
| T5 | Self-reactivation after suspension | Valid auth account, actor row disabled | Regained access | Resolver checks `ACTOR_ACTIVE`; **self-update policy allowed status change** | High until migration 203 deployed |
| T6 | Privilege escalation via `memberships` | `organization.manage` | Role change | RLS requires manage; last-owner trigger | Low |
| T7 | Approval of one action, execution of another | `action.create`/`work.execute` in tenant | Unauthorised effect | Target/identity frozen; metadata frozen by 202; consequence match | Low after 202 |
| T8 | Approval replay | Valid approver | Duplicate effect | Pending status, row lock, dedup key, idempotency | Low |
| T9 | Revoked permission retained at execution | Stale session | Unauthorised effect | Fresh resolver + RPC re-check | Low |
| T10 | Webhook forgery / replay | Network access | Fake financial/communication events | HMAC, timing-safe compare, timestamp window, dedup | Low |
| T11 | OAuth state replay / mix-up | Intercepted callback | Account/connection takeover | Signed state, nonce, expiry, PKCE, tenant lookup | Low |
| T12 | Credential theft from database | DB read access | Provider compromise | AES-256-GCM envelope; key outside DB | Medium (key custody) |
| T13 | Prompt injection via records/documents | Ability to write tenant data | Ellie misbehaviour | Untrusted-data framing, fixed tools, no model-selected URLs | Medium |
| T14 | Model-driven tool abuse | Compromised model/provider | Arbitrary effects | Fixed adapter registry; governed ledger; approvals | Low |
| T15 | Memory/context leakage | Valid account | Cross-tenant inference | Tenant-scoped queries/RLS/context tests | Low |
| T16 | Secret exposure via Git history | Repo/clone access | Full compromise of keys/wallets | **Historical `.env` and hard-coded keys found**; Gitleaks pipeline gate added; rotation/purge pending | Critical until rotated |
| T17 | XSS token theft | Injection into app | Session takeover | CSP (weak: unsafe-inline/eval), React escaping | Medium |
| T18 | CSRF | Malicious site | State change | Bearer token, no cookie auth; explicit CORS allowlist; no ambient credentials | Low |
| T19 | Cost/DoS via AI or expensive endpoints | Valid account | Financial/availability | Per-IP API/AI limits and per-actor daily AI budget; upstream quota authoritative | Medium |
| T20 | Dependency compromise | Supply chain | RCE/data loss | Lockfiles, npm audit, Dependabot branches | Low–medium |
| T21 | CI credential abuse | CI access | Deploy/infra compromise | Protected vars, manual gates, environment separation | Medium |

## Security objectives

1. A request may only read or mutate data belonging to an organisation where the caller has an **active actor and active membership** and the required permission at the time of the request.
2. An organisation that is not `ACTIVE` cannot be accessed by tenant users through any path.
3. An approved action executes exactly the target, consequence class and invocation that were proposed.
4. No external content can cause Ellie to select an arbitrary tool, provider, URL or SQL statement.
5. Provider credentials and webhook events are authenticated, tenant-bound and replay-safe.
6. Repository history and CI configuration do not contain live credentials.
7. Failures are closed: unknown providers, unknown action types and unknown steps do not execute.

## Assumptions and limits

- Supabase Auth is trusted to verify passwords, email and MFA state.
- The service-role key is held only by the server and never shipped to the browser.
- RLS is the last line of defence for direct PostgREST access; application code is the first.
- The model provider is not trusted to follow instructions.
- No claim is made about physical security, insider access to the Supabase dashboard, or the security of third-party providers.
