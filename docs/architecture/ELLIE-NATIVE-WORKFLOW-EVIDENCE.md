# Native workflow evidence in Ellie

Ellie's existing canonical context includes the current records of the fourteen
native business operations. This is a read projection of their owning domains,
not a second assistant, a new execution mechanism, or a replacement workflow.

## Authority and coverage

The loader uses the resolved organisation, enabled capabilities and current
actor's domain read permissions. The thirteen generic record definitions are
shared with the capability operations routes. Collections retains its own
domain and manager read boundary. Equipment acceptance additionally requires
both site and asset read access. The canonical context checks these boundaries
again and removes linked identifiers outside the actor's permissions.

Each source is independently bounded to ten current records, newest first,
with an exact total when available. Coverage distinguishes visible, restricted,
not enabled and unavailable sources. Restricted or unavailable counts are
unknown, not zero. One unavailable source does not discard other sources.
Business titles, reasons and equipment descriptions remain untrusted text.
Generic detail objects and arbitrary provenance are not copied into context.

## Meaning of the evidence

Records describe their current recorded lifecycle state. They are explicitly
marked as not execution receipts. A completed remote service session, matched
reconciliation or accepted commissioning run does not prove that a device or
payment provider executed an action.

Equipment evidence includes its current acceptance-link correction revision,
run status and current equipment status. A withdrawn link remains withdrawn
even when its original commissioning run is accepted. This prevents a removed
association from being described as a current equipment acceptance.

This is a bounded snapshot, not full organisational recall. Equipment links are
sampled by their original recorded date; a recent correction to an older link
outside the sample is not included. Complete historical or record-specific
lookup remains separate work. Financial amounts are carried as recorded values
without performing floating-point calculations.

## Verification and product scope

Focused tests cover organisation isolation, domain permissions, capability
selection, source failure, sampling, withdrawn links, metadata filtering and
rejection of invented evidence references. The authenticated native workflow
fixture also checks the canonical Ellie endpoint after all fourteen lifecycle
journeys, including a withdrawn equipment link and a second organisation.
The fixture uses only the designated isolated test database and does not call
a model or a real device/provider.

No interface is added. The existing Work with Ellie entry point and chat receive
the same context. Purpose, Responsibility and Simplicity guide this change:
help explain the user's recorded work, preserve access boundaries, and avoid a
duplicate assistant surface. Device layout and real provider execution are not
verified by these server checks. No database migration is required.
