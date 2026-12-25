// Takes WhatsApp and payment notifications kept by the Cloudflare webhook relay
// (migration 259) and runs each one through this server's own notification route, with the
// original bytes and signature headers. Every existing check — signatures, which business it
// belongs to, duplicates — therefore applies exactly as if the provider had called directly.
import type { SupabaseClient } from '@supabase/supabase-js';
import { startAdaptivePoller } from './adaptivePoller.js';

type RelayRow = { id: string; path: string; headers: Record<string, unknown> | null; body_base64: string };
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: Buffer }) => Promise<{ status: number }>;

const PATH = /^\/api\/integrations\/(whatsapp\/webhook|mobile-money\/lenco|mobile-money\/pawapay\/[0-9a-f-]{36})$/;

export async function drainRelayedWebhooks(db: SupabaseClient, baseUrl: string, fetchImpl: FetchLike, limit = 10) {
  const { data, error } = await db.rpc('claim_relayed_webhooks', { p_limit: limit });
  if (error) throw error;
  let delivered = 0, refused = 0, retried = 0;
  for (const row of (data ?? []) as RelayRow[]) {
    let status = 0;
    if (PATH.test(row.path)) {
      const headers: Record<string, string> = { 'x-enerlectra-relay': '1' };
      for (const [name, value] of Object.entries(row.headers ?? {})) if (typeof value === 'string') headers[name] = value;
      if (!headers['content-type']) headers['content-type'] = 'application/json';
      try {
        status = (await fetchImpl(baseUrl + row.path, { method: 'POST', headers, body: Buffer.from(row.body_base64, 'base64') })).status;
      } catch { status = 0; }
    } else {
      status = 404;
    }
    if (status >= 200 && status < 300) delivered++; else if ([400, 401, 403, 404].includes(status)) refused++; else retried++;
    const { error: finishError } = await db.rpc('finish_relayed_webhook', { p_id: row.id, p_status: status });
    if (finishError) throw finishError;
  }
  return { delivered, refused, retried };
}

export type WebhookRelayDrain = { nudge: () => void; stop: () => Promise<void> };

/**
 * Drains relayed notifications.
 *
 * The relay can announce a stored notification by calling `POST /api/integrations/relay/nudge`
 * (see workers/webhook-relay/README.md); the server then drains at once instead of waiting for
 * the next check. Until the first announcement arrives it checks every 10 seconds, exactly as
 * before, so nothing changes for a relay that does not announce. Once announcements are seen it
 * checks every minute as a safety net (a lost announcement, a row left for retry).
 */
export function startWebhookRelayDrain(
  db: SupabaseClient,
  baseUrl: string,
  onError: (error: unknown) => void,
  env = process.env,
  options: { checkMs?: number; announcedCheckMs?: number; activeWindowMs?: number; minWakeGapMs?: number; fetchImpl?: FetchLike } = {},
): WebhookRelayDrain {
  if (env.WEBHOOK_RELAY_DRAIN_DISABLED === 'true') return { nudge: () => undefined, stop: async () => undefined };
  const checkMs = options.checkMs ?? 10_000;
  const announcedCheckMs = options.announcedCheckMs ?? 60_000;
  let announced = false;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, { ...init, body: new Uint8Array(init.body) }));
  const poller = startAdaptivePoller({
    activeMs: checkMs,
    idleMaxMs: () => (announced ? announcedCheckMs : checkMs),
    // After an announcement, keep the 10-second check for a minute: a conversation or a payment
    // usually brings more than one notification.
    activeWindowMs: options.activeWindowMs ?? 60_000,
    minWakeGapMs: options.minWakeGapMs ?? 1_000,
    onError,
    run: async () => {
      const { delivered, refused, retried } = await drainRelayedWebhooks(db, baseUrl, fetchImpl);
      return delivered + refused + retried;
    },
  });
  return {
    nudge: () => { announced = true; poller.wake(); },
    stop: () => poller.stop(),
  };
}
