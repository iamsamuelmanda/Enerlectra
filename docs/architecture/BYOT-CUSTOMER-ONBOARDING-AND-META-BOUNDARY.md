# BYOT customer onboarding and Meta developer boundary

## Decision

Enerlectra's BYOT promise is that an organization connects the provider accounts, subscriptions, merchant relationships, files, and tools it already uses. Enerlectra supplies the integration, governance, synchronization, and operational layer; it does not become the customer's provider and does not require the customer to create a new provider account as a condition of using Enerlectra.

A developer-owned Meta app and test assets are an implementation/testing concern. They are not the customer onboarding path.

## Two separate planes

### 1. Connector development and verification

Enerlectra's developers configure the Meta Developer app, app secret, webhook callback, verify token, test WABA/phone-number assets, and test subscriptions. This validates Enerlectra's adapter and webhook security. These values belong in the controlled Enerlectra runtime/test environment and must never be presented as instructions for every Enerlectra customer to create or configure a Meta developer app.

Test-asset verification proves only the tested adapter behavior. It does not prove customer self-service onboarding, coexistence eligibility, personal WhatsApp access, or full WhatsApp history synchronization.

### 2. Customer connection and authorization

The customer-facing product must start from the customer's existing provider relationship and use the provider's supported authorization/onboarding mechanism.

For WhatsApp, the product must distinguish these modes:

| Mode | Customer experience | Enerlectra capability boundary |
|---|---|---|
| WhatsApp Messenger / personal account | No direct API account connection. Offer a clearly labeled click-to-chat handoff and optional manual activity capture. | No message/contact/history sync, delivery receipts, or WhatsApp Web session automation. |
| WhatsApp Business App | Where Meta officially supports the customer's account and region, offer the supported Business App coexistence onboarding flow. | Do not promise full history parity or enable unsupported automation. If ineligible, explain the limitation and offer link-only mode. |
| WhatsApp Business Platform / Cloud API | Connect the customer's existing Meta Business assets through Meta-supported authorization/onboarding. Where the provider's API requires business-issued credentials, request only those credentials and explain why. | Signed inbound webhooks and explicitly scoped API capabilities. This is optional and must not be a prerequisite for general Enerlectra BYOT. |

The current manual Phone Number ID / WABA ID / access token / verify token form is a technical Cloud API configuration path. It is not the completed Embedded Signup flow and must not be described as generic WhatsApp sign-in or WhatsApp Web connection.

## Product and implementation requirements

1. Keep WhatsApp Business Platform optional in the catalogue. Never imply that a customer must create a Meta Business account solely to use Enerlectra.
2. Label the current manual credential path accurately as an advanced/manual WhatsApp Business Platform connection for organizations that already operate those assets.
3. Do not ask for provider passwords. Never ask a customer for a WhatsApp Web QR/session cookie or automate a personal browser session.
4. Implement Meta-supported Embedded Signup / onboarding as a separate customer authorization flow before claiming self-service Cloud API onboarding. Evaluate Business App coexistence as its own supported path and verify eligibility with Meta.
5. Keep developer app credentials, test asset identifiers, webhook secrets, and customer connection credentials separated by environment and purpose. Never put developer secrets in client code or customer-facing setup instructions.
6. Bind each customer connection to one organization and provider subject; persist granted scopes and capability availability. Enforce tenant, actor, role, resource, and operation authorization at each access boundary.
7. Preserve provider event identity, source timestamps, provenance, and idempotency. Do not silently acknowledge and discard an event when tenant/phone-number routing is unknown or ambiguous; record a safe operational failure and alert/retry according to the ingress contract.
8. Make every capability status truthful: available, setup required, or planned. A webhook connection is not an embedded provider UI and does not imply full app parity.
9. Keep connection administration in Settings → Connections. Keep the operational workspace centered on work and Ellie.

## Release acceptance for WhatsApp

- Developer test webhook challenge succeeds using the controlled test configuration.
- A real signed test event passes HMAC verification, resolves to exactly one tenant connection, and is durably recorded once.
- Invalid signatures are rejected; duplicate event deliveries are idempotent.
- Unknown/ambiguous routing is observable and not silently discarded.
- UI copy clearly distinguishes Messenger link-only, Business App coexistence, and Business Platform Cloud API.
- No customer is instructed to configure Enerlectra's developer app.
- Customer self-service Cloud API onboarding is not marked complete until the official customer authorization flow is implemented and tested with a tenant-owned Meta business asset.
- No production credential or environment change is part of this documentation decision.

## Current state

MR !106 provides a reusable integration foundation and an optional manual WhatsApp Business Platform webhook adapter. It does not yet provide the complete customer-facing WhatsApp onboarding experience described above. The developer test account remains useful for verifying the adapter, but it is not evidence that customer BYOT onboarding is complete.
