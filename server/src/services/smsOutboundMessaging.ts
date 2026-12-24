/**
 * Outbound SMS through an organisation's own Africa's Talking account.
 *
 * Enerlectra never owns the SMS account (BYOT): each organisation connects its
 * own Africa's Talking app username, API key and registered sender ID. The
 * sandbox environment is used for testing and never reaches a real handset.
 */
export type SmsEnvironment = 'sandbox' | 'live';
export type ZambiaMobileOperator = 'AIRTEL' | 'MTN' | 'ZAMTEL';

export interface AfricasTalkingCredentials {
  username: string;
  apiKey: string;
  senderId: string | null;
  environment: SmsEnvironment;
  replyShortcode?: string;
}
export interface SmsSendInput { recipientE164: string; text: string; credentials: AfricasTalkingCredentials }
export interface SmsSendResult { messageId: string; status: string; statusCode: number; cost: string | null }

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** A single GSM-7 SMS carries 160 characters; we allow up to three parts. */
export const SMS_MAX_LENGTH = 459;
const AT_ENDPOINTS: Record<SmsEnvironment, string> = {
  live: 'https://api.africastalking.com/version1/messaging',
  sandbox: 'https://api.sandbox.africastalking.com/version1/messaging',
};

/**
 * Normalise a customer phone number to E.164. Numbers without a country code
 * are read as Zambian (09x / 07x, or the 9-digit form without the leading 0).
 * Returns null when the number cannot be a mobile number.
 */
export function normalizeMobileNumber(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || !/^\+?[0-9\s().-]{7,25}$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  let national: string | null = null;
  if (trimmed.startsWith('+') || trimmed.startsWith('00')) {
    const international = trimmed.startsWith('00') ? digits.slice(2) : digits;
    if (international.startsWith('260')) national = international.slice(3);
    else return /^[1-9][0-9]{7,14}$/.test(international) ? '+' + international : null;
  } else if (digits.startsWith('260') && digits.length === 12) national = digits.slice(3);
  else if (digits.startsWith('0') && digits.length === 10) national = digits.slice(1);
  else if (digits.length === 9) national = digits;
  if (!national || !/^[79][0-9]{8}$/.test(national)) return null;
  return '+260' + national;
}

/** Best-effort network label from the Zambian prefix. Ported numbers may differ. */
export function zambiaMobileOperator(e164: string): ZambiaMobileOperator | null {
  const match = /^\+260([79][5-7])/.exec(e164);
  if (!match) return null;
  return ({ '95': 'ZAMTEL', '75': 'ZAMTEL', '96': 'MTN', '76': 'MTN', '97': 'AIRTEL', '77': 'AIRTEL' } as Record<string, ZambiaMobileOperator>)[match[1]] ?? null;
}

export function maskPhoneNumber(e164: string): string {
  return e164.length > 7 ? e164.slice(0, e164.length - 7) + '••• ' + e164.slice(-4) : '•••';
}

export function parseAfricasTalkingCredentials(value: Record<string, unknown>): AfricasTalkingCredentials {
  const username = typeof value.username === 'string' ? value.username.trim() : '';
  const apiKey = typeof value.api_key === 'string' ? value.api_key.trim() : '';
  const senderRaw = typeof value.sender_id === 'string' ? value.sender_id.trim() : '';
  const replyShortcode = typeof value.reply_shortcode === 'string' ? value.reply_shortcode.trim() : '';
  if (replyShortcode && !/^[0-9]{3,6}$/.test(replyShortcode)) throw new Error('SMS_REPLY_SHORTCODE_INVALID');
  const environment = value.environment === 'live' ? 'live' : value.environment === 'sandbox' ? 'sandbox' : null;
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(username) || apiKey.length < 16 || apiKey.length > 200 || !environment ||
      (senderRaw && !/^[A-Za-z0-9 ]{1,11}$/.test(senderRaw))) {
    throw new Error('SMS_CREDENTIALS_INVALID');
  }
  // The sandbox app is always called "sandbox" at Africa's Talking.
  if (environment === 'sandbox' && username !== 'sandbox') throw new Error('SMS_SANDBOX_USERNAME_REQUIRED');
  if (environment === 'live' && username === 'sandbox') throw new Error('SMS_LIVE_USERNAME_REQUIRED');
  return { username, apiKey, senderId: senderRaw || null, environment, ...(replyShortcode ? { replyShortcode } : {}) };
}

export async function sendAfricasTalkingSms(input: SmsSendInput, fetcher: FetchLike = fetch): Promise<SmsSendResult> {
  const text = input.text.trim();
  if (!/^\+[1-9][0-9]{7,14}$/.test(input.recipientE164) || !text || text.length > SMS_MAX_LENGTH) {
    throw new Error('SMS_OUTBOUND_PAYLOAD_INVALID');
  }
  const { username, apiKey, senderId, environment, replyShortcode } = input.credentials;
  const form = new URLSearchParams({ username, to: input.recipientE164, message: text });
  if (replyShortcode) {
    if (!/^[0-9]{3,6}$/.test(replyShortcode)) throw new Error('SMS_REPLY_SHORTCODE_INVALID');
    form.set('from', replyShortcode);
  } else if (senderId && environment === 'live') form.set('from', senderId);
  let response: Response;
  try {
    response = await fetcher(AT_ENDPOINTS[environment], {
      method: 'POST',
      headers: { apiKey, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    // The gateway may have accepted the message before the connection dropped.
    throw new Error('SMS_SEND_OUTCOME_UNKNOWN');
  }
  let payload: unknown = null;
  try { payload = await response.json(); } catch { payload = null; }
  if (response.status === 401 || response.status === 403) throw new Error('SMS_PROVIDER_AUTH_REJECTED');
  const root = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  const data = root.SMSMessageData && typeof root.SMSMessageData === 'object' ? root.SMSMessageData as Record<string, unknown> : {};
  const recipients = Array.isArray(data.Recipients) ? data.Recipients : [];
  const first = recipients[0] && typeof recipients[0] === 'object' ? recipients[0] as Record<string, unknown> : null;
  if (!first) {
    // A 4xx with no recipient list is a refused request (bad sender ID, no balance, bad form).
    if (response.status >= 400 && response.status < 500) throw new Error('SMS_PROVIDER_REJECTED_REQUEST');
    throw new Error('SMS_SEND_OUTCOME_UNKNOWN');
  }
  const statusCode = Number(first.statusCode);
  const status = typeof first.status === 'string' ? first.status : '';
  const messageId = typeof first.messageId === 'string' ? first.messageId : '';
  // 100 Processed, 101 Sent, 102 Queued are accepted. Everything else is a refusal for this number.
  if ([100, 101, 102].includes(statusCode) && messageId && messageId !== 'None') {
    return { messageId, status, statusCode, cost: typeof first.cost === 'string' ? first.cost : null };
  }
  if (Number.isFinite(statusCode) && statusCode >= 400 && statusCode < 500) {
    throw new Error('SMS_PROVIDER_REJECTED_' + String(statusCode));
  }
  throw new Error('SMS_SEND_OUTCOME_UNKNOWN');
}

/** Africa's Talking delivery-report status -> communication_messages.delivery_status. */
export function smsDeliveryStatus(status: unknown): 'SENT' | 'DELIVERED' | 'FAILED' | null {
  switch (status) {
    case 'Success': return 'DELIVERED';
    case 'Sent': case 'Submitted': case 'Buffered': return 'SENT';
    case 'Rejected': case 'Failed': case 'AbsentSubscriber': case 'Expired': return 'FAILED';
    default: return null;
  }
}
