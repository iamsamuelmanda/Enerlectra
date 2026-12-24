import { decryptConnectorCredentials } from './integrationCredentialVault.js';
import { parseAfricasTalkingCredentials, sendAfricasTalkingSms } from './smsOutboundMessaging.js';
import { parsePhoneGatewayCredentials, PHONE_SMS_PROVIDER_KEY, sendPhoneGatewaySms } from './phoneSmsGateway.js';

/**
 * Every way a company can send SMS from Enerlectra. Each is the company's own:
 *  - its business phone and SIM (rung 1: no new account, pays normal airtime);
 *  - its own Africa's Talking account (rung 2: sender name, volume, any network).
 * A company uses one at a time.
 */
export const SMS_PROVIDER_KEYS = ['AFRICAS_TALKING_SMS', PHONE_SMS_PROVIDER_KEY] as const;
export type SmsProviderKey = typeof SMS_PROVIDER_KEYS[number];

type SmsConnection = { provider_key: string; configuration?: Record<string, unknown> | null };
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export function isSmsProvider(key: unknown): key is SmsProviderKey {
  return (SMS_PROVIDER_KEYS as readonly unknown[]).includes(key);
}

/** A business phone always reaches real people, so it is always "live". */
export function smsEnvironment(connection: SmsConnection): 'sandbox' | 'live' {
  if (connection.provider_key === PHONE_SMS_PROVIDER_KEY) return 'live';
  return connection.configuration?.environment === 'live' ? 'live' : 'sandbox';
}

/** Where replies arrive: a shortcode at Africa's Talking, or the business phone itself. */
export function smsReplyRoute(connection: SmsConnection): string | null {
  if (connection.provider_key === PHONE_SMS_PROVIDER_KEY) return 'phone';
  const code = connection.configuration?.reply_shortcode;
  return typeof code === 'string' && /^[0-9]{3,6}$/.test(code) ? code : null;
}

export async function sendSmsThroughConnection(input: {
  connection: SmsConnection & { credential_ciphertext: string };
  recipientE164: string;
  text: string;
  /** Our own message id; the business phone uses it so a retry never sends twice. */
  messageId: string;
  /** Use the reply shortcode as the sender (two-way conversation), when there is one. */
  replyable?: boolean;
}, fetcher?: FetchLike): Promise<{ messageId: string; extra: Record<string, unknown> }> {
  const credentials = decryptConnectorCredentials(input.connection.credential_ciphertext);
  if (input.connection.provider_key === PHONE_SMS_PROVIDER_KEY) {
    const sent = await sendPhoneGatewaySms({ recipientE164: input.recipientE164, text: input.text, messageId: input.messageId,
      credentials: parsePhoneGatewayCredentials(credentials) }, fetcher);
    return { messageId: sent.messageId, extra: { provider: 'business_phone', provider_status: sent.state } };
  }
  const at = parseAfricasTalkingCredentials(credentials);
  if (at.environment !== smsEnvironment(input.connection)) throw new Error('SMS_CONNECTION_ENVIRONMENT_MISMATCH');
  const sent = await sendAfricasTalkingSms({ recipientE164: input.recipientE164, text: input.text,
    credentials: input.replyable ? at : { ...at, replyShortcode: undefined } }, fetcher);
  return { messageId: sent.messageId, extra: { provider_status: sent.status, provider_status_code: sent.statusCode, cost: sent.cost } };
}
