/**
 * Customer notices for collections and warranty.
 *
 * The wording is composed on the server from the record itself, so a notice
 * always matches what the record says and the WhatsApp version lines up with a
 * Meta-approved template. Staff choose the record, purpose and channel; they do
 * not type free text into a business-initiated message.
 */
export const CUSTOMER_NOTICE_PURPOSES = ['COLLECTION_PAYMENT_REMINDER', 'WARRANTY_CLAIM_UPDATE', 'WARRANTY_COVERAGE_EXPIRY', 'PAYGO_PAYMENT_RECEIVED', 'INSTALLATION_STATUS_UPDATE', 'COMMISSIONING_STATUS_UPDATE', 'SERVICE_VISIT_STATUS_UPDATE'] as const;
export type CustomerNoticePurpose = typeof CUSTOMER_NOTICE_PURPOSES[number];
export const CUSTOMER_NOTICE_CHANNELS = ['SMS', 'WHATSAPP'] as const;
export type CustomerNoticeChannel = typeof CUSTOMER_NOTICE_CHANNELS[number];

export type WhatsAppTemplateRef = { name: string; language: string };
/** Template names Enerlectra proposes to Meta. An organisation can map its own approved names. */
export const DEFAULT_WHATSAPP_TEMPLATES: Partial<Record<CustomerNoticePurpose, WhatsAppTemplateRef>> = {
  COLLECTION_PAYMENT_REMINDER: { name: 'enerlectra_payment_reminder', language: 'en' },
  WARRANTY_CLAIM_UPDATE: { name: 'enerlectra_warranty_claim_update', language: 'en' },
  WARRANTY_COVERAGE_EXPIRY: { name: 'enerlectra_warranty_end_date', language: 'en' },
  PAYGO_PAYMENT_RECEIVED: { name: 'enerlectra_payment_recorded_v2', language: 'en' },
};

export type ComposedNotice = {
  purpose: CustomerNoticePurpose;
  text: string;
  /** Ordered body parameters for the WhatsApp template ({{1}}, {{2}} …). */
  templateParameters: string[];
};

export class CustomerNoticeError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'CustomerNoticeError'; }
}

const LUSAKA = 'Africa/Lusaka';
function clean(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}
export function formatNoticeDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T12:00:00Z' : value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: LUSAKA }).format(date);
}
export function formatNoticeAmount(amount: number, currency: string): string {
  return currency + ' ' + new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
}
// The whole name: the first word alone turns "Mrs Banda" into "Mrs" and "Kabwe Clinic" into "Kabwe".
function greetingName(name: string): string {
  return clean(name, 60) || 'there';
}

/** Messages to customers go out between 07:00 and 20:00 Lusaka time. */
export function isWithinCustomerMessagingHours(now = new Date()): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: LUSAKA }).format(now));
  return hour >= 7 && hour < 20;
}

export function composeCollectionReminder(input: {
  customerName: string; organizationName: string; description: string;
  amountDue: number; amountAllocated: number; currency: string; dueAt: string | null; status: string;
}, now = new Date()): ComposedNotice {
  if (!['OPEN', 'PARTIALLY_PAID'].includes(input.status)) throw new CustomerNoticeError('CUSTOMER_NOTICE_OBLIGATION_NOT_DUE');
  const outstanding = Number((input.amountDue - input.amountAllocated).toFixed(2));
  if (!(outstanding > 0)) throw new CustomerNoticeError('CUSTOMER_NOTICE_OBLIGATION_NOT_DUE');
  const name = greetingName(input.customerName);
  const organization = clean(input.organizationName, 60);
  const amount = formatNoticeAmount(outstanding, input.currency);
  const description = clean(input.description, 80);
  const due = formatNoticeDate(input.dueAt);
  const overdue = Boolean(input.dueAt && Date.parse(input.dueAt) < now.getTime());
  const when = due ? (overdue ? 'was due on ' + due : 'is due on ' + due) : 'is due';
  return {
    purpose: 'COLLECTION_PAYMENT_REMINDER',
    text: `Hello ${name}, this is ${organization}. Your payment of ${amount} for ${description} ${when}. If you have already paid, thank you and please ignore this message.`,
    templateParameters: [name, organization, amount, description, due ?? 'now'],
  };
}

const CLAIM_STATUS_WORDS: Record<string, string> = {
  OPEN: 'has been received', UNDER_REVIEW: 'is being reviewed', APPROVED: 'has been approved',
  REJECTED: 'was not approved', IN_REPAIR: 'is being repaired', RESOLVED: 'has been resolved', CLOSED: 'is now closed',
};
export function composeWarrantyClaimUpdate(input: {
  customerName: string; organizationName: string; title: string; status: string;
}): ComposedNotice {
  const words = CLAIM_STATUS_WORDS[input.status];
  if (!words) throw new CustomerNoticeError('CUSTOMER_NOTICE_CLAIM_STATUS_UNKNOWN');
  const name = greetingName(input.customerName);
  const organization = clean(input.organizationName, 60);
  const title = clean(input.title, 80);
  return {
    purpose: 'WARRANTY_CLAIM_UPDATE',
    text: `Hello ${name}, this is ${organization}. Your warranty claim "${title}" ${words}. We will contact you if we need anything else.`,
    templateParameters: [name, organization, title, words],
  };
}

export function composeWarrantyCoverageExpiry(input: {
  customerName: string; organizationName: string; coverageType: string; equipment: string; endsOn: string; status: string;
}, now = new Date()): ComposedNotice {
  if (input.status === 'VOID') throw new CustomerNoticeError('CUSTOMER_NOTICE_COVERAGE_VOID');
  const ends = formatNoticeDate(input.endsOn);
  if (!ends) throw new CustomerNoticeError('CUSTOMER_NOTICE_COVERAGE_INVALID');
  const name = greetingName(input.customerName);
  const organization = clean(input.organizationName, 60);
  const coverage = clean(input.coverageType, 40) || 'equipment';
  const equipment = clean(input.equipment, 80) || 'equipment';
  const ended = Date.parse(input.endsOn + 'T23:59:59+02:00') < now.getTime();
  return {
    purpose: 'WARRANTY_COVERAGE_EXPIRY',
    text: `Hello ${name}, this is ${organization}. The ${coverage} warranty on your ${equipment} ${ended ? 'ended' : 'ends'} on ${ends}. If you think this date is wrong or have a question about your warranty, reply to this message.`,
    templateParameters: [name, organization, coverage, equipment, ends],
  };
}

/** Picks the organisation's approved template name for a purpose, if it mapped one. */
export function whatsappTemplateFor(purpose: CustomerNoticePurpose, configuration: unknown): WhatsAppTemplateRef | null {
  const root = configuration && typeof configuration === 'object' && !Array.isArray(configuration) ? configuration as Record<string, unknown> : {};
  const templates = root.message_templates && typeof root.message_templates === 'object' ? root.message_templates as Record<string, unknown> : null;
  // Never reuse the old payment template promising a token delivery. New
  // lifecycle messages use an existing customer-opened chat only.
  if (['INSTALLATION_STATUS_UPDATE','COMMISSIONING_STATUS_UPDATE','SERVICE_VISIT_STATUS_UPDATE'].includes(purpose)) return null;
  const mapped = templates?.[purpose];
  if (!mapped || typeof mapped !== 'object') return null;
  const { name, language } = mapped as Record<string, unknown>;
  if (typeof name !== 'string' || !/^[a-z0-9_]{1,512}$/.test(name)) return null;
  if(purpose==='PAYGO_PAYMENT_RECEIVED'&&name!=='enerlectra_payment_recorded_v2')return null;
  return { name, language: typeof language === 'string' && /^[a-z]{2,3}(_[A-Z]{2})?$/.test(language) ? language : 'en' };
}

/** A PAYGo customer paid and is waiting for a token: tell them the money arrived. */
export function composePaygoPaymentReceived(input: {
  customerName: string; organizationName: string; amount: number; currency: string; tokenSent: boolean;
}): ComposedNotice {
  if (input.tokenSent) throw new CustomerNoticeError('CUSTOMER_NOTICE_TOKEN_ALREADY_SENT');
  const name = greetingName(input.customerName);
  const organization = clean(input.organizationName, 60);
  const amount = formatNoticeAmount(input.amount, input.currency);
  return {
    purpose: 'PAYGO_PAYMENT_RECEIVED',
    text: `Hello ${name}, this is ${organization}. We have recorded your payment of ${amount}. Token delivery has not been confirmed. Please reply if you need help.`,
    templateParameters: [name, organization, amount],
  };
}


type StatusPurpose='INSTALLATION_STATUS_UPDATE'|'COMMISSIONING_STATUS_UPDATE'|'SERVICE_VISIT_STATUS_UPDATE';
const lifecycleWords:Record<StatusPurpose,Record<string,string>>={
 INSTALLATION_STATUS_UPDATE:{OPEN:'Your installation request is recorded.',PLANNED:'Your installation is being planned.',SCHEDULED:'Your installation is scheduled.',IN_PROGRESS:'Your installation work is in progress.',ON_HOLD:'Your installation is on hold. Please contact us for the next step.',INSTALLED:'Your installation work has been recorded as complete. Testing and handover are separate steps.',CANCELLED:'Your installation booking has been cancelled.'},
 COMMISSIONING_STATUS_UPDATE:{OPEN:'Testing of your equipment is planned.',IN_PROGRESS:'Testing of your equipment is in progress.',PASSED:'The recorded commissioning tests passed. Acceptance is still pending.',FAILED:'Some commissioning checks did not pass. Further checks are needed.',REQUIRES_RETEST:'Your equipment needs further commissioning tests.',ACCEPTED:'The commissioning results have been reviewed and accepted.'},
 SERVICE_VISIT_STATUS_UPDATE:{OPEN:'Your service visit is recorded.',DISPATCHED:'A technician has been assigned to your visit.',ACCEPTED:'The technician has accepted your service visit.',EN_ROUTE:'Your technician is on the way.',ON_SITE:'Your technician has recorded arrival at your site.',IN_PROGRESS:'Your service visit is in progress.',COMPLETED:'Your service visit has been recorded as complete. Please let us know if the problem remains.',FAILED:'Your service visit could not be completed. Please contact us for the next step.',CANCELLED:'Your service visit has been cancelled.'},
};
export function composeLifecycleUpdate(input:{purpose:StatusPurpose;customerName:string;organizationName:string;status:string;scheduledStart?:string|null;equipmentRecorded?:boolean}):ComposedNotice{
 let words=lifecycleWords[input.purpose][input.status];
 if(!words)throw new CustomerNoticeError('CUSTOMER_NOTICE_STATUS_UNKNOWN');
 if(input.purpose==='INSTALLATION_STATUS_UPDATE'&&input.equipmentRecorded&&!['INSTALLED','CANCELLED'].includes(input.status))
   words='The quoted equipment has been recorded as installed at your site. The installation handover is not yet recorded.';
 const name=greetingName(input.customerName),organization=clean(input.organizationName,60);
 const schedule=input.purpose==='SERVICE_VISIT_STATUS_UPDATE'&&['OPEN','DISPATCHED','ACCEPTED'].includes(input.status)?formatNoticeDate(input.scheduledStart):null;
 const date=schedule?' The recorded visit date is '+schedule+'.':'';
 return {purpose:input.purpose,text:'Hello '+name+', this is '+organization+'. '+words+date,templateParameters:[]};
}
