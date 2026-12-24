# Capability-led operations

A capability is where the business conducts its operations. A saved record is not a proxy for proving that someone worked.

- Do routine work in the owning capability. Record only useful evidence, commitments and consequential outcomes, using the native transaction and history.
- Home brings forward the native record requiring the current actor's attention and opens that record directly. A Home projection is not a duplicate case or delivery receipt.
- Create independent Work only when there is a distinct responsibility beyond what the owning record already describes. Create a Situation only for an exception that needs investigation or coordination beyond that capability. Do not require either to proceed through a normal workflow.
- Ellie may surface the native record and explain its next step. It must not create a redundant Work item or Situation to make the record visible.

## First acceptance: Monitoring

An incoming Monitoring event creates the native alert. Its native owner can be assigned or changed by authorised users on that alert. Home opens the exact assigned active alert in Monitoring with a next step based on its current status. A duplicate event keeps the same alert; resolving that alert requires the native outcome and evidence and removes it from active attention. The end-to-end fixture verifies zero additional Work and Situation rows. An operator can still choose to create a separate inspection job, and completing that job does not resolve the alert.

!317 remains evidence for routing a genuinely separate job. Do not make it the default alert route. After this path is proven, review Warranty and Payment Reconciliation for equivalent duplicate-entry requirements before changing navigation or removing existing historical records.

## Frontend boundaries

Home lists the business capabilities, direct native attention and connected tools. It is not a global Work creation or Situation recording surface. The old generic create and queue URLs return to Home without creating anything. Existing direct record URLs remain available for previously saved data and intentionally separate capability-owned jobs.

Ellie has its own main destination for conversations, attachments, source links, and voice input. Preferences and autonomy policy live in Ellie Settings, not in the conversation. This navigation split leaves native business actions, existing operational history and connected-tool workflows intact.

### Same workspace, different responsibilities

The Home projection reuses the signed-in member's actual permissions, not a role label or a chat guess. Someone with Monitoring read/update and assignment authority sees a separate unassigned-alert queue. A technician with read/update but no assignment authority sees only their assigned alerts. A member who cannot both review and act on Monitoring is not an eligible new owner. The list and write path both recheck tenant membership and canonical role bindings; the existing record remains the sole source of ownership.

The acceptance fixture moves one alert through routing, technician investigation and verified sample resolution with chat closed. It checks the former queue and the new owner's Home view, ineligible/foreign recipients, replay and unchanged Work/Situation counts. The browser fixture separately checks that assigning a native alert requires only an owner choice. Verified recall in a later alert, source freshness monitoring, and role-specific entry points for other capabilities remain separate acceptance gates.
