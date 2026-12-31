import { EquipmentConnectionError, type EquipmentAdapter, type EquipmentReader } from './contract.js';

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5_000_000;
const MAX_WAIT_MS = 60 * 60_000;

function retryAfter(value: string | null): number | null {
  if (!value) return null;
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_WAIT_MS) : null;
}

async function boundedText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel().catch(() => undefined); throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE'); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

export type RequestQueue = { turn: Promise<void>; nextAt: number };
export const newRequestQueue = (): RequestQueue => ({ turn: Promise.resolve(), nextAt: 0 });
const sharedQueues = new Map<string, RequestQueue>();
/** Accounts of a maker that counts requests per server wait in one queue; otherwise each account has its own. */
export function requestQueue(adapter: Pick<EquipmentAdapter, 'providerKey' | 'sharedLimit'>): RequestQueue {
  if (!adapter.sharedLimit) return newRequestQueue();
  const queue = sharedQueues.get(adapter.providerKey) ?? newRequestQueue();
  sharedQueues.set(adapter.providerKey, queue);
  return queue;
}

/**
 * The one way an adapter reaches a maker's system. Read-only is enforced here, not promised by the adapter:
 * a request that is not on the adapter's own list of reads is refused before it leaves the server.
 */
export function equipmentReader(adapter: Pick<EquipmentAdapter, 'origins' | 'allowedReads' | 'minRequestGapMs'>, options: {
  fetcher?: typeof fetch; wait?: (ms: number) => Promise<void>; now?: () => number; queue?: RequestQueue;
} = {}): EquipmentReader {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const queue = options.queue ?? newRequestQueue();
  // Requests queue one behind another, spaced to the maker's published limit.
  const takeTurn = () => {
    const mine = queue.turn.then(async () => {
      const gap = queue.nextAt - now();
      if (gap > 0) await wait(gap);
      queue.nextAt = Math.max(now(), queue.nextAt) + adapter.minRequestGapMs;
    });
    queue.turn = mine;
    return mine;
  };
  return {
    async read({ method, origin, path, query, headers, body, form }) {
      const allowed = adapter.origins.includes(origin) && origin.startsWith('https://')
        && /^\/[A-Za-z0-9/_.-]*$/.test(path) && !path.includes('..')
        && adapter.allowedReads.some(rule => rule.method === method && rule.path.test(path));
      if (!allowed) throw new EquipmentConnectionError('EQUIPMENT_READ_NOT_ALLOWED');
      const url = new URL(path, origin);
      for (const [key, value] of Object.entries(query ?? {})) url.searchParams.append(key, value);
      await takeTurn();
      let response: Response;
      let raw: string;
      try {
        response = await fetcher(url, { method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { accept: 'application/json', ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
          ...(form ? { body: new URLSearchParams(form).toString() } : body === undefined ? {} : { body: JSON.stringify(body) }) });
        raw = await boundedText(response);
      } catch (error) {
        if (error instanceof EquipmentConnectionError) throw error;
        throw new EquipmentConnectionError('EQUIPMENT_UNAVAILABLE');
      }
      if (response.status === 401) throw new EquipmentConnectionError('EQUIPMENT_SIGN_IN_REFUSED');
      if (response.status === 403) throw new EquipmentConnectionError('EQUIPMENT_ACCESS_DENIED');
      if (response.status === 429) throw new EquipmentConnectionError('EQUIPMENT_RATE_LIMITED', retryAfter(response.headers.get('retry-after')) ?? 5 * 60_000);
      if (!response.ok) throw new EquipmentConnectionError(response.status >= 500 ? 'EQUIPMENT_UNAVAILABLE' : 'EQUIPMENT_ANSWER_UNREADABLE');
      try { return JSON.parse(raw); } catch { throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE'); }
    },
  };
}
