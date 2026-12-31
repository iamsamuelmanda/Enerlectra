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
- **Credit notes are off.** ZRA's test system refused all 19 we tried, whatever the reason, date, currency or VAT type, for goods and for services. On one and the same sale it accepted a debit note and refused a credit note with the same item, amount and VAT, so the sale and the item are not the cause. DigiTax still adds the goods back to its own count when ZRA refuses the credit note; our hourly count puts that right. Until one is accepted, an invoice registered for real cannot be voided or credited in Enerlectra. Test registrations lock nothing. DigiTax has acknowledged that its test system is inconsistent here, so **do not send it more credit notes**. The app has no code that sends one: that part is still to be built, disabled for real use, once DigiTax confirms how it should work.

## Supplier bills and imports

A supplier's tax invoice reaches ZRA with our TPIN on it, and so does an import entry. They appear in Stock, under **Buying from suppliers**, and on Home for people who can buy.

- **A person answers each one.** Accept it for the goods that arrived, or refuse it with a reason. Nothing is accepted automatically. Suggested orders and products are only suggestions.
- **Only what arrived counts.** An accepted quantity cannot be more than was received on that order and is not on another bill. Being billed for more than arrived is said plainly.
- **Stock is never counted twice.** DigiTax adds accepted goods to its own count and skips a line it already linked. After that, its count is matched to our shelf. If the hourly count already reported the goods as an adjustment, that adjustment is taken back.
- **Done means read back.** An answer shows as accepted or refused only after DigiTax's own record says so. A lost reply is checked before anything is repeated.
- Bills more than 30 days older than the connection, and ones already answered on DigiTax's site, are left alone.

**Not proven:** DigiTax's test business has no supplier bills or imports, and selling to our own TPIN did not make one appear. Reading its real purchase list works. Accepting, refusing and linking follow its documentation and were tested only against a copy of it. Ask DigiTax for a test bill and a test import before using this for real.

**Not built:** reporting purchases from suppliers who are not on Smart Invoice. The test system accepts them, but it also accepted the same supplier invoice number twice, so sending them safely needs its own duplicate check.

## VAT by date

- **The invoice's day in Zambia decides its rate.** Rates live in `vat_changes` (migration 299), not in code or on a screen.
- **Prepared is not in force.** 16.5% and the end of zero-rating, both from 1 January 2027, are stored as two separate prepared changes. Nothing uses them until the law's reference is recorded, and the app has no permission to do that.
- **What was issued stays.** Old lines are not rewritten. A credit note uses its invoice's rate, and crediting a line in parts gives back exactly what it charged. DigiTax's test system does the same, even after the product has been reclassified.
- **Zero-rated and exempt are kept apart** on every new line. Lines from before the change with 0% stay "not known" and are asked about when sent to ZRA.
- **No silent new totals.** A screen left open at the old rate is refused and shows the new total. A quote at an old rate has to be saved and sent again before it becomes an invoice.
- **Real invoices with standard VAT wait whenever the rate is in doubt.** DigiTax works VAT out itself and may switch before or after we do. From the day a prepared change is due until it is confirmed and `provider_ready_at` is set, they wait. Zero-rated, exempt and test invoices do not.
- **December invoices sent after a change also wait.** Whether DigiTax goes by the invoice date or the day it receives it has not been confirmed. Prove that before allowing them.
- **If the change does not become law on that day,** the database owner moves its date or removes the prepared row. Until then real invoices keep waiting.
- **Solar products are not reclassified for anyone.** A business chooses each product's VAT type. Ending the zero rate for energy-saving appliances stays unconfirmed until the legal product list is known.

To switch a change on, with approval, once the Act or Order is published (run as the database owner; use the start date the law gives):

```sql
select * from private.confirm_vat_change('STANDARD_RATE', '2027-01-01', '2027-01-01', 'Value Added Tax (Amendment) Act No. … of 2026');
select * from private.confirm_vat_change('ZERO_RATING_REVIEW', '2027-01-01', '2027-01-01', 'Statutory Instrument No. … of …');
update public.vat_changes set provider_ready_at = now() where kind = 'STANDARD_RATE' and effective_from = '2027-01-01'; -- only after DigiTax is seen charging it
```

The first two list invoices already issued under the old rule since the start date. Those need correcting with an accountant. After the second, products marked zero-rated are not filled in as zero-rated until someone chooses again.

**Ask an accountant:** which rate applies to goods handed over in December and invoiced in January. Enerlectra uses the invoice date.

## Switches

All off by default. Apply migrations 298, 299 and 300 first.

| Setting | Effect |
|---|---|
| `TAX_INVOICES_PREVIEW_ORGANIZATION_ID` | On for one workspace |
| `TAX_INVOICES_ENABLED=true` | On for everyone |
| `TAX_INVOICES_LIVE_ORGANIZATION_IDS` | Workspaces that may use a real DigiTax business. Any other real key is refused |
| `DISABLE_TAX_INVOICE_WORKER=true` | Stops sending; screens stay |

## Not supported yet

Credit notes, exports, sales on a local purchase order, minimum taxable value, turnover tax, and invoices more than 29 days old.

## What DigiTax told us (relayed by the product owner, 31 December 2026)

- One provider can manage many businesses, each issuing under its own tax identity. Here each business connects its own key, kept encrypted and separate.
- Their VAT change goes live at midnight. That is about their system. It is not proof of the law, nor of how they treat December invoices, so the waiting rules above stay.
- Real-use checks will be arranged with DigiTax. No commercial terms have been accepted, and no way of opening DigiTax accounts from Enerlectra is assumed.

## Evidence on 31 December 2026

- **Real DigiTax and ZRA test system, local database:** the full journey through the app at phone width, from entering the key to a printed invoice whose code reads back as ZRA's address. Also lost replies for the item, stock and sale, an unreachable service, a number already used, three workers at once, and a genuine ZRA refusal corrected and sent again.
- **Copy of DigiTax (`test/support/digitax-sandbox.mjs`), local database:** `test/tax-invoices.live.test.mjs`, adding slow confirmation, a revoked key, a real key refused, rate limits, permissions and separation between businesses.
- **Not proven:** any real tax invoice, a real DigiTax business, credit notes, the hosted test database, production.

To repeat against the real test system, set `DIGITAX_REAL_SANDBOX=true` and `DIGITAX_TEST_KEY` with the live-test database settings. Each run leaves test invoices in that DigiTax test business. The refusal case needs a number ZRA has seen and DigiTax has not: set `DIGITAX_USED_NUMBER`.
