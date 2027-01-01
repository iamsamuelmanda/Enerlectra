# Six-model readiness, 30 December 2026

**Finding: no model is ready for paying customers yet. Solar installer and distributor are the two closest to a pilot.** Both complete their whole journey in a disposable test copy of the product. Neither has been walked on the live product with these changes, and no real money has settled through Enerlectra.

Evidence words follow `AGENTS.md`. "Test copy" means the real server and a real database with every migration, made-up people and made-up goods. It is not proof of live use.

## Result by model

| Model | Whole journey, test copy | Live product | What stops a pilot |
|---|---|---|---|
| Solar installer | **Pass** | Not tested | Release of this work, a live walk-through, one real settled payment |
| Distributor | **Pass** | Not tested | Same three |
| O&M | **Partly.** People report faults and the work is followed to the end. Readings from equipment: not proven | Not tested | An authorised real installation; migration 291 on production |
| PAYGo | **Partly.** Plans, payments, days bought and credit running out work. Unlock tokens are typed in, not made | Not tested | Access to a token system (PaygOps or Angaza); a real mobile-money payment |
| Energy as a service | **Partly.** Fixed agreed payments work. Billing by power used: **fail, not built** | Not tested | A named meter and access to its readings; the business's billing rules |
| Mini-grid | **Fail for the core job.** Customers, faults and typed amounts work. Meters, tariffs and energy bills are not built | Not tested | A named meter or vending system and access to it; approved tariffs |

## Installer and distributor journeys

`test/business-journeys.live.test.mjs`. Every step goes through the same requests the screens use.

| Step | Installer | Distributor | Exceptions tried |
|---|---|---|---|
| Enquiry | Pass | Pass | The same person saved twice. The message was placed in the inbox by the test, not delivered by WhatsApp |
| Quote or invoice | Pass | Pass | Customer approves twice; invoice raised twice; same invoice saved twice |
| Goods not available | Pass | Pass | Two sold, one here; five sold, three here; fitting or handing over more than is held is refused and changes nothing |
| Supplier order | Pass | Pass | Part delivery |
| Install or hand over | Pass | Pass | Handover refused until the steps are done; repeated tap counts once |
| Safety checks | Pass | Not used | Failed check, retest, tester cannot sign off their own work |
| Payment | Pass | Pass | Part payment, repeated bank reference, more than is owed. Recorded by a person, not confirmed by a provider |
| Return and refund | Not tried | Pass | Faulty return stays off the shelf; refund stays on Home until recorded |
| Warranty and service | Pass | Pass | Failed visit, second visit, swap with no stock refused, repeated swap moves nothing more |

## What Ellie does

| | Sees it on Home | Prepares it | Carries it out after approval | Checks it was solved |
|---|---|---|---|---|
| Not enough stock for what is sold | Yes | Yes, the exact order | **Yes**, a draft supplier order, approved by a second person | **Yes**, against stock and orders, including part deliveries |
| New customer | New enquiry, yes | Yes | Yes (tested separately, not in these journeys) | No separate check |
| Quote, invoice, hand over, receive | Yes | Opens the filled-in form | No, a person presses the button | The item leaves Home only when the record changes |
| Payment owed | Yes | Writes the reminder | No, a person sends it | Only when the payment is recorded |
| Installation, safety checks, sign-off, servicing, refund, warranty | Yes | Opens the right record | No | The item leaves Home only when the record changes |

So Ellie closes the full loop for **one** kind of problem in these journeys: a stock shortage. For the rest she notices and guides. She sends nothing to a supplier: a person sends the approved order. Reviewed actions are switched off on production.

## Several models in one business

Pass in the test copy. One business with all six models on: one customer, one site, one shelf, one equipment record. The unit on a pay-as-you-go account cannot also be sold. A repeated fault is one alert and one case.

This test found a real fault: one bank transfer could be counted against an invoice **and** top up a pay-as-you-go account. Migration 297 stops it.

## The four other models

| Dependency | Built | Proven | Blocked by |
|---|---|---|---|
| O&M readings | Read-only Victron and Deye connections feeding one fault record | Both with made-up data. Victron: public demo and one empty real account. Deye: refusals only | An authorised real installation. Off on production |
| PAYGo tokens | Plans, accounts, payments, days bought, and a record of each token's last characters | Accounts and payments in the test copy | Enerlectra makes no tokens. The PaygOps reader is read-only, off, and never run against a PaygOps account |
| Mini-grid meters and tariffs | No meter, reading, tariff or energy-bill records. An old file, `server/src/routes/protocol.ts`, mentions readings but nothing loads it | Nothing | A named meter or vending system, access to it, and approved tariffs |
| Power bills from meters | Contracts with fixed agreed payments | Fixed payments in the test copy | Meter readings, as above, and each contract's price rules |

No stand-in was built for any of these.

## Gaps found and fixed

- Home and Ellie said nothing when more was sold than was in stock, unless a reorder level had been set.
- Home told people to hand over goods that were not there.
- Installation, safety checks, sign-off, overdue servicing and refunds were not reported.
- Home hid jobs, customer follow-ups and installation work the server had already found.
- Ellie's order ignored goods already sold. She also did not understand "batteries".
- A warranty swap was refused for a unit sold over the counter (migration 295).
- An approved action waited behind background analysis (migration 296).
- One payment could be counted in two work areas (migration 297).
- Starting-point wording promised tariff rules and power billing that do not exist.

Migrations 295 to 297 are on the shared test database, not on production. Production needs the owner's approval.

## Still open

- The live walk-through of both journeys, and of Ellie's four improvements.
- One real payment from customer to settlement.
- Izwe Pay has no connection. Lenco reports no way to add merchants by API. pawaPay's Zambia terms for several merchants are pending.
- No real provider statement has been imported.
- PAYGo: when a token system's reply is lost, a customer has paid and has no unlock code. Nobody is told.
- PAYGo: reversing a payment does not cancel a code already given. Both were found with the real PaygOps and OpenPAYGO software on a test machine, not with a live business.
- A visit moved in Google Calendar does not move in Enerlectra.
- Ordinary sales cannot be paid in planned instalments.
