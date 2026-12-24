# Dependency and CI security assessment

**Date:** 2026-12-04  
**Baseline:** `origin/main` @ `280dc2fa4`

## Dependency audit

| Workspace | Command | Result |
|---|---|---|
| root | `npm audit --json` | 0 vulnerabilities |
| `client` | `npm audit --json` | 0 vulnerabilities |
| `enerlectra-core` | `npm audit --json` | 0 vulnerabilities |

The repository's `scripts/ci/npm-audit-gate.mjs` audits all three workspaces and fails on any advisory except the documented upstream picomatch exception. That exception was not triggered in this run.

**Assessment:** no dependency remediation is required at this baseline. Do not perform indiscriminate upgrades. Dependabot branches exist and should be reviewed individually, not merged wholesale.

## Obsolete runtime dependency removal (2026-12-04)

The blockchain and Anthropic prototype components are retired product features. Their runtime footprint was removed rather than modernised:

- Deleted the unreferenced `server/src/controllers/simulation.controller.ts` and `server/src/routes/simulation.ts`. `server/src/index.ts` never mounted the simulation router, so no API changed.
- Removed `@anthropic-ai/sdk`, `ethers` and all Hardhat/Web3 packages from root `package.json`; the lockfile no longer contains them. A source scan confirms no remaining `server/` or `client/` import.
- Deleted `contracts/EnergyToken.sol`, `contracts/EnergyTrading.sol`, the tracked Hardhat `artifacts/`, `hardhat.config.cjs`, the Solidity cache, the legacy Hardhat deployment/CI fix scripts, the Anthropic simulation guide, the obsolete free-tier setup guide and the inert `backup_20251207` server copy.
- Removed `ANTHROPIC_API_KEY` from both `docker-compose.yml` services. The community participation agreement and all supported Lenco payment code are retained.
- Server and client typechecks pass after removal; the regression contract asserts the retired dependencies and paths stay absent.

## Tooling inventory

| Tool | Present | Used | Pin |
|---|---|---|---|
| `npm audit` | yes | `security-audit` CI job | lockfile |
| `frontend-security-gate.mjs` | yes | `client-checks` job | repository |
| Gitleaks | yes | `secret-history-scan` job (full history) | `v8.30.1` + digest |
| Semgrep | yes | `sast-semgrep` job (`p/default`, `p/secrets`, ERROR only) | `1.188.0` + digest |
| Trivy | yes | `dependency-vulnerability-scan` job (lockfiles) | `0.77.0` + digest |
| OWASP ZAP | yes | `dast-zap-baseline` job (manual, main-only) | `2.17.1` + digest |
| Supabase Security Advisor | available in the platform | reviewed manually where relevant | n/a |

All four additions are free/open-source, run in official upstream images pinned by both version tag and digest, and receive no application secrets or production credentials. Gitleaks and Semgrep are blocking on the rules stated below. Trivy is advisory because the shared GitLab runner repeatedly ran out of disk while expanding the vulnerability DB; `security-audit` (`npm audit`) remains the required dependency gate. ZAP is manual and advisory until its first baseline is triaged. None of these can weaken the existing `authenticated-live-gates` job.

### What each scanner covers

- **Gitleaks:** `GIT_DEPTH: "0"` with `.gitleaks.toml`. Coverage is explicit: merge requests scan `CI_MERGE_REQUEST_DIFF_BASE_SHA..CI_COMMIT_SHA` (all source commits); direct pushes scan `CI_COMMIT_BEFORE_SHA..CI_COMMIT_SHA` (all pushed commits, including a merge commit's merged range); when the before-SHA is zero/unknown, the job scans the full reachable history rather than only the last commit. The known SEC-001/SEC-012 historical commits are allowlisted by commit only, so the same values in a new commit still fail. This is the control that would have caught the original `.env` commit.
- **Semgrep:** server, client and shared code, excluding dependencies and two retired prototype scripts (`test-production.js`, `test-database-security-simple.js`). It fails only on `ERROR` severity. The first run found two real production findings, both fixed: an unvalidated GCM auth-tag length and a dynamic-property write that the rule could not reason about.
- **Trivy:** dependency lockfiles for the root, client and core workspaces, reporting fixed `HIGH`/`CRITICAL` advisories. It reported 0 findings at this baseline. The job is advisory because the shared runner failed with `no space left on device` while writing the ~1 GB expanded DB; make it blocking once a runner with adequate disk is available. Image scanning remains low value because Render builds from source rather than deploying a container image.
- **OWASP ZAP:** manual baseline restricted to main and requiring protected variables. The job now requires `DAST_ALLOWED_HOST` and refuses to run unless the parsed target hostname equals that single approved non-production host; it also explicitly refuses `enerlectra.com`, `www.enerlectra.com`, `app.enerlectra.com` and `enerlectra.onrender.com`. This makes production or arbitrary third-party scanning a hard failure, not an operator mistake. It is not part of the routine required path and must be coordinated with the live-gate programme.

### Trivy runner disk investigation

No new spending was requested. The failure is reproducible from the job design and the shared-runner behaviour observed in pipeline **#4666** (job `dependency-vulnerability-scan`, 2026-12-04): Trivy failed with `write /builds/.../.trivy-cache/db/trivy.db: no space left on device` while expanding the vulnerability database. The job already deletes `TRIVY_CACHE_DIR` before running and keeps the DB out of the GitLab cache, so the remaining constraint is the runner's free disk rather than stale cache. Options in order of preference: (1) keep Trivy advisory and rely on `npm audit` as the required dependency gate; (2) move the job to a runner with sufficient ephemeral disk when one is available; (3) add a dedicated, disposable runner tag. Until then, do not promote Trivy to blocking and do not disable `npm audit`.

## CI gates

`.gitlab-ci.yml`:

- `root-tests` → `npm ci`, full test suite, server typecheck.
- `core-checks` → build `enerlectra-core`.
- `client-checks` → typecheck client, build client, `frontend-security-gate.mjs`, workspace gate.
- `security-audit` → dependency audit.
- `secret-history-scan` → Gitleaks over full history with the reviewed allowlist.
- `sast-semgrep` → Semgrep ERROR findings.
- `dependency-vulnerability-scan` → advisory Trivy lockfile scan (runner disk constraint); `security-audit` remains the required dependency gate.
- `dast-zap-baseline` → manual, main-only, advisory until triaged; host allowlist plus production-host refusal guard.
- `authenticated-live-gates` → manual, `allow_failure: false`, protected Peekaboo credentials, `resource_group: enerlectra-heavy-verification` (shared with the candidate gate, root-tests and client-checks so browser checks never compete for the one runner).
- `authenticated-candidate-gates` → manual, `allow_failure: true` (feature-branch convenience).

Pipeline **#4634** (`280dc2fa4`, main): `client-checks`, `core-checks` and `root-tests` succeeded; `authenticated-live-gates` was manual and not triggered.

Pipeline **#4666** (`d1703102`, MR !292, 2026-12-04): `root-tests`, `core-checks`, `client-checks`, `security-audit`, `secret-history-scan` and `sast-semgrep` all **succeeded**. `dependency-vulnerability-scan` failed only because the shared runner ran out of disk while expanding the DB; it is advisory and did not fail the pipeline.

Pipeline **#4667** (`33ca4e40`, docs follow-up): `root-tests`, `core-checks` and `security-audit`/scanner jobs succeeded. The first `client-checks` run failed on a transient `registry.npmjs.org` `EAI_AGAIN` during the redundant `npm ci` in `build:client`; retrying the pipeline succeeded. The same retry also let Trivy complete successfully, confirming the advisory failure is runner-capacity flakiness rather than a scanner defect. `authenticated-live-gates` is manual and **not triggered**. It must not be bypassed, weakened or triggered without coordination with the operational programme.

## Supply-chain observations

- `render.yaml` builds with `npm ci` (lockfile-enforced) and `npm run build:client`.
- Vercel builds the client from the same lockfile.
- CI actions in `.github/workflows` are GitHub-managed actions; Dependabot branches propose major-version bumps. Review each before merge.
- No container image is built or deployed by the application CI itself; Render builds from source. Trivy image scanning therefore has limited value until the deployment model changes.
- MCP/agent tooling is not added to the production runtime by this assessment.

## Recommendations (prioritised)

1. **Gitleaks is now a blocking CI job** with a commit allowlist for the known historical exposure. Remove allowlist entries only after rotation and the coordinated history purge.
2. **Semgrep is now a blocking SAST job** on ERROR findings. Triage remaining warnings and promote selected rules over time.
3. **Trivy is available as an advisory dependency scan** for fixed HIGH/CRITICAL advisories; promote it to blocking when the runner has enough disk. `npm audit` remains required.
4. **ZAP baseline is available manually** against the designated non-production environment; keep it scoped and rate-limited, and coordinate with the protected live gates.
5. Operational metadata is now token-gated in the API (`/metrics`, `/api/docs`) in addition to any proxy restriction.
6. Do not add arbitrary agent skills, MCP servers or executables; pin and review any future tool.

## Evidence commands

```bash
npm audit --json
npm --prefix client audit --json
npm --prefix enerlectra-core audit --json
gitleaks detect --source . --config .gitleaks.toml --redact
semgrep scan --config p/default --config p/secrets --severity ERROR --error .
trivy fs --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed .
```

All three returned `{"info":0,"low":0,"moderate":0,"high":0,"critical":0,"total":0}`.
