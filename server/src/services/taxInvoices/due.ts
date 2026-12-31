import type { SupabaseClient } from '@supabase/supabase-js';
import { readIn } from '../repairHandoffs.js';
import { taxInvoicesEnabled, TAX_PROVIDER } from './index.js';
import { MOST_DAYS_OLD } from './plan.js';

const SCAN = 1000;
export type TaxInvoiceDue = { id: string; number: string; state: 'NOT_SENT' | 'WAITING' | 'NEEDS_ATTENTION'; updatedAt: string; issueDate: string };

/**
 * Invoices raised since DigiTax was connected that ZRA has not registered, refused ones first. Null when this
 * business does not send tax invoices from here. "Waiting" means asked for and not yet confirmed: never done.
 */
export async function taxInvoicesDue(db: SupabaseClient, organizationId: string, now = new Date()): Promise<TaxInvoiceDue[] | null> {
  if (!taxInvoicesEnabled(organizationId)) return null;
  const read = async <T>(query: PromiseLike<unknown>): Promise<T[]> => { const { data, error } = await query as { data: T[] | null; error: unknown }; if (error) throw error; return data ?? []; };
  const [connection] = await read<{ id: string; configuration: Record<string, unknown> | null }>(db.from('integration_connections').select('id,configuration').eq('organization_id', organizationId).eq('provider_key', TAX_PROVIDER)
    .eq('status', 'ACTIVE').order('created_at', { ascending: false }).limit(1));
  if (!connection) return null;
  const since = String(connection.configuration?.authorized_at ?? now.toISOString()), oldest = new Date(now.getTime() - MOST_DAYS_OLD * 864e5).toISOString().slice(0, 10);
  type Invoice = { id: string; invoice_number: string; issue_date: string; updated_at: string };
  const [asked, recent] = await Promise.all([
    read<{ invoice_id: string; status: string; updated_at: string }>(db.from('tax_invoices').select('invoice_id,status,updated_at').eq('organization_id', organizationId).eq('connection_id', connection.id)
      .in('status', ['NEEDS_ATTENTION', 'WAITING', 'SENDING']).order('updated_at', { ascending: false }).limit(SCAN)),
    // Work done before DigiTax was connected was invoiced some other way.
    read<Invoice>(db.from('invoices').select('id,invoice_number,issue_date,updated_at').eq('organization_id', organizationId).eq('status', 'ISSUED').gt('total', 0)
      .gte('created_at', since).gte('issue_date', oldest).order('issue_date').order('id').limit(SCAN)),
  ]);
  const ids = recent.map(row => row.id), state = new Map(asked.map(row => [row.invoice_id, row]));
  const missing = asked.filter(row => row.status === 'NEEDS_ATTENTION' && !ids.includes(row.invoice_id)).map(row => row.invoice_id);
  const [done, credited, older] = await Promise.all([
    readIn<{ invoice_id: string }>(ids, part => db.from('tax_invoices').select('invoice_id').eq('organization_id', organizationId).eq('connection_id', connection.id).eq('status', 'REGISTERED').in('invoice_id', part).limit(SCAN)),
    readIn<{ invoice_id: string }>(ids, part => db.from('credit_notes').select('invoice_id').eq('organization_id', organizationId).in('invoice_id', part).limit(SCAN)),
    readIn<Invoice>(missing, part => db.from('invoices').select('id,invoice_number,issue_date,updated_at').eq('organization_id', organizationId).eq('status', 'ISSUED').in('id', part).limit(SCAN)),
  ]);
  const skip = new Set([...done, ...credited].map(row => row.invoice_id));
  return [...older, ...recent].flatMap((row): TaxInvoiceDue[] => {
    const mine = state.get(row.id);
    if (!mine && skip.has(row.id)) return [];
    return [{ id: row.id, number: row.invoice_number, issueDate: row.issue_date, updatedAt: mine?.updated_at ?? row.updated_at, state: !mine ? 'NOT_SENT' : mine.status === 'NEEDS_ATTENTION' ? 'NEEDS_ATTENTION' : 'WAITING' }];
  }).sort((a, b) => Number(b.state === 'NEEDS_ATTENTION') - Number(a.state === 'NEEDS_ATTENTION'));
}
