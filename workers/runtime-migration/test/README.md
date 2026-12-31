# Local-only Cloudflare proof suite

Run from the repository root after installing the lockfile:

```sh
npm ci --no-audit --no-fund
npm run verify:cloudflare-local
```

Miniflare 5.20261208.1 and PGlite 0.3.14 are exact development dependencies.
The existing locked esbuild 0.28.2 builds the same production Worker entrypoints.
Wrangler is not required by these tests and is deliberately not added as a runtime
or new CI dependency. The test-only GitHub workflow, restricted to a push of the named candidate branch, runs
this exact command; it does not modify candidate/Peekaboo release gates.

Every provider/SQL HTTP response is fixture-controlled in Miniflare. The SQL
fixtures execute the actual checked-in canonical migration subsets and candidate
SQL in an in-memory PGlite database, with explicitly minimal parent-table
fixtures. The learning fixture stubs lower-level learning/pulse routines; the
Gmail and integration-event Worker HTTP fixtures are separately cross-checked
with their real database SQL tests. The equipment adapter reads one synthetic
Victron site with no faults; the existing alert write path is checked separately.
The Ellie test-only handler is compiled separately and is not part of the
production Worker export. Prototype SQL is intentionally out of the canonical
migration path and unnumbered.

Covered: all eight dedicated queue entrypoints, lease ownership/recovery,
retry and duplicate execution, credential/source hash invalidation,
Cross-tenant denial, canonical payment ledger idempotency, raw webhook signature
preservation, approval-safe proposals, public/private routing and shared
rate limiting over two Worker instances. The tests never need real keys,
an account, network services, shared Peekaboo or production.

Not covered: actual commercial providers, live customer flows, hosted Cloudflare
billing/CPU/memory limits, a full installed database schema, throwing a real
provider before receipt reconciliation, protected hosted release verification.
These are necessary later before a live cutover. Passing this workflow is only
a local compatibility proof, not a production release authorization.
