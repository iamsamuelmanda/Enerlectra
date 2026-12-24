# Enerlectra operating environment: functional implementation increment

**Date:** 22 November 2026  
**Implementation branch:** `feat/operational-capability-workspaces-2026-11-22`  
**Stacked merge request:** !179, dependent on !178  
**Status:** Candidate implementation; CI and authenticated verification are required before merge or deployment.

## Product acceptance rule

A capability is not considered functional merely because it is visible, selected, enabled or linked to a route. Its destination must expose a real business operation, persist its result through an existing organisation-scoped API, and show the resulting record or lifecycle. Where only a bounded task workflow exists, the interface must state that it is a task workflow and identify the missing specialised system. It must not imply full capability coverage.

## Operating environment structure

- **Home:** the organisation's operating overview, recent work and grouped business capabilities.
- **Settings:** the progressive setup sequence: business profile, business operations, team and access, connected apps.
- **Native capabilities:** organisation-owned operational domains with their own task and record views.
- **Connected apps:** external provider accounts and their authorised data/actions.
- **Ellie:** explicitly outside this increment. No Ellie prompts, memory, intelligence services, conversation APIs, orchestration, notification logic or component implementation are changed.

## Native capability operation map

| Capability | Implemented destination in this increment | Explicit boundary / remaining work |
|---|---|---|
| Relationships | Create parties (individuals or organisations), assign organisation-configured roles, view active roles and open customer details. Selecting the Customer role creates the compatibility customer record against the same party, avoiding duplicate identities. Additional active roles can be added to an existing party; duplicate active roles are rejected by the tenant-scoped API. | Relationship history, segmentation and complete customer lifecycle |
| Sites & assets | Register and list sites and assets; associate them with customers and sites; create linked site work | Asset lifecycle, inspections and site service history |
| Installation | Create and track installation work requests with priority, due date and optional customer/site/asset links | Scheduling, crew dispatch, milestones and installation-specific registers |
| Commissioning | Create and track commissioning visits | Structured test checklists, test results and formal handover |
| Warranty | Create and track warranty investigations | Warranty coverage, claims adjudication, expiry and entitlement tracking |
| Maintenance | Create and track maintenance work | Preventive schedules, recurring plans and maintenance history |
| Field service | Create, start and complete site-visit work | Dispatch, routing, technician scheduling and mobile offline execution |
| Payment reconciliation | Create and track reconciliation tasks | Automated transaction matching, settlement imports and exception resolution |
| Collections | Create and track customer follow-up work | Receivables register, ageing, collection schedules and payment allocation |
| Customer support | Create and track support investigation work | Case management, SLA policies and omnichannel case queues |
| Remote service | Create and track diagnostic investigation work | Remote sessions, device control and remote execution |
| Monitoring | Review organisation-scoped operational situations and create follow-up work | Live telemetry, alert rules, thresholds and device dashboards |
| Contract management | Create and track contract review work | Contract register, clauses, obligations, amendments and renewals |
| Portfolio reporting | Display a bounded live summary from existing customer, site, asset and work records | Complete pagination, saved report definitions, KPI/trend analysis and scheduled distribution |

Work records created by a capability carry a human-readable capability label in their description so that the capability view can retrieve its own tasks without adding an unapproved schema migration. Their titles remain clean. Starting an unassigned task requires assignment permission and assigns it to the acting member through the existing lifecycle. Completing a task requires an outcome note, which the server records as completion evidence. The underlying work lifecycle remains the existing tenant-authorised work-item contract.

## Connected apps

- WhatsApp Business communication history is presented inside the WhatsApp connected-tool destination, alongside the connected provider records.
- WhatsApp Messenger click-to-chat is explicitly distinguished from WhatsApp Business Platform synchronisation. A click-to-chat handoff does not claim to synchronise messages.
- Google and other provider account administration remains in Settings.
- Connection status is translated into business-facing language; provider diagnostics are collapsed under connection details.

## Settings changes

- Establish a four-step business setup sequence: business profile, business operations, team/access, connected apps.
- Group capability selections into progressive expandable sections.
- Remove the duplicate capability-settings save button.
- Keep administrators in the section they saved rather than navigating away to Home.
- Retain server-side permissions as the authority for all reads and writes. Configuration selection does not grant permissions.

## Data and security constraints

- No database migration or production data mutation is included.
- Party and relationship records use the existing migration 151 foundation and existing organisation-scoped routes.
- Site, asset, customer and work operations use existing APIs.
- The party directory now returns active relationship roles using organisation-scoped queries.
- Capability writes are gated by both organisation capability enablement and the existing actor permission; server-side authorization remains authoritative.
- The portfolio summary is explicitly bounded by the current list API limits (up to 100 customer/site/asset records and 200 work items); it must not be represented as a complete financial or operational report.

## Verification required

1. MR !178 must merge first; this branch is stacked on it.
2. Client build, server build, root tests, security audit and all new regression tests must pass.
3. Authenticated verification must cover a user with OWNER/OPERATOR access and a restricted role to confirm permission gating.
4. Verify create/read/lifecycle for site, asset, customer/party and capability-scoped work.
5. Verify monitoring reads only permitted organisation situations.
6. Verify WhatsApp history is reachable through the WhatsApp tool view and connection setup remains in Settings.
7. Verify mobile and desktop layouts.
8. Only after merge and authenticated checks should Render deployment and production smoke tests be considered.

## Current verification status

CI has been triggered through MR !179. The candidate has not been merged or deployed. No production functionality is claimed as verified by this document.
