import type { SupabaseClient } from '@supabase/supabase-js';

export type QuoteReply = 'APPROVED' | 'DECLINED';

/** What customers answered on their private quote links, for the quotes still waiting on the business.
 * An answer counts only for the exact version of the quote the customer saw. */
export async function quoteCustomerReplies(db: SupabaseClient, organizationId: string,
  quotes: ReadonlyArray<{ id: string; status: string; updated_at: string }>) {
  const replies = new Map<string, { decision: QuoteReply; decidedAt: string }>();
  const waiting = quotes.filter(quote => quote.status === 'SENT');
  if (!waiting.length) return replies;
  const { data, error } = await db.from('quote_customer_review_links').select('quote_id,quote_version,decision,decided_at,revoked_at')
    .eq('organization_id', organizationId).in('quote_id', waiting.map(quote => quote.id)).in('decision', ['APPROVED', 'DECLINED']);
  if (error) throw error;
  const version = new Map(waiting.map(quote => [quote.id, Date.parse(quote.updated_at)]));
  for (const link of data ?? []) if (!link.revoked_at && Date.parse(link.quote_version) === version.get(link.quote_id))
    replies.set(link.quote_id, { decision: link.decision as QuoteReply, decidedAt: link.decided_at });
  return replies;
}
