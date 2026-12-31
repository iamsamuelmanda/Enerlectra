import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * VAT by date (migration 299). The day on the invoice decides its rate. A change counts only once its legal reference
 * is recorded in the database, which nothing in the app can do.
 */
export type VatChange = { kind: 'STANDARD_RATE' | 'ZERO_RATING_REVIEW'; effective_from: string; rate: number | string | null; confirmed_at: string | null; provider_ready_at: string | null };
export type VatCategory = 'A' | 'C3' | 'D';

const dayIn = (at: Date) => new Date(at.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);
export const zambiaDay = dayIn;

/** Prepared changes come too. They never set a rate; they only show that one may be about to change. */
export async function readVatChanges(db: SupabaseClient): Promise<VatChange[]> {
  const { data, error } = await db.from('vat_changes').select('kind,effective_from,rate,confirmed_at,provider_ready_at').order('effective_from');
  if (error) throw error;
  return (data ?? []) as VatChange[];
}

export function standardVat(changes: VatChange[], day: string): { rate: number; providerReady: boolean } {
  const current = changes.filter(row => row.kind === 'STANDARD_RATE' && row.confirmed_at && row.effective_from <= day).sort((a, b) => a.effective_from < b.effective_from ? 1 : -1)[0];
  if (!current) throw new Error('VAT_RATE_UNKNOWN');
  return { rate: Number(current.rate), providerReady: Boolean(current.provider_ready_at) };
}

/**
 * May a real tax invoice with standard VAT dated this day go out? The provider works VAT out itself and can move to a
 * new rate before we know the law, or after. So only when no unsettled change has come due, the invoice is under
 * today's rate, and the provider was seen charging it. How it treats an older rate after a change is not known yet.
 */
export function standardVatSafeToSend(changes: VatChange[], issued: string, today: string): boolean {
  if (changes.some(row => row.kind === 'STANDARD_RATE' && !row.confirmed_at && row.effective_from <= (issued > today ? issued : today))) return false;
  const then = standardVat(changes, issued), now = standardVat(changes, today);
  return then.rate === now.rate && then.providerReady && now.providerReady;
}

/** A product called zero-rated before this moment has to be looked at again. Null while no such change is law. */
export function zeroRatingReviewedAfter(changes: VatChange[], day: string): number | null {
  const times = changes.filter(row => row.kind === 'ZERO_RATING_REVIEW' && row.confirmed_at && row.effective_from <= day)
    .map(row => Math.max(Date.parse(row.effective_from + 'T00:00:00+02:00'), Date.parse(row.confirmed_at!)));
  return times.length ? Math.max(...times) : null;
}

export const vatChoices = (rate: number) => [
  { code: 'A' as const, label: 'Standard VAT, ' + rate + '%', rate },
  { code: 'C3' as const, label: 'Zero-rated, 0%', rate: 0 },
  { code: 'D' as const, label: 'Exempt, no VAT', rate: 0 },
];
