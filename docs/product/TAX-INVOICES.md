# Tax invoices (ZRA Smart Invoice, through DigiTax)

DigiTax is the certified system. Enerlectra sends it the invoice a business already raised in Quotes & invoices and brings ZRA's receipt back onto it. Enerlectra is not a certified invoicing system and never says so.

## How it works

1. **Settings → Connections → DigiTax.** Each business enters its own key once. It is tried with DigiTax, stored encrypted and never shown again.
2. **On the invoice.** Each product or kind of work is matched once to ZRA's own list, with its VAT type, unit and country. The customer's TPIN is kept on the customer. A person presses send.
3. **By itself.** A worker matches stock, sends the invoice and asks for the result until ZRA's receipt arrives. DigiTax does not say when ZRA refuses, and does not sign its callbacks, so Enerlectra asks and accepts no callback.
4. **Home and Ellie** show invoices not yet sent and ones that did not go through, and open that section. Ellie sends nothing.

## Rules that must hold

- **Registered means ZRA's receipt is back.** "Sent" and "waiting" are never shown as done.
- **Never twice.** After a lost reply the worker looks for its own invoice before sending again. One worker at a time holds a connection.
- **Numbers.** We send `INV-0004-9A15`: our number and four characters of the connection. On 31 December 2026 ZRA's test system refused `INV-0001` to `INV-0005` and `INV-1`, with no reason, although DigiTax had accepted them; unusual numbers passed with the same contents. The likely cause is that the shared test taxpayer had used them before. A retry after a refusal takes a new number.
- **Exact amounts.** ZRA wants prices including VAT. The unit price is rounded up to four decimals and a discount smaller than one ngwee per unit brings the line to exactly the invoiced amount.
- **Stock.** ZRA's count follows our stock: received goods go up, losses go down, a sale counts once whether or not it was handed over. An invoice for more than is held is not sent.
- **Credit notes are off.** ZRA's test system refused all eight we tried. Until one is accepted, an invoice registered for real cannot be voided or credited in Enerlectra. Test registrations lock nothing.

## Switches

All off by default. Apply migration 298 first.

| Setting | Effect |
|---|---|
| `TAX_INVOICES_PREVIEW_ORGANIZATION_ID` | On for one workspace |
| `TAX_INVOICES_ENABLED=true` | On for everyone |
| `TAX_INVOICES_LIVE_ORGANIZATION_IDS` | Workspaces that may use a real DigiTax business. Any other real key is refused |
| `DISABLE_TAX_INVOICE_WORKER=true` | Stops sending; screens stay |

## Not supported yet

Credit notes, exports, sales on a local purchase order, minimum taxable value, turnover tax, and invoices more than 29 days old.

## Evidence on 31 December 2026

- **Real DigiTax and ZRA test system, local database:** the full journey through the app at phone width, from entering the key to a printed invoice whose code reads back as ZRA's address. Also lost replies for the item, stock and sale, an unreachable service, a number already used, three workers at once, and a genuine ZRA refusal corrected and sent again.
- **Copy of DigiTax (`test/support/digitax-sandbox.mjs`), local database:** `test/tax-invoices.live.test.mjs`, adding slow confirmation, a revoked key, a real key refused, rate limits, permissions and separation between businesses.
- **Not proven:** any real tax invoice, a real DigiTax business, credit notes, the hosted test database, production.

To repeat against the real test system, set `DIGITAX_REAL_SANDBOX=true` and `DIGITAX_TEST_KEY` with the live-test database settings. Each run leaves test invoices in that DigiTax test business. The refusal case needs a number ZRA has seen and DigiTax has not: set `DIGITAX_USED_NUMBER`.
