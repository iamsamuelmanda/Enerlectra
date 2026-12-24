// Visit reports a technician saved while the phone had no signal, or while the
// server did not confirm the save. Each report keeps the id it was first sent
// with, so sending it again can never create a second report.
// Kept in this browser only, per business, and removed once the server confirms
// or definitely refuses it.
import type { VisitReportInput } from './operational-api';

export type QueuedVisitReport = {
  organizationId: string;
  visitId: string;
  id: string;
  body: VisitReportInput;
  queuedAt: string;
};

const KEY = 'enerlectra.visitReportOutbox.v1';
const MAX = 50;

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const defaultStore = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

function read(store: Store | null): QueuedVisitReport[] {
  if (!store) return [];
  try {
    const value = JSON.parse(store.getItem(KEY) || '[]');
    return Array.isArray(value) ? value.filter(item => item && typeof item.id === 'string' && typeof item.visitId === 'string' && typeof item.organizationId === 'string' && item.body && typeof item.body === 'object') : [];
  } catch { return []; }
}
function write(store: Store | null, items: QueuedVisitReport[]): boolean {
  if (!store) return false;
  try { store.setItem(KEY, JSON.stringify(items.slice(-MAX))); return true; } catch { return false; }
}

/** Keeps a report to send later. Returns false when this browser cannot store it. */
export function queueVisitReport(entry: Omit<QueuedVisitReport, 'queuedAt'>, store: Store | null = defaultStore(), now = new Date()): boolean {
  const items = read(store).filter(item => item.id !== entry.id);
  items.push({ ...entry, queuedAt: now.toISOString() });
  return write(store, items) && read(store).some(item => item.id === entry.id);
}

export function queuedVisitReports(organizationId: string, visitId?: string, store: Store | null = defaultStore()): QueuedVisitReport[] {
  return read(store).filter(item => item.organizationId === organizationId && (visitId === undefined || item.visitId === visitId));
}

export function removeQueuedVisitReport(id: string, store: Store | null = defaultStore()): void {
  write(store, read(store).filter(item => item.id !== id));
}

export type FlushOutcome = { sent: QueuedVisitReport[]; refused: { item: QueuedVisitReport; message: string }[]; waiting: QueuedVisitReport[] };

/**
 * Sends every queued report for this business and visit, oldest first.
 * A confirmed save or a definite refusal (an error that carries a code) removes it;
 * anything else (no signal, timeout, unconfirmed save) leaves it queued.
 */
export async function flushVisitReports(
  organizationId: string,
  visitId: string | undefined,
  send: (item: QueuedVisitReport) => Promise<unknown>,
  store: Store | null = defaultStore(),
): Promise<FlushOutcome> {
  const outcome: FlushOutcome = { sent: [], refused: [], waiting: [] };
  for (const item of queuedVisitReports(organizationId, visitId, store).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))) {
    try {
      await send(item);
      removeQueuedVisitReport(item.id, store);
      outcome.sent.push(item);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '';
      const code = (failure as { code?: unknown })?.code ?? message.match(/\(([A-Z_]+)\)$/)?.[1];
      if (typeof code === 'string' && code && code !== 'VISIT_REPORT_SAVE_FAILED') {
        removeQueuedVisitReport(item.id, store);
        outcome.refused.push({ item, message: message.replace(/\s*\([A-Z_]+\)\s*$/, '') });
      } else outcome.waiting.push(item);
    }
  }
  return outcome;
}
