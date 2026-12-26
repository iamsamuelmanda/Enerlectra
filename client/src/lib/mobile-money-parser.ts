// Pure parsing and calculation helpers for mobile-money / cash payments and PAYGo plans.

export type MobileMoneyProvider =
  | 'AIRTEL_MONEY'
  | 'MTN_MOMO'
  | 'ZAMTEL_KWACHA'
  | 'MPESA'
  | 'BANK'
  | 'CASH'
  | 'UNKNOWN';

export type ParsedPayment = {
  amount: number | null;
  currency: string | null;
  reference: string | null;
  provider: MobileMoneyProvider;
  payerPhone: string | null;
  payerName: string | null;
  rawText: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
};

export const PAYMENT_METHOD_OPTIONS: ReadonlyArray<{
  key: Exclude<MobileMoneyProvider, 'UNKNOWN'>;
  label: string;
  shortLabel: string;
}> = [
  { key: 'MTN_MOMO', label: 'MTN MoMo', shortLabel: 'MTN' },
  { key: 'AIRTEL_MONEY', label: 'Airtel Money', shortLabel: 'Airtel' },
  { key: 'ZAMTEL_KWACHA', label: 'Zamtel Kwacha', shortLabel: 'Zamtel' },
  { key: 'MPESA', label: 'M-Pesa', shortLabel: 'M-Pesa' },
  { key: 'CASH', label: 'Cash', shortLabel: 'Cash' },
  { key: 'BANK', label: 'Bank transfer', shortLabel: 'Bank' },
];

export function providerLabel(provider: MobileMoneyProvider): string {
  const match = PAYMENT_METHOD_OPTIONS.find(item => item.key === provider);
  return match?.label ?? 'Mobile money';
}

const SPOKEN_ONES: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const SPOKEN_TENS: Readonly<Record<string, number>> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function parseSpokenAmount(input: string): number | null {
  const words = input
    .toLowerCase()
    .replaceAll('-', ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  let total = 0;
  let current = 0;
  let matched = false;
  for (const word of words) {
    if (word === 'and') continue;
    if (word in SPOKEN_ONES) {
      current += SPOKEN_ONES[word];
      matched = true;
    } else if (word in SPOKEN_TENS) {
      current += SPOKEN_TENS[word];
      matched = true;
    } else if (word === 'hundred' && matched) {
      current = (current || 1) * 100;
    } else if (word === 'thousand' && matched) {
      total += (current || 1) * 1000;
      current = 0;
    } else if (matched) {
      break;
    }
  }
  const value = total + current;
  return matched && value > 0 ? value : null;
}

function detectProvider(text: string): MobileMoneyProvider {
  const lower = text.toLowerCase();
  if (lower.includes('airtel')) return 'AIRTEL_MONEY';
  if (lower.includes('mtn') || lower.includes('momo')) return 'MTN_MOMO';
  if (lower.includes('zamtel') || lower.includes('kwacha pay')) return 'ZAMTEL_KWACHA';
  if (lower.includes('m-pesa') || lower.includes('mpesa')) return 'MPESA';
  if (lower.includes('bank') || lower.includes('eft') || lower.includes('rtgs') || lower.includes('zanaco') || lower.includes('fnb') || lower.includes('absa')) return 'BANK';
  if (lower.includes('cash')) return 'CASH';
  if (/\b(?:ref|txid|id)[:\s#-]*am[-_ ](?:[a-z0-9]+[-_ ])?\d/i.test(text) || /\bAM-[A-Z0-9-]*\d/i.test(text)) return 'AIRTEL_MONEY';
  if (/\b(?:ref|txid|id)[:\s#-]*mp[-_ ](?:[a-z0-9]+[-_ ])?\d/i.test(text) || /\bksh\b/i.test(text)) return 'MPESA';
  if (/(?:\+?260|0)(?:97|77)\d{7}\b/.test(text)) return 'AIRTEL_MONEY';
  if (/(?:\+?260|0)(?:96|76)\d{7}\b/.test(text)) return 'MTN_MOMO';
  if (/(?:\+?260|0)(?:95|75)\d{7}\b/.test(text)) return 'ZAMTEL_KWACHA';
  return 'UNKNOWN';
}

function detectCurrency(text: string): string | null {
  const match = text.match(/\b(ZMW|MWK|KES|KSh|UGX|TZS|NGN|ZAR|USD|EUR|GBP)\b/i);
  if (match) {
    const code = match[1].toUpperCase();
    return code === 'KSH' ? 'KES' : code;
  }
  if (/\bkwacha\b/i.test(text) || /(?:^|[\s:])K\s?\d/i.test(text)) return 'ZMW';
  if (/\$/.test(text)) return 'USD';
  return null;
}

function parseNumericAmount(text: string): number | null {
  const patterns = [
    /(?:ZMW|MWK|KES|KSh|UGX|TZS|NGN|ZAR|USD|EUR|GBP|\bK|\$)\s*([\d,]+(?:\.\d{1,2})?)/i,
    /(?:received|paid|sent|deposit(?:ed)?|amount[:\s]*)\s*(?:ZMW|MWK|KES|KSh|UGX|TZS|NGN|ZAR|USD|EUR|GBP|\bK|\$)?\s*([\d,]+(?:\.\d{1,2})?)/i,
    /(?:^|\s)([\d,]+(?:\.\d{1,2})?)\s*(?:ZMW|MWK|KES|KSh|UGX|TZS|NGN|ZAR|USD|EUR|GBP|kwacha|shillings)\b/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const value = Number(match[1].replaceAll(',', ''));
      if (Number.isFinite(value) && value > 0) return Math.round(value * 100) / 100;
    }
  }
  const spoken = parseSpokenAmount(text);
  if (spoken !== null) return spoken;
  const plain = text.trim();
  if (/^[\d,]+(?:\.\d{1,2})?$/.test(plain)) {
    const value = Number(plain.replaceAll(',', ''));
    if (Number.isFinite(value) && value > 0) return Math.round(value * 100) / 100;
  }
  return null;
}

function extractReference(text: string): string | null {
  const patterns = [
    /(?:txn\s*id|tx\s*id|trans(?:action)?\s*(?:id|no|ref)?|reference|ref|receipt|mpesa\s*code|id)\s*[:.#-]?\s*([A-Z0-9][A-Z0-9-]{4,24})/i,
    /\b((?:AM|MM|MTN|ZM|TX|MP|PG)[-_]?[A-Z0-9]{2,6}[-_]?[A-Z0-9]{3,12})\b/i,
    /\b([A-Z]{2}\d{2}[A-Z0-9]{5,10})\b/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const ref = match[1].replace(/[.,;:]+$/, '');
      if (/\d/.test(ref)) return ref;
    }
  }
  return null;
}

function extractPhone(text: string): string | null {
  const match = text.match(/(\+?\d{10,13}|\b0[79]\d{8}\b)/);
  return match?.[1] ?? null;
}

function extractPayerName(text: string): string | null {
  const patterns = [
    /from\s+(?:\+?\d{9,13}\s+)?([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){1,2})/,
    /from\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2})(?=\s+(?:on|ref|tx|via|for|\d|$|\.))/,
    /from\s+([A-Za-z]+(?:\s+[A-Za-z]+){0,2})(?=\s+(?:cash|ref|tx|via|mtn|airtel|zamtel|m-pesa|mpesa|\.|,|$))/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const cleaned = match[1].replace(/\b(?:on|at|via|ref|tx|txn|cash|money|momo|airtel|zamtel)\b.*$/i, '').trim();
      if (cleaned.length >= 2 && cleaned.length <= 60) return cleaned;
    }
  }
  return null;
}

/** Extracts amount, reference, provider, phone, and payer name from mobile-money SMS or voice notes. */
export function parseMobileMoneyMessage(rawText: string): ParsedPayment {
  const cleaned = rawText.trim();
  if (!cleaned) {
    return {
      amount: null,
      currency: null,
      reference: null,
      provider: 'UNKNOWN',
      payerPhone: null,
      payerName: null,
      rawText: '',
      confidence: 'LOW',
    };
  }
  const amount = parseNumericAmount(cleaned);
  const currency = detectCurrency(cleaned);
  const reference = extractReference(cleaned);
  const provider = detectProvider(cleaned);
  const payerPhone = extractPhone(cleaned);
  const payerName = extractPayerName(cleaned);

  const score = (amount !== null ? 2 : 0) + (reference ? 1 : 0) + (provider !== 'UNKNOWN' ? 1 : 0) + (payerPhone || payerName ? 1 : 0);
  const confidence: ParsedPayment['confidence'] = score >= 4 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';

  return { amount, currency, reference, provider, payerPhone, payerName, rawText: cleaned, confidence };
}

export function normalizeDigitsForMatch(value: string | null | undefined): string {
  const digits = (value || '').replace(/\D/g, '');
  return digits.length > 9 ? digits.slice(-9) : digits;
}

export function matchPaygoAccountId<
  T extends { id: string; account_number: string; customer?: { name?: string | null; phone?: string | null } | null },
>(accounts: readonly T[], parsed: Pick<ParsedPayment, 'payerPhone' | 'payerName' | 'rawText'>): string | null {
  const phoneNeedle = normalizeDigitsForMatch(parsed.payerPhone);
  if (phoneNeedle.length >= 7) {
    const byPhone = accounts.find(acc => {
      const candidate = normalizeDigitsForMatch(acc.customer?.phone);
      return candidate.length >= 7 && candidate === phoneNeedle;
    });
    if (byPhone) return byPhone.id;
  }
  const upperRaw = parsed.rawText.toUpperCase();
  const byAccountNumber = accounts.find(acc => acc.account_number && upperRaw.includes(acc.account_number.toUpperCase()));
  if (byAccountNumber) return byAccountNumber.id;

  const nameNeedle = (parsed.payerName || '').trim().toLowerCase();
  if (nameNeedle.length >= 3) {
    const byName = accounts.find(acc => (acc.customer?.name || '').toLowerCase().includes(nameNeedle));
    if (byName) return byName.id;
  }
  const lowerRaw = parsed.rawText.toLowerCase();
  const byCustomerInRaw = accounts.find(acc => {
    const name = (acc.customer?.name || '').trim().toLowerCase();
    return name.length >= 4 && lowerRaw.includes(name);
  });
  return byCustomerInRaw?.id ?? null;
}

export type PaygoPresetAmount = {
  label: string;
  amount: number;
  days: number;
  kind: 'DEPOSIT' | 'TOP_UP' | 'PAYOFF';
};

export function suggestPaygoPresets(account: {
  status: string;
  deposit_amount: number | string;
  deposit_days: number;
  daily_rate: number | string;
  full_price: number | string;
  amount_paid: number | string;
}): PaygoPresetAmount[] {
  const deposit = Number(account.deposit_amount || 0);
  const dailyRate = Number(account.daily_rate || 0);
  const fullPrice = Number(account.full_price || 0);
  const amountPaid = Number(account.amount_paid || 0);
  const remaining = Math.max(0, Math.round((fullPrice - amountPaid) * 100) / 100);

  if (account.status === 'AWAITING_DEPOSIT') {
    const presets: PaygoPresetAmount[] = [];
    if (deposit > 0) {
      presets.push({ label: 'Deposit', amount: Math.round(deposit * 100) / 100, days: Number(account.deposit_days || 0), kind: 'DEPOSIT' });
    }
    if (remaining > deposit && dailyRate > 0) {
      presets.push({ label: 'Pay in full', amount: remaining, days: Math.max(Number(account.deposit_days || 0), Math.floor(remaining / dailyRate)), kind: 'PAYOFF' });
    }
    return presets;
  }

  if (dailyRate <= 0) return [];
  const presets: PaygoPresetAmount[] = [];
  for (const days of [1, 7, 14, 30]) {
    const amount = Math.round(days * dailyRate * 100) / 100;
    if (remaining > 0 && amount >= remaining) {
      if (!presets.some(item => item.kind === 'PAYOFF')) {
        presets.push({ label: 'Pay off', amount: remaining, days: Math.ceil(remaining / dailyRate), kind: 'PAYOFF' });
      }
      break;
    }
    presets.push({ label: `${days} ${days === 1 ? 'day' : 'days'}`, amount, days, kind: 'TOP_UP' });
  }
  return presets;
}

export type ProjectedPaymentResult = {
  daysAdded: number;
  newPaidUntil: string | null;
  statusAfter: 'AWAITING_DEPOSIT' | 'ACTIVE' | 'PAID_OFF';
  remainingAfter: number;
  activatesKit: boolean;
  paysOffAccount: boolean;
};

export function projectPaygoPayment(
  account: {
    status: string;
    deposit_amount: number | string;
    deposit_days: number;
    daily_rate: number | string;
    full_price: number | string;
    amount_paid: number | string;
    paid_until: string | null;
  },
  paymentAmount: number,
  nowMs = Date.now(),
): ProjectedPaymentResult {
  const amount = Math.max(0, Number(paymentAmount || 0));
  const deposit = Number(account.deposit_amount || 0);
  const depositDays = Number(account.deposit_days || 0);
  const dailyRate = Math.max(0.01, Number(account.daily_rate || 1));
  const fullPrice = Number(account.full_price || 0);
  const amountPaid = Number(account.amount_paid || 0);
  const nextPaid = Math.round((amountPaid + amount) * 100) / 100;
  const remainingAfter = Math.max(0, Math.round((fullPrice - nextPaid) * 100) / 100);
  const paysOffAccount = fullPrice > 0 && nextPaid >= fullPrice;

  if (account.status === 'AWAITING_DEPOSIT') {
    const activatesKit = nextPaid >= deposit;
    if (paysOffAccount) {
      return { daysAdded: depositDays, newPaidUntil: null, statusAfter: 'PAID_OFF', remainingAfter: 0, activatesKit: true, paysOffAccount: true };
    }
    if (activatesKit) {
      const extra = Math.max(0, nextPaid - deposit);
      const extraDays = Math.floor(extra / dailyRate);
      const daysAdded = depositDays + extraDays;
      const newPaidUntil = new Date(nowMs + daysAdded * 86_400_000).toISOString();
      return { daysAdded, newPaidUntil, statusAfter: 'ACTIVE', remainingAfter, activatesKit: true, paysOffAccount: false };
    }
    return { daysAdded: 0, newPaidUntil: null, statusAfter: 'AWAITING_DEPOSIT', remainingAfter, activatesKit: false, paysOffAccount: false };
  }

  const daysAdded = Math.max(0, Math.floor((amount / dailyRate) * 100) / 100);
  const currentUntilMs = account.paid_until ? Date.parse(account.paid_until) : NaN;
  const baseMs = Number.isFinite(currentUntilMs) && currentUntilMs > nowMs ? currentUntilMs : nowMs;
  const newPaidUntil = paysOffAccount ? null : new Date(baseMs + daysAdded * 86_400_000).toISOString();
  return {
    daysAdded: Math.floor(daysAdded),
    newPaidUntil,
    statusAfter: paysOffAccount ? 'PAID_OFF' : 'ACTIVE',
    remainingAfter,
    activatesKit: false,
    paysOffAccount,
  };
}

export function buildCustomerPaymentReceiptText(params: {
  businessName: string;
  customerName: string;
  accountNumber: string;
  amount: number;
  currency: string;
  daysAdded: number;
  paidUntil: string | null;
  tokenHint?: string;
  receivedAt?: string;
  reference?: string | null;
  paysOff?: boolean;
}): string {
  const amt = `${params.currency} ${Number(params.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const statusLine = params.paysOff
    ? 'Your account is now fully paid off! Thank you.'
    : params.paidUntil
      ? `${params.daysAdded} day${params.daysAdded === 1 ? '' : 's'} added. Paid up to ${new Date(params.paidUntil).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`
      : `${params.daysAdded} day${params.daysAdded === 1 ? '' : 's'} added.`;
  const tokenLine = params.tokenHint ? ` Token ending ${params.tokenHint.slice(-4)} recorded as delivered.` : '';
  const dateLine = params.receivedAt ? ` Date: ${new Date(params.receivedAt).toLocaleDateString('en-GB')}.` : '';
  const referenceLine = params.reference ? ` Reference: ${params.reference}.` : '';
  return `${params.businessName}: Thank you ${params.customerName}! Staff recorded ${amt} for account ${params.accountNumber}.${dateLine}${referenceLine} ${statusLine}${tokenLine} Payment acknowledgement; not provider-verified or a tax invoice.`;
}
