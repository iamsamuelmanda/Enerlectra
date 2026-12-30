/**
 * What Ellie can say about a payment from its saved evidence, and the step a person with the right access can take.
 * A finding never changes a record and never treats a message, a screenshot or a staff note as proof of payment.
 */
type Row = Record<string, any>;
export type PaymentFinding = { code: string; finding: string; recommendation: string };
const DAY = 86_400_000;
const cents = (value: unknown) => Math.round(Number(value) * 100);
const money = (currency: unknown, value: number) => String(currency ?? '') + ' ' + (value / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function paymentFindings(row: Row, others: readonly Row[] = [], now = Date.now()): PaymentFinding[] {
  const details: Row = row.details && typeof row.details === 'object' ? row.details : {};
  const confirmed: Row | null = details.providerConfirmation ?? null;
  const statement = details.statementEvidence?.status;
  const settled = row.settlement_amount !== null && row.settlement_amount !== undefined;
  const fee = row.provider_fee_amount ?? details.statementEvidence?.feeAmount ?? (Array.isArray(details.reconciliationReviews) ? details.reconciliationReviews.at(-1)?.feeAmount : null) ?? 0;
  const found: PaymentFinding[] = [];
  const add = (code: string, finding: string, recommendation: string) => { found.push({ code, finding, recommendation }); };
  if (row.status === 'RESOLVED') return found;

  if (statement === 'REVERSED') {
    if (details.balanceCorrection) return found;
    add('REVERSED', row.collection_allocation_id ? 'The statement shows this payment was reversed, but it still counts towards what the customer owes.' : 'The statement shows this payment was reversed.',
      row.collection_allocation_id ? 'Check the reversal with your provider, then apply the reversal to the balance and tell the customer.' : 'Ask the customer to pay again. Nothing was taken off their balance.');
    return found;
  }
  if (confirmed?.testMoney) add('TEST_MONEY', 'This came from a test account. No real money was received.', 'Leave it out of your accounts. Connect your live account before asking a customer to pay.');
  const reason = confirmed?.reviewReason;
  if (reason && !row.collection_allocation_id) {
    if (/OVER_ALLOCATION|NOT_ALLOCATABLE/.test(reason)) add('PAID_TOO_MUCH', 'Your provider confirmed this payment, but the customer no longer owes that much.', 'Look for the same payment recorded another way. If the customer did pay twice, agree a refund or put it towards another amount they owe.');
    else add('REFERENCE_ALREADY_USED', 'Your provider confirmed this payment, but its reference is already on another payment.', 'Open both payments and compare the amount and customer before applying either one.');
  }
  const twins = others.filter(item => item.id !== row.id && item.customer_id && item.customer_id === row.customer_id && item.currency === row.currency && cents(item.transaction_amount) === cents(row.transaction_amount)
    && item.details?.statementEvidence?.status !== 'REVERSED' && Math.abs(Date.parse(item.created_at) - Date.parse(row.created_at)) < 2 * DAY
    && (Boolean(item.details?.providerConfirmation) !== Boolean(confirmed)));
  if (twins.length) add('POSSIBLE_DUPLICATE', 'Another payment of the same amount from this customer was recorded within two days.', 'Compare the two references. If they are the same money, keep the one your provider confirmed and don’t apply the other.');

  if (settled) {
    const missing = cents(row.transaction_amount) - cents(row.settlement_amount) - cents(fee);
    if (missing > 0) add('SETTLED_SHORT', money(row.currency, missing) + ' of this payment is not explained by the settlement or a recorded fee.', 'Check the provider’s statement for a fee. If it isn’t there, ask your provider about the missing amount.');
    if (missing < 0) add('SETTLED_OVER', 'The settlement is ' + money(row.currency, -missing) + ' more than this payment.', 'One settlement often covers several payments. Match it to each payment before saving a review.');
  } else if (confirmed && !confirmed.testMoney && now - Date.parse(confirmed.confirmedAt) > 2 * DAY) {
    add('NOT_SETTLED', 'The customer paid more than two days ago, but no settlement to your account is recorded.', 'Import your latest provider or bank statement. If the money isn’t there, ask your provider when it will be paid out.');
  }
  if (!confirmed && !settled && details.staffRecording && !statement) add('NOT_CONFIRMED', 'Only a staff note says this was paid. Neither the provider nor a statement confirms it.', 'Find the reference on your statement before taking it off what the customer owes.');
  return found;
}
