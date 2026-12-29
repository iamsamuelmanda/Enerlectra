// Retry only explicitly recognized interruptions. Missing columns, denied
// permissions, malformed data and unexpected errors must still fail visibly.
function safeCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^(?:[A-Z]{2,32}|[0-9A-Z]{5}|PGRST[0-9]{3}|UND_ERR_[A-Z_]{1,32})$/.test(value)
    ? value : undefined;
}

const temporarilyUnavailable = new Set([
  'PGRST000', 'PGRST001', 'PGRST002', 'PGRST003',
  '08000', '08001', '08003', '08006', '08007', '57P01', '57P02', '57P03',
  'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET',
]);

const TIMED_OUT = 'READ_TIMED_OUT';

function errorCategory(error: unknown) {
  if (!error || typeof error !== 'object') return { code: 'UNCLASSIFIED', retryable: false };
  const value = error as { code?: unknown; message?: unknown; cause?: { code?: unknown } };
  const code = safeCode(value.code) ?? safeCode(value.cause?.code);
  // 57014 also covers explicit/admin cancellation. Only a confirmed server
  // statement timeout is eligible for the single, read-only retry.
  if (code === '57014') {
    return { code, retryable: typeof value.message === 'string'
      && /^cancel(?:l)?ing statement due to statement timeout$/i.test(value.message) };
  }
  if (code) return { code, retryable: temporarilyUnavailable.has(code) };
  // PostgREST wraps an undici transport failure as a plain object with an
  // empty code and this fixed message prefix. Never log the raw message.
  if (typeof value.message === 'string' && /^(?:TypeError: )?fetch failed$/i.test(value.message)) {
    return { code: 'FETCH_FAILED', retryable: true };
  }
  // Our own time limit (bounded-fetch.ts) already asked twice before giving up.
  if (typeof value.message === 'string' && /^AbortError: /.test(value.message)) {
    return { code: TIMED_OUT, retryable: true };
  }
  return { code: 'UNCLASSIFIED', retryable: false };
}

export class OrganizationReadError extends Error {
  readonly retryable: boolean;
  readonly diagnosticCode: string;

  constructor(readonly stage: OrganizationReadStage, cause: unknown) {
    super('Organisational intelligence is unavailable');
    const category = errorCategory(cause);
    this.retryable = category.retryable;
    this.diagnosticCode = category.code;
  }
}

type OrganizationReadStage = 'queue' | 'snapshot' | 'operational-digest' | 'memory' | 'native-source';

export async function readOrganizationData<T>(
  stage: OrganizationReadStage,
  read: () => Promise<T>,
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 150)),
): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    const first = new OrganizationReadError(stage, cause);
    if (!first.retryable || first.diagnosticCode === TIMED_OUT) throw first;
    await pause();
    try {
      return await read();
    } catch (retryFailure) {
      throw new OrganizationReadError(stage, retryFailure);
    }
  }
}
