/**
 * WhatsApp message templates for a company's own WhatsApp Business account: list them with
 * their approval status, and submit new ones to Meta. Meta reviews every template; a new
 * one starts as PENDING. Enerlectra only touches accounts a company connected itself.
 */
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
export type TemplateCategory = 'UTILITY' | 'MARKETING';
export type WhatsAppTemplate = { id: string | null; name: string; language: string; category: string; status: string; rejectedReason: string | null };
type Account = { wabaId: string; accessToken: string; graphApiVersion: string };

function base(account: Account) {
  if (!/^[0-9]{5,30}$/.test(account.wabaId) || !account.accessToken || !/^v[0-9]+\.[0-9]+$/.test(account.graphApiVersion)) {
    throw new Error('WHATSAPP_TEMPLATE_ACCOUNT_INVALID');
  }
  return 'https://graph.facebook.com/' + account.graphApiVersion + '/' + encodeURIComponent(account.wabaId) + '/message_templates';
}

/** Checks a new template before Meta sees it. Variables are {{1}}, {{2}}… in order, each with an example. */
export function validateTemplateInput(input: { name: unknown; language: unknown; category: unknown; body: unknown; examples: unknown }) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const language = typeof input.language === 'string' ? input.language.trim() : '';
  const category = input.category === 'UTILITY' || input.category === 'MARKETING' ? input.category : null;
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  const examples = Array.isArray(input.examples) ? input.examples.map((value) => typeof value === 'string' ? value.trim() : '') : [];
  if (!/^[a-z0-9_]{1,512}$/.test(name)) return { error: 'Use lowercase letters, digits and underscores for the name, like payment_reminder.' } as const;
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language)) return { error: 'Choose a language, like en.' } as const;
  if (!category) return { error: 'Choose Utility (reminders, updates) or Marketing.' } as const;
  if (!body || body.length > 1024) return { error: 'Write the message, up to 1,024 characters.' } as const;
  const numbers = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((match) => Number(match[1]));
  const distinct = [...new Set(numbers)].sort((a, b) => a - b);
  if (distinct.some((value, index) => value !== index + 1)) return { error: 'Number the blanks {{1}}, {{2}}, {{3}} in order.' } as const;
  if (/^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$/.test(body)) return { error: 'The message can’t start or end with a blank like {{1}}.' } as const;
  if (examples.length !== distinct.length || examples.some((value) => !value || value.length > 200)) {
    return { error: 'Give an example for each blank, like Mwila or K350.' } as const;
  }
  return { value: { name, language, category, body, examples } } as const;
}

export async function listWhatsAppTemplates(account: Account, fetcher: FetchLike = fetch): Promise<WhatsAppTemplate[]> {
  const url = new URL(base(account));
  url.search = new URLSearchParams({ fields: 'id,name,status,category,language,rejected_reason', limit: '100' }).toString();
  let response: Response;
  try { response = await fetcher(url, { headers: { authorization: 'Bearer ' + account.accessToken }, signal: AbortSignal.timeout(15000) }); }
  catch { throw new Error('WHATSAPP_TEMPLATE_PROVIDER_UNAVAILABLE'); }
  if (response.status === 401 || response.status === 403) throw new Error('WHATSAPP_TEMPLATE_AUTH_REJECTED');
  if (!response.ok) throw new Error('WHATSAPP_TEMPLATE_PROVIDER_UNAVAILABLE');
  const payload = await response.json().catch(() => null) as { data?: unknown } | null;
  const rows = Array.isArray(payload?.data) ? payload!.data as Array<Record<string, unknown>> : [];
  return rows.filter((row) => typeof row.name === 'string').map((row) => ({
    id: typeof row.id === 'string' ? row.id : null, name: String(row.name), language: typeof row.language === 'string' ? row.language : '',
    category: typeof row.category === 'string' ? row.category : '', status: typeof row.status === 'string' ? row.status : 'UNKNOWN',
    rejectedReason: typeof row.rejected_reason === 'string' && row.rejected_reason !== 'NONE' ? row.rejected_reason : null,
  }));
}

export async function createWhatsAppTemplate(account: Account, template: { name: string; language: string; category: TemplateCategory; body: string; examples: string[] }, fetcher: FetchLike = fetch) {
  const component: Record<string, unknown> = { type: 'BODY', text: template.body };
  if (template.examples.length) component.example = { body_text: [template.examples] };
  let response: Response;
  try {
    response = await fetcher(base(account), { method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { authorization: 'Bearer ' + account.accessToken, 'content-type': 'application/json' },
      body: JSON.stringify({ name: template.name, language: template.language, category: template.category, components: [component] }) });
  } catch { throw new Error('WHATSAPP_TEMPLATE_PROVIDER_UNAVAILABLE'); }
  const payload = await response.json().catch(() => null) as Record<string, any> | null;
  if (response.status === 401 || response.status === 403) throw new Error('WHATSAPP_TEMPLATE_AUTH_REJECTED');
  if (!response.ok) {
    // Meta explains refusals (duplicate name, wrong format) in error_user_msg.
    const message = typeof payload?.error?.error_user_msg === 'string' ? payload.error.error_user_msg
      : typeof payload?.error?.message === 'string' ? payload.error.message : '';
    const error = new Error('WHATSAPP_TEMPLATE_REJECTED') as Error & { detail?: string };
    error.detail = message.slice(0, 300);
    throw error;
  }
  return { id: typeof payload?.id === 'string' ? payload.id : null, status: typeof payload?.status === 'string' ? payload.status : 'PENDING',
    category: typeof payload?.category === 'string' ? payload.category : template.category };
}

/**
 * Enerlectra's standard messages. Created on a company's own WhatsApp account when it
 * connects, so the company never writes templates. The blanks match the notice texts in
 * customerNotices.ts (templateParameters, in the same order).
 */
export const STANDARD_TEMPLATES = [
  { purpose: 'COLLECTION_PAYMENT_REMINDER', name: 'enerlectra_payment_reminder', category: 'UTILITY' as const,
    body: 'Hello {{1}}, this is {{2}}. A payment of {{3}} for {{4}} is due ({{5}}). If you have already paid, thank you and please ignore this message.',
    examples: ['Mwila', 'Sunrise Solar', 'ZMW 350.00', 'December instalment', '20 Dec 2026'] },
  { purpose: 'WARRANTY_CLAIM_UPDATE', name: 'enerlectra_warranty_claim_update', category: 'UTILITY' as const,
    body: 'Hello {{1}}, this is {{2}}. Your warranty claim "{{3}}" {{4}}. We will contact you if we need anything else.',
    examples: ['Mwila', 'Sunrise Solar', 'Inverter fault', 'has been approved'] },
  // A plain notice of the end date. No offer to sell or extend anything, so Meta keeps it a
  // utility message (an earlier wording with "extend cover" was moved to Marketing).
  { purpose: 'WARRANTY_COVERAGE_EXPIRY', name: 'enerlectra_warranty_end_date', category: 'UTILITY' as const,
    body: 'Hello {{1}}, this is {{2}}. The {{3}} warranty on your {{4}} ends on {{5}}. If you think this date is wrong or have a question about your warranty, reply to this message.',
    examples: ['Mwila', 'Sunrise Solar', 'standard', 'solar inverter', '31 Jan 2027'] },
  { purpose: 'PAYGO_PAYMENT_RECEIVED', name: 'enerlectra_payment_recorded_v2', category: 'UTILITY' as const,
    body: 'Hello {{1}}, this is {{2}}. We have recorded your payment of {{3}}. Token delivery has not been confirmed. Please reply if you need help.',
    examples: ['Mwila', 'Sunrise Solar', 'ZMW 350.00'] },
] as const;

/**
 * Makes sure the standard templates exist on the account (creating only missing ones) and
 * returns the purpose → template mapping plus Meta's status for each. One failure doesn't
 * stop the others.
 */
export async function provisionStandardTemplates(account: Account, fetcher: FetchLike = fetch) {
  const existing = await listWhatsAppTemplates(account, fetcher);
  const mapping: Record<string, { name: string; language: string }> = {};
  const statuses: Record<string, string> = {};
  for (const template of STANDARD_TEMPLATES) {
    const found = existing.find((row) => row.name === template.name && row.language === 'en');
    let status = found?.status ?? null;
    if (!found) {
      try { status = (await createWhatsAppTemplate(account, { name: template.name, language: 'en', category: template.category, body: template.body, examples: [...template.examples] }, fetcher)).status; }
      catch { status = 'NOT_CREATED'; }
    }
    statuses[template.name] = status ?? 'UNKNOWN';
    // A template Meta moved to another category is not used: a service notice must stay a utility message.
    const recategorised = Boolean(found?.category) && found!.category.toUpperCase() !== template.category;
    if (recategorised) statuses[template.name] = 'CATEGORY_CHANGED';
    if (status !== 'NOT_CREATED' && status !== 'REJECTED' && !recategorised) mapping[template.purpose] = { name: template.name, language: 'en' };
  }
  return { mapping, statuses };
}
