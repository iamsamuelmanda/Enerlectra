// Keep only a scoped digest and retry ID, not the message body. A retry after
// navigating away must reuse the server's idempotency key.
type ReplyScope = { userId: string; organizationId: string; connectionId: string; contactId: string };
type Attempt = { storageKey: string; id: string };
const inTab = new Map<string, string>();
const prefix = 'enerlectra.whatsapp-retry.v1.';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export async function resumeWhatsAppReply(scope: ReplyScope, message: string): Promise<Attempt> {
  const bytes = new TextEncoder().encode(JSON.stringify([
    scope.userId, scope.organizationId, scope.connectionId, scope.contactId, message,
  ]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const storageKey = prefix + Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  let saved = inTab.get(storageKey);
  try { saved ??= sessionStorage.getItem(storageKey) ?? undefined; } catch { /* Tab memory remains available. */ }
  const id = saved && uuid.test(saved) ? saved : crypto.randomUUID();
  inTab.set(storageKey, id);
  try { sessionStorage.setItem(storageKey, id); } catch { /* Keep the id across in-app navigation. */ }
  return { storageKey, id };
}

export function confirmWhatsAppReply({ storageKey, id }: Attempt) {
  if (inTab.get(storageKey) === id) inTab.delete(storageKey);
  try { if (sessionStorage.getItem(storageKey) === id) sessionStorage.removeItem(storageKey); } catch { /* No stored ID to remove. */ }
}
