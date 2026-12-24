# Native capability activation trace and acceptance

## Meaning of Save

The Settings selection is a draft until Save succeeds. The client sends the
existing `PUT /api/organization/context` request. Only an active member with
`organization.manage` may save. The server invokes
`server_update_organization_context`, which atomically upserts the supplied
organisation capability rows, updates the operating profile/policies and
records the audit entry. Omitted capability rows remain unchanged.

The persisted status `ENABLED` is an operational gate, not just a preference.
Every request resolves active membership, canonical role permissions and current
organisation capability rows. Only `ENABLED` keys enter the enabled set.
Generic domain endpoints and Collections reject disabled/configured operations
with `409 CAPABILITY_NOT_ENABLED`; permissions are checked separately.
Selection never grants a role, creates business records, authorizes a provider
account, starts a device, or completes a workflow.

Settings now selects only enabled records. Selecting a configured record and
saving promotes it to enabled. Saving the business profile sends no capability
changes. Save returns all persisted enabled keys, not only submitted keys or
configured keys. Home reloads its existing shared inventory after Save. Direct
work-area navigation loads the same organisation context rather than waiting
for a prior visit to Settings. In-flight requests retain their original
organisation; stale responses are discarded after a switch.

## State distinctions

| State | Actual meaning |
|---|---|
| Available | The shared registry describes implemented workflows. `AVAILABLE` means its advertised native scope exists; `PARTIAL` identifies implemented tasks plus known omissions. This is implementation coverage, not tenant health. |
| Enabled | Persisted `organization_capabilities.status = ENABLED`; domain access is permitted subject to role and operation validation. |
| Configured | Persisted `CONFIGURED`; setup is saved, but the key is excluded from enabled operations. Configuration is not evidence of activation. |
| Operational | An enabled, authorized operation has its required records, inputs and evidence and succeeds. Established per workflow, not inferred from a green selection. |
| Setup required | A missing permission, customer/site/equipment record, assignee, acceptance evidence or external consent prevents the requested task. An empty register alone is a valid empty state. |
| Degraded | A read/provider fails or its health is degraded. This is not a stored native capability activation status. Ellie source coverage reports unavailable data as unknown, never as zero. Provider health remains in the existing connection infrastructure. |

## All fourteen capabilities

All rows below have native operations after activation. None is selection-only.
The prerequisites describe the relevant operation, not mandatory dependencies
between capability keys. Foundational customer/site/equipment records are shared
resources: disabling a work area does not delete or universally lock these
records or independently authorized Work. Other enabled workflows can still
use them with the appropriate existing permissions.

| Capability | Registry coverage | Working native scope | Prerequisites and remaining scope |
|---|---|---|---|
| Customer management / Relationships | Available | Parties, relationship roles, customer records and relationship follow-ups | `relationship.read/write` for parties; `customer.read/write` for customers/follow-ups; active relationship types for role assignment. |
| Site management | Available | Sites, equipment and evidence-backed inspections | Site and asset permissions are separate; inspections require a saved site and inspection type. |
| Installation | Available | Orders, scheduling, crew/checklist and customer handover | Customer and site; scheduling owner/date; completed evidence-backed steps before named handover. Domain read is `site.read`; execution is `work.execute`. |
| Commissioning | Available | Runs, test attempts, retest and independent acceptance | Site, traceable tests and passing result; a different authorized manager must accept. Site read, work execution and manager acceptance are distinct rights. |
| Warranty | Partial | Equipment coverage, claim decisions, repairs and closure | Saved coverage/equipment for coverage-backed decisions and evidence. Automatic expiry notifications remain absent. |
| Maintenance | Available | Plans, recurrence, scheduled work and history | Site/type; a due date and repeat interval for recurring generation; authorized owner/work execution. |
| Field service | Partial | Scheduled visits, dispatch, technician acceptance and outcomes | Active technician, valid appointment window and assigned-person acceptance. Route optimization and offline work remain absent. |
| Payment reconciliation | Partial | Manual transaction/settlement comparison and evidenced decisions | Manager authority; reference, amount/currency and settlement evidence. Automatic bank/provider import and external resolution updates require further provider work. |
| Collections | Partial | Obligations, attempts, manual receipts, allocation and internal reminders | Manager authority, customer and valid amount/currency. Manual recording does not execute Mobile Money. Automatic customer reminders remain absent. |
| Customer support | Partial | Cases, recorded replies, resolution and closure | Customer/category; customer read and work execution. Provider message sending/sync is a separate connection-dependent path. |
| Remote service | Partial | Requests, attributed safety checks and recorded session outcomes | Site/equipment, manager authority, approval state and all seven required checks with evidence. Activation supplies no live remote transport/control. |
| Monitoring | Partial | Recorded events/alerts, resolution and linked follow-up work | Valid source/event/time/severity; site/equipment where linked; work authority for handoff. Live telemetry and alert preferences remain separate missing scope. |
| Contract management | Partial | Agreements, actions, amendments and renewals | Contract type, authorized manager, valid lifecycle/dates and evidence for completed actions. Automatic owner deadline notifications remain absent. |
| Portfolio reporting | Partial | Saved reports, live authorized counts, comparisons and CSV download | Valid measures/dimensions and read access plus enabled capabilities for selected source metrics; records for nonzero results. Scheduled delivery remains absent. |

## Ellie and shared infrastructure

The existing canonical tenant context carries persisted capability statuses and
the enabled subset. The same chat and organisation context use this information;
no second Ellie is introduced. Permission-scoped current states from native
domains are included only while the owning capability is enabled. Disabling
removes that current-state evidence; re-enabling restores access to retained
records. Older authorized conversation/audit history is not erased or rewritten.
Current state is explicitly not a device/payment execution receipt. Bounded
samples and missing data remain disclosed.

The existing observation worker separately reloads the same organisation
capability rows at observation time and includes their enabled subset in its
shared workspace inventory and operating context. Activation does not register
a new action adapter. Released autonomous execution remains the narrow approved
follow-up-work adapter; Ellie cannot autonomously execute all fourteen domain
operations merely because they are enabled. The parallel governed-action work
addresses that broader execution scope and has not been adopted here.

Home authorization now consumes the owning domain definitions already shared
with the API and Ellie. Relationships supports its existing party permission
as well as customer-domain access. Each sub-operation still enforces its own
rights. There is no new capability catalogue, permission grant or execution path.

## Parallel Ellie reconciliation

The laptop checkout at `~/Workstation/Development/Enerlectra` contains uncommitted
governed-action work, including migrations named
`191_organization_scoped_action_targets` and
`192_organization_capability_activation_execution`, followed by 193–196.
Released main already uses 191 for equipment handover and 192 for handover
corrections; their schema effects are present in production. The parallel
`capability_definitions` table is not present in production.

That work must be rebased onto current main, assigned non-colliding migration
versions, and reconciled with existing capability definitions and actual domain
permissions before release. Its proposed `installation.write` /
`commissioning.write` contracts, for example, cannot silently replace the
released `work.execute` boundary. It also overlaps Ellie routes/types,
organisational intelligence, Home, invocation and worker services. This change
does not copy, overwrite, deploy or renumber that unfinished checkout. It adds
no migration and does not make ordinary Settings activation an autonomous action.

## Acceptance evidence

The isolated authenticated fixture now activates all fourteen through the same
Settings API rather than service-role capability upserts. It checks configured
versus enabled states, fresh GET persistence, the Home inventory, direct domain
reads/writes, all fourteen complete lifecycle journeys, Ellie state/evidence,
deactivation, retained data after reactivation, organisation switching and
cross-tenant/role denial. The test database is explicitly restricted to the
designated Peekaboo project; no synthetic business records are added to production.

Focused tests additionally cover the actual Settings serializer, Save/reload
response consistency, canonical registry permissions and the delayed-auth
organisation-switch race. GitLab results and exact revision/release status are
recorded on MR !269. A prior fixture revision used an incorrect Ellie URL and
failed with 404; the fixture now uses the released mount
`/api/intelligence/ellie/organization`. Failure is not counted as acceptance.

These server and client checks do not establish physical-device testing or
provider-account execution. This audit introduces no layout redesign; its
Purpose, Agency and Responsibility decisions are accurate activation feedback,
independent profile saving, preserved records and explicit access boundaries.

The actual Console was also bundled into an isolated Firefox fixture, with
browser authentication/API responses replaced by synthetic local data. It
passed profile-only preservation, all-fourteen activation, persistence on a
fresh reload, Home destinations, direct reload of each of the fourteen work
areas, Alpha/Beta organisation switching, deactivation and disabled-state reload.
The final run reported no application JavaScript errors. Initial fixture runs
needed corrections to their report metrics and statement-import response shapes;
they are not counted as product regressions or successful acceptance. A narrow
browser screenshot measured 500 by 758 CSS pixels; it is not a physical-phone
acceptance result. This interface test and the authenticated database test are
separate evidence layers.

A separate delayed-Save browser case verified that navigating to Home before
Save completes refreshes all fourteen destinations after completion. Save and
read request counters are independent; an organisation switch invalidates both,
while ordinary navigation does not discard a successful same-organisation save.

The first expanded database run reached all fourteen native outcomes and Ellie
assertions, then failed on deactivation. The isolated database was missing the
repository's existing migration 114 and its old function attempted to write
NULL to the required `enabled_at` field. Migration 114 was applied to the
isolated database and its effect verified. Production already had that fix and
was left unchanged. No new migration number or production schema change was
introduced. The authenticated acceptance suite was rerun after this correction.

The CI build was also found to compile a startup-error-only application when
public browser configuration was absent; the optimiser then removed most of
the workspace code. Client CI now supplies explicit non-secret compilation
fixtures and verifies that the generated scripts contain the Settings activation
control and every native capability key from the existing registry. These are
CI-only values; Render builds independently with its own configuration. The
existing frontend secret/source-map gate continues to run separately.
