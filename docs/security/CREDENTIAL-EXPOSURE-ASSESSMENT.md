# Credential exposure assessment (redacted)

**Date:** 2026-12-04

**Scope update (2026-12-24):** The founder confirmed wallet and blockchain work is discontinued and those historical keys are unused. No replacement wallet or testnet key is required. The historical exposure evidence below is retained for remediation; unused provider credentials must still be confirmed revoked or expired before marking them contained.
**Method:** pattern scan of the working tree, tracked files, all Git history reachable from `--all`, and the shared object database; plus a review of CI secret handling. No value below is reproduced.

## Consolidated founder credential-remediation register (canonical)

This is the single action list for credential containment. Values are redacted; public chain identifiers are truncated. Actions are ordered so that obsolete credentials are permanently removed first, active secrets are rotated second, and history is purged only after every value is invalid.

| # | Provider / credential | Purpose | Remains active? | Required action | Official management URL | Dependencies | Founder verification |
|---|---|---|---|---|---|---|---|
| 1 | Anthropic API key | Former Ellie inference | **No** — `401` on 2026-12-04 | **Delete permanently.** Do not create a replacement: the SDK and integration are removed | https://console.anthropic.com/settings/keys | None in the current platform | Old key still returns `401`; Usage/Billing shows no unexpected spend |
| 2 | Hardhat default wallet (`PRIVATE_KEY`) | Legacy local contract deployment | Publicly known default key; **0 POL mainnet** | **No rotation required.** Never reuse for a funded account | https://polygonscan.com | None | Balance remains 0; no unauthorised mainnet transaction |
| 3 | Amoy wallet (`BLOCKCHAIN_PRIVATE_KEY_AMOY`) | Testnet deployment and admin | **Testnet only, compromised**; retains `DEFAULT_ADMIN_ROLE` on three Amoy contracts | **Abandon.** Do not generate a replacement key; the wallet program is retired. Optionally renounce the old testnet roles from a controlled session; no rescue transaction is required | https://amoy.polygonscan.com | Three valueless Amoy test contracts; no mainnet deployment | Polygon mainnet balance is 0; no new mainnet transactions; new test key is not derived from the same seed |
| 4 | `PRODUCTION_PRIVATE_KEY` | Historical placeholder | **No** — invalid EVM key length | Remove from historical configuration; no provider action | N/A | None | Offline key parse fails; cannot sign |
| 5 | `JWT_SECRET` | Supabase JWT signing | **Unverified** — may match the live project | **Compare by hash/prefix** with the Supabase project secret. Rotate only if it matches, during a maintenance window; update Render and Vercel; expect every session to re-authenticate | https://supabase.com/dashboard/project/_/settings/api | Supabase project, Render API env, Vercel env, all active sessions | Old access/refresh tokens are rejected; users can sign in again; no service fails to verify tokens |
| 6 | `INTERNAL_API_KEY` | Legacy internal service calls | **Unverified** — no current repository reference | Search deployment and CI variables by hash; replace with a new random value or remove it; redeploy | https://dashboard.render.com and https://vercel.com/samuel-mandas-projects/enerlectra/settings/environment-variables and https://gitlab.com/iamsamuelmanda/Enerlectra/-/settings/ci_cd | Any surviving legacy script or deployment that calls internal endpoints | Old value returns `401`/`403`; no legitimate job breaks |
| 7 | MTN/Airtel mobile-money key and secret | Legacy collections | **Unverified; likely inactive.** Current app uses Lenco and `/api/webhooks/status` reports MTN/Airtel disabled | **Revoke at the provider** if the account still exists; otherwise record as expired. Do not re-enable these webhooks | https://momodeveloper.mtn.com/ and https://developers.airtel.africa/ | No active dependency; Lenco is the live provider | Provider auth/status rejects the old credentials; no unexplained provider activity |
| 8 | `DATABASE_URL` | Historical local value | **No** — not a connection string | Remove from historical configuration | N/A | None | URL parse fails; cannot connect |
| 9 | ExchangeRate-API key (SEC-012) | FX rate lookup | **Unverified** | **Delete and issue a new key only into the deployment secret store** (`EXCHANGE_RATE_API_KEY`) | https://app.exchangerate-api.com/dashboard | Server FX endpoint | Old key rejected; usage shows no unexplained calls; FX endpoint still works with the new key |
| 10 | Legacy admin API key (SEC-013) | Former `/api/v1` admin routes | **Unverified** — predictable value | Search Render/Vercel/GitLab variables and any surviving legacy deployment by hash; remove or replace with a random value | https://dashboard.render.com and https://vercel.com/samuel-mandas-projects/enerlectra/settings/environment-variables and https://gitlab.com/iamsamuelmanda/Enerlectra/-/settings/ci_cd | Legacy scripts only; current server does not mount the routes | Old value returns `401`/`403`; no legacy admin endpoint is reachable |
| 11 | Supabase anon/publishable key (SEC-009) | Public browser client | **Yes, public by design** | No emergency rotation. Optionally rotate the project API keys after the production release and redeploy the client | https://supabase.com/dashboard/project/_/settings/api | Client build; RLS policies | RLS still denies cross-tenant access with the new key; client builds and signs in |
| 12 | Render API key used by the OpenCode MCP | Deployment inventory/automation | **No — invalid (`401`)** | **Create a new Render API key** and update the local MCP `Authorization` header, then select the workspace | https://dashboard.render.com/u/settings#api-keys | `~/.config/opencode/opencode.json` render MCP entry | `list_workspaces` succeeds; the correct workspace is selected; no destructive action is taken during verification |
| 13 | Google OAuth client (Gmail) | Connected Tools | **Not configured** (not exposed) | Configure only as part of Connected Tools readiness: enable Gmail API, consent screen, redirect URI, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | https://console.cloud.google.com/apis/credentials and https://console.cloud.google.com/apis/library/gmail.googleapis.com | Render API env; `communication.read` permission | Real grant/revoke round-trip succeeds; connection state and granted scopes are correct |

**Order of operations**

1. Delete/revoke the obsolete credentials (rows 1, 3, 7, 9, 10). No replacement infrastructure is to be created for Anthropic or blockchain.
2. Compare and, only if necessary, rotate the active secrets (rows 5, 6); rotate the Render key (row 12) to restore deployment access.
3. Confirm no historical value is still honoured anywhere in deployment or CI.
4. Only then approve and execute the coordinated history purge, cached-object expiry and branch cleanup. Rotation must precede rewrite.
5. Re-run the CI secret-history scan after the purge and confirm a synthetic canary is caught.

## SEC-001 — Historical `.env` commit

**Severity:** Critical  
**Status:** Confirmed exposure. **Partially contained:** Anthropic key inactive; mainnet wallet empty; testnet wallet identified; invalid values ruled out. JWT, internal API and legacy mobile-money credentials still require founder/provider-console verification. History rewrite not performed.  
**Commit:** `63fe2ec705b8f17feccaaf88aab054b8f48fda15` ("Setup FREE production-ready environment", 2025-08-08)  
**File:** `.env` (added in that commit; not present in the current tree)  
**Reachability:** Not an ancestor of `origin/main` (`git merge-base --is-ancestor` = no), but the blob is present in the local/shared object database and the commit is reachable from remote branches including `origin/compyle/*` and `origin/dependabot/*`. Anyone who can fetch those refs or has a clone can retrieve it.

### Exposed keys (values redacted)

| Variable | Classification | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | Live-format provider key (`sk-ant-…`) | Verified inactive (401); still delete the key entry |
| `PRIVATE_KEY` | 32-byte hex wallet key | Public Hardhat default account; no mainnet funds |
| `BLOCKCHAIN_PRIVATE_KEY_AMOY` | 32-byte hex wallet key | Testnet wallet with test POL; treat as compromised |
| `PRODUCTION_PRIVATE_KEY` | Placeholder-like value | Invalid EVM key length; not a usable key |
| `JWT_SECRET` | 64-char secret | Must be compared with the live Supabase secret |
| `INTERNAL_API_KEY` | 44-char secret | Must be searched in deployment/CI variables |
| `MOBILE_MONEY_API_KEY` / `MOBILE_MONEY_API_SECRET` | Provider credentials | Legacy MTN/Airtel; current app uses Lenco |
| `DATABASE_URL` | Local/short value | Not a connection string |

### Impact

- Direct financial loss or abuse through the AI key and mobile-money credentials.
- Irreversible on-chain loss if the wallet keys control funded addresses.
- Authentication bypass if `JWT_SECRET` is still honoured by any deployed component.
- Internal service access through `INTERNAL_API_KEY`.

### Containment register (investigated 2026-12-04)

Identifiers are redacted or truncated. Addresses are public chain identifiers, not secrets. Status is what could be established without founder/provider-console access.

| Provider / key | Redacted identifier | Verified status | Affected systems | Provider account / console | Rotation and verification |
|---|---|---|---|---|---|
| Anthropic (`ANTHROPIC_API_KEY`) | `sk-ant-…` (last 4 withheld) | **Inactive.** `GET /v1/models` returned `401 authentication_error` | Any legacy Ellie/inference process using the old key; current platform uses Hugging Face/Cloudflare | https://console.anthropic.com/settings/keys | Delete the old key entry; create no replacement unless needed. Verify by confirming the old key still returns 401 and no spend appears in usage/billing. |
| Polygon wallet (`PRIVATE_KEY`) | Derived address `0xf39F…2266` | **Not confidential / no mainnet funds.** This is the publicly documented Hardhat default account; mainnet balance 0 POL, nonce 29281 (test activity) | Legacy Hardhat/local deployments only | Wallet-controlled; check https://polygonscan.com/address/0xf39F…2266 | No mainnet movement required. Never reuse for a funded account. Verify balance remains 0 and no new mainnet transactions appear. |
| Amoy testnet wallet (`BLOCKCHAIN_PRIVATE_KEY_AMOY`) | Derived address `0x6A6F…1e8d` | **Testnet only, compromised; retains testnet admin roles.** Amoy balance ≈9.987 POL (9,987,184,714,712,165,159 wei), nonce 6; 11 lifetime testnet transactions, including 3 contract deployments and 1 role grant. Polygon mainnet balance 0 POL. See privilege determination below. | Testnet deployment scripts and three Amoy contracts | https://amoy.polygonscan.com/address/0x6A6F…1e8d | Generate a new Amoy key for future test deployments; abandon the old testnet wallet. No on-chain rescue is required: the assets are valueless testnet tokens and gas. Optionally renounce the testnet roles from a controlled session after the new key is in use. Verify no mainnet address is derived from the same seed. |
| `PRODUCTION_PRIVATE_KEY` | 54 characters, not valid EVM hex | **Invalid credential format.** Cannot derive or sign | None identified | N/A | Mark as invalid; remove from historical configuration. Verify by attempting a purely local key parse (no network) and confirming failure. |
| `JWT_SECRET` | 64-character value | **Unverified.** Cannot confirm whether any deployed service still honours it | Supabase JWT verification, internal token issuance | https://supabase.com/dashboard/project/_/settings/api (JWT secret) | Compare safely by hash/prefix with deployed secrets using a secrets manager, not by printing. If it matches Supabase, rotate the Supabase JWT secret (invalidates all sessions) during a maintenance window and update Render/Vercel. Verify old tokens are rejected and users can re-authenticate. |
| `INTERNAL_API_KEY` | 44-character value | **Unverified.** No current repository reference found | Legacy internal endpoints / scripts | Wherever the service is deployed (Render/Vercel variables) | Search Render/Vercel/GitLab variables by hash, replace with a newly generated random value, deploy, and verify old value returns 401/403. |
| Mobile money (`MOBILE_MONEY_API_KEY`, `MOBILE_MONEY_API_SECRET`) | Provider-issued key/secret | **Legacy, likely inactive for the current app.** The app now uses Lenco (`LENCO_SECRET_KEY`); `/api/webhooks/status` reports MTN and Airtel disabled | Legacy MTN/Airtel adapters; no active webhook processing | MTN/Airtel developer portals; confirm account ownership with the founder | Revoke at the provider if the account still exists; otherwise record as expired. Verify by calling the provider's auth/status endpoint with the old credentials and expecting rejection. |
| `DATABASE_URL` | 20 characters, not a URL | **Invalid credential format.** Not a connection string | None identified | N/A | Remove from historical configuration. Verify the value fails URL parsing and cannot connect. |
| `ENERGY_TOKEN_CONTRACT`, `TRADING_CONTRACT` | Hardhat default local addresses | **Not secrets.** No contract code at those addresses on Polygon mainnet or Amoy | Local Hardhat only | N/A | No rotation. Record as non-sensitive test configuration. |

**Evidence that no historical value is in the current tree:** the exposed values do not appear in tracked files on `origin/main` or the security branch. No value has been printed in logs, commits, prompts or these documents.

### Amoy wallet privilege determination (read-only public-chain evidence)

Evidence was read from public Polygon Amoy RPC and the public Amoy explorer on 2026-12-04. No transaction was signed or broadcast, and the exposed key was not used.

| Contract | Role held by `0x6A6F…1e8d` | Other privileged holders | Assets |
|---|---|---|---|
| `0x8cE7…0a7f` — “Enerlectra Energy Token” (kWh) | `DEFAULT_ADMIN_ROLE` | Deployer `0xdbed…de20`: `DEFAULT_ADMIN_ROLE`, `MINTER_ROLE` | Wallet holds the entire 1,000,000 kWh test supply |
| `0xBa8f…2f05` — “Enerlectra Energy Token” (kWh) | `DEFAULT_ADMIN_ROLE` | Deployer `0xdbed…de20`: `DEFAULT_ADMIN_ROLE`, `MINTER_ROLE`; `0xBF4F…3642`: `MINTER_ROLE` | Wallet holds the entire 1,000,000 kWh test supply |
| `0x34eC…CC11` — EnergyTrading | `DEFAULT_ADMIN_ROLE` | Deployer `0xdbed…de20`: `DEFAULT_ADMIN_ROLE`, trading role | No token balance; testnet logic contract |

**Determination:** the exposed key still controls administrative privileges, but only on Polygon Amoy testnet (chain id 80002). All three contracts are test deployments with valueless test tokens and no mainnet deployment was found; the wallet and the deployer hold 0 POL on Polygon mainnet. There is therefore **no production asset, contract ownership or mainnet administrative privilege to recover**. The deployer address `0xdbed…de20` is a second privileged testnet identity that is not referenced by the current tree; it must be treated as equally compromised until its origin is confirmed. Decommission is safe without a rescue transaction: abandon the wallet and test contracts; no replacement key is needed. Do not reuse either testnet key for mainnet.

### Exact founder actions (in order)

1. **Anthropic:** open the keys console, delete the exposed key, and confirm Usage/Billing shows no unexpected spend. Expected result: old key remains `401`; no active key is required by the current platform.
2. **Wallets:** do not move mainnet funds from the Hardhat default account (there are none). Do not generate a replacement key; abandon `0x6A6F…1e8d`. Check both addresses on Polygonscan/Amoy for any transaction you did not authorise.
3. **JWT secret:** in the Supabase dashboard compare the exposed value's hash with the project's JWT secret using your secrets manager. If equal, schedule a JWT-secret rotation, update Render and Vercel variables, and expect all users to sign in again.
4. **Internal API key:** search Render, Vercel and GitLab CI variables for the exposed value (compare hashes, do not paste the value into tickets/chat). Replace it, redeploy, and confirm the old value is rejected.
5. **Mobile money:** log in to the MTN/Airtel developer accounts. If the exposed key still exists, revoke it; if the account is closed, record that. Do not re-enable MTN/Airtel webhooks until signature verification and reconciliation exist.
6. **Provider-wide audit:** review Anthropic, Supabase, Render, Vercel, GitLab, Lenco and wallet-adjacent account audit logs/billing for activity between 2025-08-08 and today. Record findings without copying secrets.
7. **Only after steps 1–6:** approve the coordinated history purge/force-push, cached-object expiry and branch cleanup. Rotation must precede history rewrite.

### Required response

1. **Rotate first, clean history second.** Complete the founder actions above; revoke old keys at the provider. Move any wallet funds to a newly generated wallet and treat the old addresses as compromised.
2. Search deployment configuration for the same values and replace them; do not assume the values were only used locally.
3. After rotation, purge the commit from all refs and the reflog, force-push with coordinated approval, and ask the Git host to expire cached objects/forks.
4. Add a pinned secret-history scanner to CI (see SEC-011) so a future commit fails before merge.
5. Do **not** rewrite history before rotation: a rewritten repository still leaks every clone and cached object.

### Why the existing gate did not catch it

`scripts/ci/frontend-security-gate.mjs` scans only frontend source and the built bundle. It does not scan Git history, server code, CI YAML or non-frontend dotfiles. `npm-audit-gate.mjs` covers dependencies only.

## SEC-009 — Hard-coded Supabase anon key in an unmounted admin page

**Severity:** Low  
**Status:** Removed from the repository on 2026-12-04  
**Evidence:** `server/src/admin/index.html` contained a Supabase project URL and a JWT whose decoded `role` is `anon`. The page was not mounted by `server/src/index.ts`.

Anon/publishable keys are intended for browser use and are protected by RLS, so this is not a secret leak in the same class as SEC-001. It was still a maintenance and blast-radius issue: it pinned one project, bypassed environment configuration, and would become dangerous if the key were ever replaced with a service-role key. The unmounted page and its backup have been removed, and the runtime-boundary test asserts they stay absent.

## SEC-012 — Hard-coded ExchangeRate-API key (legacy client service)

**Severity:** Medium  
**Status:** Removed from the current tree; rotation unverified  
**Evidence:** Gitleaks found a 24-character hexadecimal key assigned in the legacy `client/src/services/exchangeRate.ts` at commit `b70736ab7`. Commit `d5da3b9d9` explicitly removed the file and the exposed credential. The value is not present in the current tree.

**Impact:** An active key would allow the holder to consume the ExchangeRate-API quota or access the account's plan/data. The current server reads `EXCHANGE_RATE_API_KEY` from the environment and falls back safely when absent.

**Founder action:** Sign in to https://app.exchangerate-api.com/ and inspect the API keys and usage. If the legacy key still exists, delete it and issue a new key only into the deployment secret store. Verify the old key is rejected and usage shows no unexplained calls. Do not paste the value into a ticket or chat.

## SEC-013 — Predictable hard-coded admin key in a legacy test script

**Severity:** Medium  
**Status:** Removed from the current tree on 2026-12-04; legacy service usage unverified  
**Evidence:** `fixed-test.ps1` contained a hard-coded admin API key of the form `enerlectra_<environment>_<date>`, which is predictable and low-entropy. The file is a legacy PowerShell test script; the current server does not mount the `/api/v1` admin routes it targeted. The script now reads `ADMIN_API_KEY` from the environment and exits if it is unset. Other legacy scripts use the placeholder `enerlectra-admin-key`, which is not a credential.

**Impact:** If any surviving legacy deployment still honours this value, an attacker who has read the repository can authenticate as an administrator. The current application has no such route, reducing but not eliminating the risk.

**Founder action:** Search Render/Vercel/GitLab variables and any surviving legacy deployment for this value (compare hashes, do not paste it). If it is still configured, replace it with a random value or remove the legacy service. Verify the old value returns 401/403.

## CI secret-scan analysis — migration 203 candidate (2026-12-07)

**Subject:** the failed `secret-history-scan` job on the migration 203 candidate branch.  
**Status:** Root cause established. **Not a candidate defect.** The blocking action is credential rotation and history remediation, which require founder authorisation.

### The failing job

| Property | Value |
|---|---|
| Pipeline | `3162781327` — **push** pipeline for `security/migration-203-release-preparation` |
| Job | `18706574286`, stage `security`, `allow_failure: false`, `failure_reason: script_failure` |
| Runner | `enerlectra-ec2` (Podman) |
| Scanner | `zricethezav/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f` |
| Configuration | `.gitleaks.toml` — `useDefault = true` plus the `enerlectra-hardcoded-admin-key` rule; `--redact` |
| Scanned range | **Full reachable history.** The push created a new branch, so `CI_COMMIT_BEFORE_SHA` was `0000000000000000000000000000000000000000` and the job's documented fallback scanned everything reachable |

### The companion merge-request pipeline

| Property | Value |
|---|---|
| Pipeline | `3162945111` — `merge_request_event` pipeline for MR !299 |
| Scanned range | `caed19d97..7d53b8ba8` (the merge-request diff base to the candidate head) |
| Result | **Passed.** No findings |

### Reproduction

Both scans were reproduced locally with the same pinned scanner version and the same configuration. No credential value was printed; every run used `--redact`.

| Scan | Result |
|---|---|
| Candidate range `caed19d97..7d53b8ba8` | 1 commit scanned, **no leaks found**, exit 0 |
| Full reachable history | 3 462 commits scanned, **38 findings**, exit 1 |
| Current working tree, before this change set | **12 findings** across 5 files |
| Current working tree, after this change set | **12 findings** across the same 5 files — **no new finding** |

The 38 historical findings break down as 29 `generic-api-key`, 4 `jwt`, 4 `curl-auth-header` and 1 `enerlectra-hardcoded-admin-key`, spread across **16 distinct commits** and **14 distinct paths**, spanning `0ee1e77f9fcf` to `f7481b83cfac`. Seven of those fourteen paths are absent from the current tree (`.env`, `client/src/services/exchangeRate.ts`, `client/src/services/supabase.ts`, `scripts/fundAccount.js`, `server/admin/index.html`, `server/src/admin/index.html` and the 2026-11-01 reconciliation document). The twelve findings that remain in the current tree are in `PRODUCTION_DEPLOYMENT.md`, `DEPLOYMENT_GUIDE.md`, `complete-test.ps1`, `test-admin.ps1` and `test/ellie-proposal-approval-execution.test.mjs`, all of which predate this candidate.

### Classification

| Question | Answer |
|---|---|
| Does the failure concern newly introduced material? | **No.** The candidate range scans clean, and the working-tree scan is unchanged by this change set. |
| Is it a scanner execution failure? | **No.** The scanner ran, reported findings and exited non-zero, which is its configured behaviour. |
| Is it an existing baseline discrepancy? | **Yes.** Every finding is in a commit that predates the candidate, and they are the SEC-001/SEC-012/SEC-013 exposure already recorded in this document. |
| Does the candidate introduce any additional secret exposure? | **No.** Verified by the scoped range scan and by the before/after working-tree scan. |

### Why the job failed on this branch

The repository-wide scan is a **baseline** gate, not a candidate gate. Because a branch-creation push has no before-SHA, the job falls back to scanning the whole reachable history, so **any** new branch fails on the historical exposure regardless of what the branch contains. The merge-request pipeline, which scans only the candidate range, is the gate that speaks to the candidate, and it passes.

The failure is therefore the correct fail-safe behaviour of an unresolved historical exposure. It must not be resolved by disabling the scanner, relaxing its rules, adding a blanket exclusion, rewriting history inside this change set, or bypassing protected-branch controls.

### Required founder action

The blocker is explicit and cannot be cleared inside this change set:

1. **Revoke first.** Complete the containment register above: delete the Anthropic key, abandon the Amoy wallet, compare and rotate `JWT_SECRET` if it matches the live project, replace `INTERNAL_API_KEY`, revoke the legacy mobile-money credentials, and deal with the legacy admin key and the ExchangeRate-API key. Rotation must precede any history rewrite, because a rewritten repository still leaks every existing clone and cached object.
2. **Then remediate history.** Once every value is invalid, approve and execute the coordinated purge — `git filter-repo` over all refs, coordinated force-push, Git host cached-object expiry and remote-branch cleanup — as its own change record with its own review.
3. **Then re-verify.** Re-run the baseline scan and confirm it is clean, and confirm a synthetic canary is still caught, so the gate is demonstrably live rather than merely quiet.
4. **Then close SEC-001, SEC-012 and SEC-013** with the evidence of each provider's rejection of the old value.

Until step 2 is complete, the `secret-history-scan` job will keep failing on every branch-creation push. That is the gate doing its job.

### Changes made to the scanner configuration in this change set

None. The scanner version, image digest, configuration and rules are unchanged, the job still fails on any finding, and no allowlist or path exclusion was added. The only CI changes are:

- `secret-candidate-scan`, a new **additive** job that always scans exactly the commits a candidate introduces — including on a branch-creation push, where the merge base against the target branch is used because no before-SHA exists. It uses the same pinned scanner and the same configuration, and it does not replace or relax the baseline job.
- `test/security-tooling-contract.test.mjs`, which now asserts that neither scan can be weakened into failing open: same pinned digest, same configuration, no `allow_failure`, no `|| true`, no `--exit-code 0`, no `.gitleaksignore`, no `--exclude-path`, and no allowlist in `.gitleaks.toml`.

## Current-tree scan

- No private-key material, cloud access keys, provider tokens or service-role JWTs in tracked text files.
- The only JWT-shaped value is the anon key above.
- `artifacts/**/*.json` contain contract bytecode, not credentials.
- `.env` is ignored by `.gitignore`; only `.env.example` files are tracked.

## False positives reviewed

- `node_modules/solc/soljson.js` and `node_modules/dotenv/README*.md` appear in old history because `node_modules` was once committed. The matches are vendor test fixtures and documentation examples, not live credentials.
- `sk-improvement-proposal…` matched the generic `sk-` pattern; it is a word, not a key.
- Contract bytecode matches the hex-key pattern but is public bytecode.

## CI secret handling

- `.gitlab-ci.yml` uses protected variables (`SUPABASE_TEST_URL`, `SUPABASE_TEST_ANON_KEY`, `SUPABASE_TEST_SERVICE_ROLE_KEY`, `SUPABASE_TEST_PROJECT_REF`, Peekaboo credentials) and a manual, `allow_failure: false` live gate.
- The `authenticated-candidate-gates` job is `allow_failure: false` and runs only from a protected `main` pipeline, so the protected Peekaboo credentials are never exposed to a merge-request pipeline.
- No secret values are echoed by the reviewed scripts. The secret scans run with `--redact`.
- `secret-history-scan` is the repository baseline gate; `secret-candidate-scan` is the additive candidate-introduced gate. Both are pinned by version and image digest, both use `.gitleaks.toml` without an allowlist, and both fail on any finding.
- `security-audit` runs `npm audit`; `sast-semgrep` and `dependency-vulnerability-scan` run the pinned SAST and image scans.

## Approval needed

Credential rotation and history rewrite are **not** performed by this assessment. They require the founder/owner to complete the containment register actions, coordinate rotation order, wallet movement and force-push timing.
