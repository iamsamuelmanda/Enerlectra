// When this person last had Home open in this workspace, kept on this device only.
// Coming back within half an hour is the same visit, so moving between screens does not lose what changed.
type Store = Pick<Storage, 'getItem' | 'setItem'>;
const SAME_VISIT_MS = 30 * 60_000;
const key = (organizationId: string, userId: string) => 'enerlectra:last-looked:' + organizationId + ':' + userId;
const device = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const read = (store: Store | null, name: string): { before: string | null; latest: string } | null => {
  try {
    const saved = JSON.parse(store?.getItem(name) ?? 'null');
    const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
    return saved && time(saved.latest) ? { latest: saved.latest, before: time(saved.before) ? saved.before : null } : null;
  } catch { return null; }
};

/** The end of the visit before this one, or null the first time. */
export function lastLooked(organizationId: string, userId: string, now = Date.now(), store = device()): string | null {
  const saved = read(store, key(organizationId, userId));
  if (!saved) return null;
  return now - Date.parse(saved.latest) > SAME_VISIT_MS ? saved.latest : saved.before;
}

/** Called each time Home has loaded, so the next visit knows when this one ended. */
export function rememberLooking(organizationId: string, userId: string, now = Date.now(), store = device()): void {
  const before = lastLooked(organizationId, userId, now, store);
  try { store?.setItem(key(organizationId, userId), JSON.stringify({ before, latest: new Date(now).toISOString() })); } catch { /* A full or blocked store only means the line is not shown. */ }
}
