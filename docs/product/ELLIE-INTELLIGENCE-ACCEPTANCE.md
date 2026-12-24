# Ellie organisational intelligence: acceptance register

The acceptance test is whether an organisation benefits on a day when nobody opens Ellie. Local source and test evidence do not establish deployment, authenticated live operation or provider outcomes.

## Baseline and integration

First increment based on `main` at `26a990d8`. The existing tenant resolver, canonical context builder, event and schedule processing, initiative and notification projections, proposal/review pipeline and verification/learning routes are the reuse points. Their existence is not proof that the full lifecycle runs in production. No second runtime or migration is introduced by this increment.

The active migration 203 release (!299), native execution (!300), connected tools (!301) and worker permissions (!302) are separate release tracks. !300 overlaps the conversation handler and introduces a model-facing proposal writer. When reconciling, keep ordinary conversation free of shared writes **including tool calls**. Enable a proposal writer only in a separate, explicit action flow, with authority checked before any proposal can be saved. No integration branch was altered here.

## Current increment: conversation trust

`POST /api/intelligence/ellie` previously treated a model-selected situation as permission to attach a shared recommendation. The endpoint now writes only existing actor-scoped chat history and its delivery state. A one-off question writes nothing. Grounded case and evidence references still pass through canonical validation; ideas can be explained in the answer without creating a proposal or durable learning. Generation permission remains required. Explicit approval, execution, feedback and verified-learning routes retain their current responsibilities.

## Acceptance register

| Requirement | Evidence or remaining release gate |
| --- | --- |
| 1. Detect a meaningful exception without a prompt | Verified in Peekaboo at exact-head !309: the synthetic report reached one Home API item after the worker, without chat. A new production event was not exercised. |
| 2. Understand business context | Partial: live sample answers connected records. Prove authoritative customer, entitlement, payment and service relationships through the same background pipeline. |
| 3. Separate confirmed, reported, inferred, conflicting and missing information | Partial: reported payment distinguished from verified payment in live QA. Add conflicting evidence, stale source and missing data coverage. |
| 4. Provide permission-aware, navigable evidence | Partial: authorised references retained in the first fix; human-facing links, inaccessible/deleted record fallback and device testing remain. |
| 5. Identify the right owner | Pending: test assigned, unassigned, restricted and role-appropriate routing from an actual operational event. |
| 6. Avoid duplicate alerts or situations | Partial: exact !309 replay did not duplicate the Home item; older-trigger persistence passed unit tests. Acknowledgement, deferral and verified closure remain open. |
| 7. Keep ordinary chat read-only | Local route tests with real Express handler, synthetic tenant data and stub inference. Verify current head in CI and in an authenticated isolated environment before claiming live completion. |
| 8. Govern proposals and execution | Pending: integrate with the existing reviewed action path, re-check authority and approval at execution, and test idempotency and revocation. No production actions for testing. |
| 9. Verify actual outcomes | Pending: distinguish payment verification, token generation, delivery and service restoration. Verify success, failure, contradiction and inconclusive results; no completion based on task status alone. |
| 10. Reuse verified learning | Pending: show permissioned retention, invalidation and meaningful reuse on a subsequent case, without changing policy or authority. |

## Remaining integration work

1. Reconcile Home and Ellie attention semantics against the same authoritative data; do not count situation-linked operations as standalone routine work or create duplicates to make counts agree. Add record links derived from validated records, not model-provided URLs.
2. Trace one no-chat exception to Home and its originating record. Use existing events, deterministic rules, retries and role routing before adding inference. Then validate device layouts and that native workflows remain independently usable.
3. Follow that same synthetic case through an explicit proposal, scoped approval, safe execution, independent verification, and evidence-backed learning. Treat simulated integrations as simulated. Check offline/inference failure and recovery, and distinguish delayed observations from fresh ones on the current hosting plan.
4. Prove a materially different operational workflow (for example, commissioning handover or overdue maintenance), measure inference and attention burden, and only then use the results to inform Connected Precision. Use no new recurring spend or production configuration changes without approval.
