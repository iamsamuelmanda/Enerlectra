// In-process "there may be new work" signal.
//
// Queue workers used to ask the database every few seconds whether anything had arrived, even at
// 3 a.m. with nobody using the product. Most new work is created by this server itself: a person
// approves something, a WhatsApp or payment notification is posted to an ingress route, a worker
// finishes a step. Each of those raises this signal, and the workers subscribed to it look at once.
// The timed polls stay as a safety net for work created elsewhere (another process, a database
// trigger, a retry coming due), just much less often while nothing is happening.
type WorkSignalListener = (reason: string) => void;

const listeners = new Set<WorkSignalListener>();

/** Tell every subscribed worker that new work may be waiting. Never throws. */
export function signalWork(reason: string): void {
  for (const listener of [...listeners]) {
    try { listener(reason); } catch { /* a listener's failure must not affect the caller */ }
  }
}

/** Subscribe to work signals. Returns the unsubscribe function. */
export function onWorkSignal(listener: WorkSignalListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Whether a finished HTTP request can have created work for the background workers: any write to
 * the API. Reads, health checks, the public Market pages and static files never do.
 */
export function requestMaySignalWork(method: string, path: string): boolean {
  return !READ_ONLY_METHODS.has(method.toUpperCase()) && path.startsWith('/api/') && path !== '/api/health'
    // The relay's announcement only wakes the drain; the drained notification signals when it is posted.
    && path !== '/api/integrations/relay/nudge';
}
