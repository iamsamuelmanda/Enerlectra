# Webhook relay (Cloudflare Workers Free)

WhatsApp and payment providers send their notifications here instead of straight to the API
server on Render. The Worker stores each one in Supabase and answers at once; the API server
picks them up and runs them through its own routes with the original bytes and signature headers.
When the Worker is set up to announce (below), the server drains each notification as soon as it
is stored and otherwise checks once a minute; without announcements it checks every 10 seconds.
A notification is therefore not lost while the server is asleep, restarting or blocked.

| Provider | Address |
|---|---|
| WhatsApp (Meta) | `https://enerlectra-webhook-relay.<account>.workers.dev/api/integrations/whatsapp/webhook` |
| Lenco | `https://enerlectra-webhook-relay.<account>.workers.dev/api/integrations/mobile-money/lenco` |
| pawaPay | `https://enerlectra-webhook-relay.<account>.workers.dev/api/integrations/mobile-money/pawapay/<connection id>` |

The paths are the same as on the API server, so only the host changes in each provider's settings.

## What it checks

- Only those three addresses answer; everything else is 404.
- WhatsApp: Meta's `X-Hub-Signature-256` is checked before anything is stored, and Meta's
  verification request is answered with the challenge.
- Lenco and pawaPay: stored as received; the API server verifies them exactly as before.
- Bodies over 256 KB are refused. If Supabase cannot store a notification the provider gets 503
  and sends it again later.
- The Worker holds the public Supabase key and a relay secret. Supabase lets it call
  `relay_webhook()` only, which adds a row and returns nothing else (migration 259).

## Setup

1. Apply migration `259_webhook_relay_inbox.sql`, then store the hash of a new random relay
   secret: `insert into private.webhook_relay_secret (secret_sha256) values (encode(extensions.digest('<secret>', 'sha256'), 'hex'));`
2. `wrangler deploy` from this folder.
3. `wrangler secret put` for `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `RELAY_SECRET`,
   `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` (the last two are the same values as
   `BYOC_WHATSAPP_APP_SECRET` and `BYOC_WHATSAPP_VERIFY_TOKEN` on Render).
4. Change the webhook address in Meta, Lenco and pawaPay to the addresses above.
5. Optional, recommended: let the Worker announce each stored notification. Pick a new random
   value, set it as `WEBHOOK_RELAY_NUDGE_SECRET` on the Render API service, then
   `wrangler secret put NUDGE_SECRET` (same value) and `wrangler secret put NUDGE_URL` with
   `https://enerlectra.onrender.com/api/integrations/relay/nudge`. The announcement carries no data:
   it only asks the server to drain now. If it fails, the notification is still stored and the
   server's own check picks it up. Once the server has seen one announcement it checks every minute
   instead of every 10 seconds (about 300 fewer database calls an hour while idle).

To go back, point the providers at `https://app.enerlectra.com/api/integrations/...` again;
the API server still accepts notifications directly.

## Tests

`node --test workers/webhook-relay/worker.test.mjs` and `test/webhook-relay-drain.test.mjs`.
