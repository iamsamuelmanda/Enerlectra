# NPM audit exception: picomatch GHSA-fc5q-39xc-vjpf

**Status:** Temporary, narrowly scoped exception; not a vulnerability fix.

The 2026-11-17 security-audit pipeline failed because the npm dependency trees include picomatch versions affected by GHSA-fc5q-39xc-vjpf (CVE-2026-112366), a high-severity ReDoS in repeated single-branch extglob parsing.

At the time this exception was added, the upstream GitHub advisory did not publish a patched version. The available `npm audit fix --force` recommendation proposed downgrading Vite to 6.2.7, a breaking toolchain downgrade that does not establish that the vulnerable picomatch code is fixed. The upstream picomatch discussion also documents that related proposed changes do not comprehensively close the reported ReDoS shapes.

The affected dependency paths are build/tooling dependencies (Vite, Tailwind CSS, and their glob-watching/transitive packages). Enerlectra does not intentionally accept attacker-controlled glob patterns in its application request paths. This reduces direct exploitability in the production application but does not make the dependency safe.

The CI audit gate therefore permits **only** GHSA-fc5q-39xc-vjpf and only when every advisory path in that workspace resolves exclusively to picomatch / that exact advisory. All other advisories, severities, audit execution failures, or unexpected dependency paths continue to fail the job.

## Exit criteria

1. Upgrade picomatch to a maintainer-released version explicitly fixed for GHSA-fc5q-39xc-vjpf.
2. Remove the exception and its special-case logic from `scripts/ci/npm-audit-gate.mjs`.
3. Confirm root, client, and enerlectra-core `npm audit` checks pass without exceptions.

Do not use `npm audit fix --force` as a substitute for verifying the patched dependency and toolchain compatibility.
