# Ellie programme: 20-section coverage and release gates

This crosswalk tracks the founder's full completion programme. A branch, a simulated integration or a passing unit test is not evidence that Ellie works in the live application. Use **verified**, **partial**, **failed** or **blocked** for each acceptance criterion only with its evidence level and exact revision. Open release gates are not waivers.

| Section | Implementation or proof still required |
| --- | --- |
| 1. Mission | Demonstrate useful intelligence at Home with no Ellie conversation initiated. |
| 2. Product context | Preserve native workflows and show a material non-PAYGo journey; no hard-coded business model. |
| 3. Live findings | Re-test no shared writes, consistent attention, grounding, navigation and actual outcomes against the authenticated candidate. !309 shipped the chat, attention and record-link fixes. See the dated evidence checkpoint below. |
| 4. Baseline | Reconcile the deployed app and schema with source, especially !299 to !302. Keep the canonical context, tenant resolver, event scheduler, initiative store and reviewed execution path. |
| 5. Correctness first | !309 guards ordinary chat, distinguishes attention counts and links to current open situations and work. Explicit Propose/Execute/Verify, domain source links and the full permission matrix remain open. |
| 6. Eight systems | Verify awareness, context, observation, reasoning, attention, execution, verification and learning as distinct handoffs on the same operational facts. |
| 7. Lifecycle | Start from a durable event; continue with the model unavailable, evidence missing or a worker interrupted; prove replay, failure and recovery. |
| 8. Presence | Surface relevant intelligence on Home, at operational records and in capabilities. Keep the dedicated workspace for deeper investigation, not as the sole entry point. |
| 9. Architecture | Native records stay authoritative; initiative and notification projections retain provenance. Do not introduce a parallel runtime or data model. |
| 10. First workflow | Record and observe a synthetic missing-token report. Separately test reported payment, verified settlement, generation, delivery and restored service. Use simulated provider events only where necessary and label them. |
| 11. Generalisation | Repeat through commissioning handover or maintenance. Treat any missing domain operation as a dependency, not as completed functionality. |
| 12. Performance and cost | Measure processing delay, retry/replay and inference calls. Keep existing hosting/plan and do not introduce ongoing model invocations for deterministic detection. |
| 13. Security and governance | Recheck membership/permission, source, approval, revocation, audit and retry/idempotency in isolated fixtures. Keep ordinary chat free of shared writes when integrating native proposal tools. |
| 14. Experience | Solve access, responsibility, sourcing, review and recovery before visual redesign. Test layouts and the accessible link/action states on desktop, tablet and mobile. |
| 15. Verification | Capture isolated browser evidence, before/after records, receipts and errors with synthetic data. Distinguish source, unit, authenticated, live and simulated evidence. |
| 16. Acceptance criteria | The companion 10-criterion register maps outcomes to proof. No criterion is closed based only on this crosswalk. |
| 17. Integration | Use small branches and exact-SHA CI. Coordinate overlapping handlers and tests with !300/!301; no protected-branch, migration or release bypass. |
| 18. Priorities | Trust first; event-to-Home next; then contextual surfaces, reviewed execution, independent outcome verification, learning and cross-domain proof. |
| 19. Reporting | Record verified results and genuine blockers in one consolidated handoff after acceptance. Do not ask for routine permission or present local checks as deploys. |
| 20. Success | Evaluate the completed demo from the operator's point of view: same business record, right owner, supported intervention, verified outcome and useful later recall. |

## Existing no-chat route to reuse

- The customer issue transaction writes a reported observation and `CUSTOMER_OPERATIONAL_ISSUE_REPORTED` event along with its situation. A report is not settlement or token delivery evidence.
- The runtime reloads triggering events with tenant context and has an initiative projector that deduplicates by tenant and source. !309 now displays the permissioned native-event projection on Home. Do not count the reporter-created situation alone as proof that Ellie independently observed it.
- The first vertical slice should reuse this path: recorded synthetic report → durable worker run → deduplicated initiative with linked evidence → permissioned Home presentation. Verify assigned and unassigned cases, repeat delivery, restricted roles and read-only browsing.
- Source inspection has not established a canonical provider-backed token-delivery or restored-service state in the tested app. For those steps use independent samples, verify unknown/conflicting outcomes as such, and never perform real token delivery or infer restored service from task completion. This is also not authorization to change Render Free settings.

## Source navigation increment

The conversation-history response resolves currently accessible references from native situations/work items, not from model-generated URLs. It degrades without blocking chat if a record is closed, deleted, restricted, unsupported or temporarily unavailable. Situation detail can select the exact open record within the same tenant rather than relying on the latest 50. Closed situation details, links into native domain evidence/connectors, clickable evidence outside chat and authenticated device QA are still separate release gates.

## Evidence checkpoint — 8 December 2026

- **Verified in authenticated Peekaboo:** [!309 candidate job](https://gitlab.com/iamsamuelmanda/Enerlectra/-/jobs/18699317415) at `c231ae2c` passed the reported missing-token flow from a fresh synthetic report to work history, the real worker, one Home API item, and the existing work record. Replay and a foreign organisation did not duplicate or see the card. No chat was opened.
- **Verified in production:** `3e32c046` deployed; a read-only browser check opened the existing sample case via the ordinary Home shortcut without chat. This did not replay a new production event or prove provider delivery.
- **In verification:** !312 adds a payment-only closure guard. Its protected fixture exercises a rejected receipt-only closure and a separately simulated restoration record. Even if green, that is not verified delivery or service restoration by a provider.
- **New non-PAYGo acceptance test:** native Monitoring alert → its own existing investigation work → canonical work-history event → deterministic worker → one same-tenant Home item → ordinary work completion removes the item while the source alert stays unresolved. The test uses no model or external providers and is not credited until the protected Peekaboo gate runs.
- **Still open before claiming programme completion:** explicit proposal and governed execution integration without weakening read-only chat, authoritative PAYGo token/delivery and restored-service sources, verified learning reused in a new case, authenticated device coverage, and cost/recovery measurements. Keep these open even if all standing CI jobs are green.

## Contextual recall: release acceptance

The background worker derives search terms from provenance-checked event and native work categories, and scope from matching resource IDs the actor may read. It does not fall back to organisation-wide searches when there is no verified, relevant event. Candidate unit tests contrast Monitoring and Warranty and exclude out-of-scope, contradicted, expired, unverified or unbound outcomes. Chat retrieval and write authority are unchanged.

Do not claim background outcome reuse until the protected test proves a later native event recalls a matching, independently verified outcome, excludes a different resource and another organisation, and does not copy the earlier case's decision. Historical receipt-derived outcomes can lack resource scope; do not attach guessed scope or automatically reuse them. Native execution adapters and binding new verified outcomes to authoritative records remain separate acceptance steps.
