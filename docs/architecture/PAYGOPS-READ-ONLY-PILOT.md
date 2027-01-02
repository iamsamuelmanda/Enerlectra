# PaygOps read-only pilot verification

The connector is implemented behind the authenticated native Payment Reconciliation endpoint, but disabled by default and not yet provider-verified. It does not create a merchant, use a live account, or modify a payment, repayment, settlement or device.

[PaygOps Community source at cdb33bbe](https://github.com/MasungaTech/PaygOps-Community/tree/cdb33bbe72d0bf2f63ad265da091212e6d80c773) defines the API used here. Run the published Community Docker Compose on an approved disposable test host, or use a provider-approved sandbox business. Do not reuse an administrator credential.

1. In the test instance, have the provider administrator make a normal API-key user with `ViewPayments` and `ViewClients` on the synthetic client group's operational scope. Do not give `AddPayments`, contract edit, token issuance, or device commands. Issue a short-lived token through the Community API-key flow (`POST /api/v1/api_key/request` from the normal user's authorized API-key credentials). Do not store the user's login credential in Enerlectra.
2. Seed one visible mobile-money payment linked to a posted test repayment, one visible client-linked payment without posted credit, and one transaction that is outside the scope. Seed independent simulated device data only if supported by the instance. Scoped Community `ViewPayments` omits orphaned records, so a missing result is not proof that no payment arrived. Keep the role narrow; validate truly orphaned cases against an independently authorized payment-rail record instead.
3. On staging, register a single reviewed PAYGOPS connection with read-only scope in the existing server-owned credential vault. The encrypted payload must contain `paygops_api_base` (the exact verified HTTPS `/api/v1` base), `paygops_scope` set to `VIEW_PAYMENTS_AND_CLIENTS`, and `paygops_read_token`. The app does not accept credentials or a provider endpoint from the case request. The sandbox DNS and egress destination must be reviewed before the provider token is used.
4. Stage an exact native open Payment Reconciliation case with provider key PAYGOPS, matching transaction reference, amount and currency, and an independently matched active native contract. Set deployment-owned `PAYGOPS_PILOT_CASE_BINDING` to the reviewed one-case map: organizationId, caseId, connectionId, contractId, PaygOps contractReference, nativeContractReference, walletOperator, transactionId, explicit UTC receptionFrom and receptionTo, exact apiBase, and UTC expiresAt no more than seven days ahead. All values are strings. Then turn `PAYGOPS_PILOT_READ_ENABLED=true` on the authorized staging deployment only. Default off is the release requirement.
5. Invoke `GET /api/capability-operations/payment-reconciliation/records/:caseId/paygops-evidence` from a genuinely signed-in authorized organization account, with no query parameters. Compare the source reference, operator, UTC reception, currency and amount plus the independently linked posted repayment. Repeat for a missing/blocked credit and an unverified device. Check the other organization and unprivileged role are denied. The response is current read evidence only and should leave the case open.
6. Test revocation or expiry and repeat the check. Keep the catalogue non-connectable until tenant-binding and real API fixture verification pass. No charge, repayment posting, reconciliation write, stock adjustment, token, device actions, or Ellie auto-registration is authorized by this work.

Provider wire requests: `GET /api/v1/payments` with explicit UTC from/to, wallet_operator, include_objects=true and bounded pagination; `GET /api/v1/contract_repayments` scoped to the reviewed contract reference. The individual payment lookup is deliberately not used, because Community requires `AddPayments` for it. A contract destination can indicate a pending payment, so the reader requires a current, positive, unreversed posted repayment tied to that exact destination. Neither record is proof of settlement or unlock.

Run the synthetic test set with `node --import tsx --test test/paygops-evidence-reader.test.mjs test/paygops-pilot-case-reader.test.mjs`. Tests use an in-memory mock API and do not represent real provider auth.

## Tried against PaygOps Community itself, 31 December 2026

Run locally from its public source (`28516512`) with its own practice data, on a network with no internet. This is the real software, but not a real business, a real mobile-money payment or a real device.

- **Worked:** a new customer, a deposit, installation, a repayment, and our reader signed in with PaygOps' own view-only role. That role was refused when it tried to add a payment.
- **Fixed:** a deposit that also buys time is stored as two repayments. The reader called that "not verified". Now it is credited when every part is.
- **The same payment sent twice** (same `transaction_id` and operator) is recorded and credited once. The second answer is 200, not 201.
- **A reversal waits for a person.** When the network takes money back, PaygOps notes it, but the payment and credit look unchanged until someone confirms it there, unless automatic reversal is switched on. Its API cannot list waiting reversals. Posted credit is therefore never proof the money was kept, and the screen says so. Once confirmed, the reader stops calling it credit.
- Our reader insists on a secure address, which the local copy does not have, so only the address was swapped in the test.

## Unlock codes and keys, tried the same day

The same local PaygOps, now with [OpenPAYGO's own token server](https://github.com/MasungaTech/openpaygo-docker) (`a7668dde`, library 0.5.5) and one practice device. Codes were checked with the OpenPAYGO library standing in for a device. No physical device was used, and Enerlectra makes and sends no codes.

### Codes

- **Worked:** installation gave a 21-day code and a repayment gave a 7-day code. Both opened the right number of days. Each code names the repayment it came from. Paying twice with the same reference made no second code.
- **Token server switched off:** PaygOps kept the payment (202) with no credit. Sending the same payment again once the server was back gave one credit and one code.
- **Token server's answer lost:** the customer's payment stayed stuck. The server had counted the days but failed every retry with 500, and moved its code counter on again. Asked directly for "7 more days", each failed retry also added 7 days to its record. A person has to sort this out. We must never retry a code request ourselves.
- **Reversal:** the contract's paid days moved back, but codes already issued stayed valid and no cancelling code was made. Taking money back does not lock the device.
- **Code times cannot be trusted.** This token server stamps every code with the time it started. Match a code by its repayment, never by time.

### Access

- A role with only `ViewPayments` and `ViewClients` can run our reader and is refused codes and adding payments. **PaygOps' ready-made view-only role can read unlock codes.** Do not use it.
- The narrow role cannot see a payment that has not reached a contract, so the stuck payment above reads "not found". That does not mean the customer did not pay.
- PaygOps' "API access only" kind of account was refused everything we need. Use an ordinary account.

### Keys

- Signing in with a username and password always gives a one-hour key. A longer `validity_seconds` is accepted and ignored.
- An administrator can make a key for that account lasting as long as they choose (5 seconds and one year both tried). An expired key is refused with 401.
- Changing the password does not stop existing keys. Setting the account's login end date to the past stops them at once.
- Sign-in requests are limited to 5 a minute for each username and 10 a minute for each address, which all businesses on one server would share.

**Renewal, proposed and not built:** never store a PaygOps password. The business's administrator makes a dedicated narrow account and a 90-day key, and enters it once in Settings. Enerlectra reads the key's end date, asks for a new one before then, and shows "reconnect" when it is refused. Disconnecting deletes our copy and tells the administrator to end that account.

None of this is proof with a real PaygOps business. Its hosted service may differ from the public version.
