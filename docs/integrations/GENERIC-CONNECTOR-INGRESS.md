# Generic connector ingress protocol

**Endpoint:** `POST /api/integrations/events`

This endpoint is a generic server-to-server integration boundary. It is not a provider adapter and must not be exposed to a provider until a connector credential has been provisioned through a controlled administrative process.

## Authentication

Send the provisioned high-entropy connector credential in:

`Authorization: Bearer <credential>`

The credential is used as the HMAC-SHA256 signing key. It is never stored in plaintext; the connector registry stores only its SHA-256 digest.

## Request signature

Required headers:

- `X-Enerlectra-Timestamp`: Unix timestamp in seconds (10 decimal digits).
- `X-Enerlectra-Signature`: lowercase hexadecimal HMAC-SHA256 digest.

The signed message is:

```text
<timestamp>.<JSON.stringify(request_body)>
```

The sender must sign the exact JSON serialization it sends. Enerlectra rejects timestamps more than five minutes from server time and compares the expected signature in constant time.

Example pseudocode:

```js
const timestamp = String(Math.floor(Date.now() / 1000));
const body = JSON.stringify(event);
const signature = createHmac('sha256', credential)
  .update(timestamp + '.' + body, 'utf8')
  .digest('hex');

await fetch(endpoint, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    authorization: `Bearer ${credential}`,
    'x-enerlectra-timestamp': timestamp,
    'x-enerlectra-signature': signature,
  },
  body,
});
```

## Event body

```json
{
  "source_event_id": "provider-unique-event-id",
  "event_type": "asset.status.observed",
  "occurred_at": "2026-11-04T18:00:00.000Z",
  "correlation_id": "optional-uuid",
  "payload": {
    "asset_reference": "external-reference",
    "state": "available"
  },
  "provenance": {
    "source_system": "external-system"
  }
}
```

Tenant and connector identity are resolved from the credential registry. The request body cannot set the authoritative `organization_id` or `connector_key`.

## Delivery and replay behaviour

- The endpoint returns `202` after durable inbox persistence.
- Re-delivery with the same source event ID for the same organisation and connector is idempotent and returns the existing inbox record.
- The five-minute timestamp window rejects stale signed requests.
- A repeated, still-in-window signed request with the same source event ID is harmless: it resolves to the existing inbox event rather than creating another.
- A repeated request with a different source event ID is a distinct event and must be deduplicated by the upstream provider's stable event identity.
- The endpoint rate-limits requests per source IP.

## Current limitations

- This generic HMAC contract is not automatically compatible with MTN, Airtel, WhatsApp or any other provider's native webhook signature scheme.
- No provider-specific signature adapter, connector credential issuance/rotation interface or independent nonce store exists yet.
- Do not put customer secrets, payment credentials or unnecessary personal data in payload/provenance.
- Do not activate provider callbacks until the provider adapter, key lifecycle, replay contract and end-to-end tests are complete.
