# Accepted quote handoff

Enerlectra does not size a system, author or issue a quote, send it for
signature, or verify external acceptance automatically. A connector or a
reviewed export can deliver the same bounded v1 quote envelope. The sample in
`docs/examples/accepted-quote-handoff.v1.json` is synthetic. A tool that exports
another shape needs an adapter; the native screens do not branch on provider.

1. Open an existing agreement or installation that already has a customer and site.
2. Open **Accepted quote**, select a v1 export, and check the exact revision and
   acceptance reference against the original. Confirm the customer and site.
3. Link that revision. From Installation, **Find quotes on matching agreements**
   reuses already-reviewed evidence for the same customer and site without re-upload.
4. Separately record the equipment actually installed during Installation and
   Commissioning. This snapshot is not asset, warranty, payment or contract-approval evidence.

History preserves up to twelve immutable quote revisions per record. Duplicate
imports do not multiply links. A different payload using the same source,
quote ID and revision is rejected, and stale edits require a reload. The
source remains external and the display identifies its source, acceptance
reference, who linked it in the audit data, and the version. We retain only
the agreed scope reference and equipment list, not pricing or personal contact
data from an export. No new capability or database migration is introduced.


## Local browser regression

From the repo root with client dependencies installed, use a disposable
tool directory (do not install browser dependencies into the product):

```sh
tools_dir="$(mktemp -d)"
npm install --prefix "$tools_dir" --ignore-scripts --no-fund --no-audit \
  @sparticuz/chromium@141.0.0 playwright-core@1.56.1
QUOTE_BROWSER_TOOLS_DIR="$tools_dir" node test/accepted-quote-local-browser.mjs
```

This exercises the native Installation screen with a stub API and synthetic
identity. It checks that fetching an older page exposes the next agreement,
and that a save keeps the panel open and the confirmation visible while the
saved record refreshes and after it returns. It is not a Peekaboo sign-in or
live quoting-provider test.
