type Limits = { firstRead: number; secondRead: number; write: number; body: number };
const LIMITS: Limits = { firstRead: 10_000, secondRead: 30_000, write: 90_000, body: 90_000 };

/**
 * A reply from Supabase can be lost on the way back. Without a limit the person waits five minutes.
 * A read is asked again once, because asking twice changes nothing. A change is never sent twice:
 * it may already have been saved, so it fails and the caller decides.
 */
export function createBoundedFetch(send: typeof fetch = (input, init) => fetch(input, init), limits: Limits = LIMITS): typeof fetch {
  return async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    const caller = init.signal ?? (input instanceof Request ? input.signal : null);
    const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const read = method === 'GET' || method === 'HEAD';

    const attempt = async (limit: number) => {
      const control = new AbortController();
      const stop = () => control.abort(caller?.reason);
      if (caller?.aborted) stop();
      else caller?.addEventListener('abort', stop, { once: true });
      const cancel = () => control.abort();
      let timer = setTimeout(cancel, limit);
      try {
        const response = await send(input, { ...init, signal: control.signal });
        // The answer has started; allow longer for a large one to finish arriving.
        clearTimeout(timer);
        timer = setTimeout(cancel, limits.body);
        timer.unref();
        return response;
      } catch (error) {
        clearTimeout(timer);
        caller?.removeEventListener('abort', stop);
        throw error;
      }
    };

    if (!read) return attempt(limits.write);
    try {
      return await attempt(limits.firstRead);
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'AbortError' && !caller?.aborted;
      if (!timedOut) throw error;
      return attempt(limits.secondRead);
    }
  };
}

export const boundedFetch = createBoundedFetch();
