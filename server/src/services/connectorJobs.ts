// Connected tools, organised by the job a business is trying to do.
//
// A company never has to know what "pawaPay" or "Africa's Talking" is. It picks a job
// ("Your customers pay you"), sees the way that already works with nothing connected,
// and sees the tools that can do the job automatically: how hard each is to set up,
// who pays for it, and whether it is ready. Each tool is a plugin registered against
// one or more jobs, so a new tool is one entry here and appears everywhere by itself.

export const CONNECTOR_JOBS = ['GET_PAID', 'MESSAGE_CUSTOMERS', 'ISSUE_TOKENS', 'TAX_INVOICES', 'EQUIPMENT_ALERTS', 'SPREADSHEETS', 'EMAIL_AND_FILES', 'OTHER_APPS'] as const;
export type ConnectorJobKey = typeof CONNECTOR_JOBS[number];

/** How hard a tool is to connect, in the words a business owner uses. */
export type PluginSetup = 'ONE_TAP' | 'WITH_HELP' | 'TECHNICAL';
export type PluginStatus = 'AVAILABLE' | 'COMING_SOON';

export type ConnectorPlugin = {
  key: string;
  /** Provider key in integration_connections, when the tool is an account connection. */
  providerKey: string | null;
  name: string;
  jobs: readonly ConnectorJobKey[];
  /** What connecting adds over the free way, in one sentence. */
  adds: string;
  setup: PluginSetup;
  /** Plain steps shown before connecting. */
  steps: readonly string[];
  whoPays: string;
  status: PluginStatus;
};

export type ConnectorJob = {
  key: ConnectorJobKey;
  title: string;
  /** Concrete example, so "payments" is never vague. */
  example: string;
  /** Work areas (capability keys) this job serves; a job shows when any is turned on, or always when empty. */
  workAreas: readonly string[];
  freeWay: { title: string; how: string; status: PluginStatus };
};

export const CONNECTOR_JOB_LIST: readonly ConnectorJob[] = [
  { key: 'GET_PAID', title: 'Your customers pay you',
    example: 'Mrs Banda pays her K350 instalment by mobile money, and Enerlectra marks it paid against her account.',
    workAreas: ['PAYMENT_RECONCILIATION', 'COLLECTIONS', 'PAYGO'],
    freeWay: { title: 'Record payments or upload your statement', how: 'Customers keep paying your till or bank as today. Record a payment, or upload your mobile-money or bank statement, and Enerlectra matches it to the customer.', status: 'AVAILABLE' } },
  { key: 'MESSAGE_CUSTOMERS', title: 'Message your customers',
    example: 'A payment reminder or a "your technician is coming at 10:00" message reaches the customer.',
    workAreas: ['COLLECTIONS', 'CUSTOMER_SUPPORT', 'WARRANTY', 'PAYGO', 'FIELD_SERVICE'],
    freeWay: { title: 'Send from your own phone', how: 'Enerlectra writes the message and opens WhatsApp or SMS on your phone with it filled in. Tap send, and it is kept in the customer’s history.', status: 'AVAILABLE' } },
  { key: 'ISSUE_TOKENS', title: 'Get tokens to customers on time',
    example: 'A customer pays K100 for electricity and receives the code within minutes, not days.',
    workAreas: ['PAYGO'],
    freeWay: { title: 'Enter the token; Enerlectra watches the clock', how: 'Staff enter the token as today. If a paid customer has no token after 15 minutes, a case opens on Home and the customer can be told their payment arrived.', status: 'AVAILABLE' } },
  { key: 'TAX_INVOICES', title: 'Smart Invoices for business customers',
    example: 'A mine buys a K40,000 system and needs a ZRA Smart Invoice to claim its VAT.',
    workAreas: ['SALES'],
    freeWay: { title: 'Record the Smart Invoice number', how: 'Invoice in ZRA’s free Smart Invoice portal or app and keep the invoice number with the sale in Enerlectra.', status: 'COMING_SOON' } },
  { key: 'EQUIPMENT_ALERTS', title: 'Know when equipment has a problem',
    example: 'A customer’s battery keeps tripping, and a maintenance job opens with the readings attached.',
    workAreas: ['MONITORING', 'MAINTENANCE', 'WARRANTY'],
    freeWay: { title: 'Log a fault or reading', how: 'The technician or customer reports the fault; record it as a monitoring alert with a photo of the inverter screen.', status: 'AVAILABLE' } },
  { key: 'SPREADSHEETS', title: 'Use the spreadsheets you already keep',
    example: 'Your Excel stock list or customer list comes into Enerlectra without retyping.',
    workAreas: ['STOCK', 'CUSTOMER_MANAGEMENT', 'PAYGO'],
    freeWay: { title: 'Upload an Excel or CSV file', how: 'Upload the file and match its columns; nothing to connect.', status: 'AVAILABLE' } },
  { key: 'EMAIL_AND_FILES', title: 'Customer emails and documents',
    example: 'A customer’s complaint email becomes part of their support case.',
    workAreas: ['CUSTOMER_SUPPORT', 'CUSTOMER_MANAGEMENT', 'CONTRACT_MANAGEMENT'],
    freeWay: { title: 'Add it to the case yourself', how: 'Copy the important part of an email or attach the document to the customer or case.', status: 'AVAILABLE' } },
  { key: 'OTHER_APPS', title: 'Use the other apps you work with',
    example: 'Look up a site’s output in your monitoring app, or a record in your accounting app, right from Home.',
    workAreas: [],
    freeWay: { title: 'Keep using them as today', how: 'Nothing changes in your other apps. Connect one when you want its tools inside Enerlectra.', status: 'AVAILABLE' } },
];

export const CONNECTOR_PLUGINS: readonly ConnectorPlugin[] = [
  { key: 'pawapay', providerKey: 'PAWAPAY_MOBILE_MONEY', name: 'Mobile money collection (pawaPay)', jobs: ['GET_PAID'],
    adds: 'Ask a customer to pay from your screen: a prompt appears on their phone, the money lands in your account, and Enerlectra marks it paid by itself.',
    setup: 'WITH_HELP', status: 'AVAILABLE',
    steps: ['Open a pawaPay merchant account for your business (they check your PACRA certificate, TPIN and ID).', 'Connect it here with help from someone you trust.', 'Verify your account and test in the sandbox before using real payments.'],
    whoPays: 'Your business pays pawaPay according to its merchant agreement.' },
  { key: 'whatsapp-business', providerKey: 'WHATSAPP_BUSINESS', name: 'WhatsApp Business', jobs: ['MESSAGE_CUSTOMERS'],
    adds: 'Receive customer messages and send permitted replies from support cases. Keep using your WhatsApp Business app.',
    setup: 'ONE_TAP', status: 'AVAILABLE',
    steps: ['Sign in with the Facebook account that manages your WhatsApp Business number.', 'Choose the number and approve.'],
    whoPays: 'Meta may charge your business according to its messaging rates.' },
  { key: 'business-phone', providerKey: 'PHONE_SMS_GATEWAY', name: 'Your business phone (SMS)', jobs: ['MESSAGE_CUSTOMERS'],
    adds: 'Reminders go out from your own business SIM, and customers’ replies show on their records. No new account.',
    setup: 'WITH_HELP', status: 'AVAILABLE',
    steps: ['On an Android phone with your business SIM, install the free SMS Gateway app from its GitHub page.', 'In the app, turn on Cloud server and copy the username and password it shows.', 'Enter them here, then send a test SMS to your own phone to go live.'],
    whoPays: 'Free. Texts use your SIM’s normal airtime or SMS bundle.' },
  { key: 'africas-talking-sms', providerKey: 'AFRICAS_TALKING_SMS', name: 'SMS (Africa’s Talking)', jobs: ['MESSAGE_CUSTOMERS', 'ISSUE_TOKENS'],
    adds: 'Messages and tokens reach any phone, including basic phones, without anyone pressing send.',
    setup: 'WITH_HELP', status: 'AVAILABLE',
    steps: ['Open an Africa’s Talking account and top it up.', 'Register your business name as the SMS sender (about 1–3 weeks per network).', 'Connect it here with help, send a test SMS to your own phone, then go live.'],
    whoPays: 'Your business pays SMS charges from its own Africa’s Talking balance.' },
  { key: 'openpaygo', providerKey: null, name: 'OpenPAYGO tokens', jobs: ['ISSUE_TOKENS'],
    adds: 'Tokens are generated inside Enerlectra the moment a payment arrives, for devices whose keys you hold.',
    setup: 'WITH_HELP', status: 'COMING_SOON', steps: [], whoPays: 'Free and open source.' },
  { key: 'victron-vrm', providerKey: 'VICTRON_VRM', name: 'Victron', jobs: ['EQUIPMENT_ALERTS'],
    adds: 'Faults on your customers’ Victron systems arrive on the equipment record by themselves, ready for a warranty check and a visit.',
    setup: 'WITH_HELP', status: 'AVAILABLE', steps: ['In your Victron VRM account, make an access token for Enerlectra.', 'Paste it here. Enerlectra only reads; it can’t change your systems.'], whoPays: 'Free.' },
  { key: 'deye-cloud', providerKey: 'DEYE_CLOUD', name: 'Deye', jobs: ['EQUIPMENT_ALERTS'],
    adds: 'Faults on your customers’ Deye inverters arrive on the equipment record by themselves, ready for a warranty check and a visit.',
    setup: 'WITH_HELP', status: 'AVAILABLE', steps: ['On developer.deyecloud.com, sign in with your DeyeCloud account and create an application.', 'Enter its ID and secret here with your DeyeCloud sign-in. Enerlectra only reads; it can’t change your systems.'], whoPays: 'Free within Deye’s monthly allowance.' },
  { key: 'solarman', providerKey: 'SOLARMAN', name: 'SOLARMAN', jobs: ['EQUIPMENT_ALERTS'],
    adds: 'Faults on the inverters you follow in SOLARMAN, whoever made them, arrive on the equipment record by themselves, ready for a warranty check and a visit.',
    setup: 'WITH_HELP', status: 'AVAILABLE', steps: ['Ask SOLARMAN support for API access. They send you an app ID and secret.', 'Enter them here with your SOLARMAN sign-in. Enerlectra only reads; it can’t change your systems.'],
    whoPays: 'Free for a few plants on a personal account. SOLARMAN charges business accounts.' },
  { key: 'digitax', providerKey: 'DIGITAX', name: 'DigiTax', jobs: ['TAX_INVOICES'],
    adds: 'Send an invoice to ZRA from the sale itself. ZRA’s receipt number and code come back onto the invoice you give your customer.',
    setup: 'WITH_HELP', status: 'AVAILABLE', steps: ['Open a DigiTax account for your business and register it for ZRA Smart Invoice there.', 'Copy your business’s key from DigiTax and paste it here.'],
    whoPays: 'Your business pays DigiTax according to its own agreement with them.' },
  { key: 'growatt', providerKey: null, name: 'Growatt', jobs: ['EQUIPMENT_ALERTS'],
    adds: 'Faults on your customers’ Growatt inverters arrive on the equipment record by themselves.',
    setup: 'WITH_HELP', status: 'COMING_SOON', steps: [], whoPays: 'Not confirmed yet.' },
  { key: 'google-sheets', providerKey: 'GOOGLE_WORKSPACE', name: 'Google Sheets', jobs: ['SPREADSHEETS'],
    adds: 'Choose existing spreadsheets, create new ones, edit and save rows inside Enerlectra.',
    setup: 'ONE_TAP', status: 'AVAILABLE', steps: ['Connect your Google account, choose only the spreadsheets you want to use here.'], whoPays: 'Free.' },
  { key: 'microsoft365', providerKey: 'MICROSOFT_365', name: 'Microsoft 365', jobs: ['SPREADSHEETS','EMAIL_AND_FILES','OTHER_APPS'],
    adds: 'Open the connected business Outlook mailbox, selected Excel and OneDrive files, and Microsoft Calendar as separate tools.',
    setup: 'ONE_TAP', status: 'AVAILABLE',
    steps: ['Sign in with the Microsoft work account your business uses.', 'Choose the tools and allow their access.'], whoPays: 'Your existing Microsoft 365 business plan.' },
  { key: 'gmail', providerKey: 'GOOGLE_WORKSPACE', name: 'Gmail', jobs: ['EMAIL_AND_FILES'],
    adds: 'Customer emails come into Enerlectra and can be linked to their support cases.',
    setup: 'ONE_TAP', status: 'AVAILABLE', steps: ['Sign in with Google and allow Enerlectra to read your business email.'], whoPays: 'Free.' },
  { key: 'gmail-send', providerKey: 'GOOGLE_WORKSPACE', name: 'Gmail sending', jobs: ['EMAIL_AND_FILES'],
    adds: 'Compose email and reply inside Enerlectra from the approved business account.',
    setup: 'ONE_TAP', status: 'AVAILABLE', steps: ['Connect Gmail, then separately approve email sending.'], whoPays: 'Free.' },
  { key: 'google-calendar', providerKey: 'GOOGLE_WORKSPACE', name: 'Google Calendar', jobs: ['EMAIL_AND_FILES'],
    adds: 'See your business calendar next to your visits, add events, and put a visit on the calendar.',
    setup: 'ONE_TAP', status: 'AVAILABLE', steps: ['Sign in with Google and allow calendar access.'], whoPays: 'Free.' },
  { key: 'mcp-app', providerKey: 'MCP_APP', name: 'Any app with an MCP address', jobs: ['OTHER_APPS'],
    adds: 'Its tools appear under Tools on Home, and Ellie can use the ones that only look things up. Every tool starts off; you choose.',
    setup: 'WITH_HELP', status: 'AVAILABLE',
    steps: ['Ask the app’s provider for its MCP address and a key.', 'Add them here; Enerlectra checks the app answers.', 'Switch on the tools your team may use.'],
    whoPays: 'Free in Enerlectra. Your account with that app stays as it is.' },
  // Planned: each needs the provider's agreement or partner access before it can be connected.
  { key: 'paygops', providerKey: null, name: 'PaygOps', jobs: ['ISSUE_TOKENS'],
    adds: 'Payment, contract credit and device status from PaygOps, next to the customer’s account.',
    setup: 'WITH_HELP', status: 'COMING_SOON', steps: [], whoPays: 'Your business’s own PaygOps plan.' },
  { key: 'flutterwave', providerKey: null, name: 'Flutterwave', jobs: ['GET_PAID'],
    adds: 'Check a payment in your existing Flutterwave account against what the customer owes.',
    setup: 'WITH_HELP', status: 'COMING_SOON', steps: [], whoPays: 'Your business pays Flutterwave its usual fees.' },
  { key: 'odoo', providerKey: null, name: 'Odoo', jobs: ['OTHER_APPS'],
    adds: 'Compare invoices and payments already in your Odoo accounting with the work in Enerlectra.',
    setup: 'WITH_HELP', status: 'COMING_SOON', steps: [], whoPays: 'Your business’s own Odoo plan.' },
  { key: 'opensolar', providerKey: null, name: 'OpenSolar', jobs: ['OTHER_APPS'],
    adds: 'Your design handover from OpenSolar, kept with the installation and commissioning.',
    setup: 'WITH_HELP', status: 'COMING_SOON', steps: [], whoPays: 'OpenSolar charges for its connection per project.' },
];

export type ConnectionRow = {
  id: string; provider_key: string; status: string; configuration?: Record<string, unknown> | null;
  credential_ciphertext?: string | null; sync_status?: string | null;
  last_sync_at?: string | null; last_event_at?: string | null; last_error_code?: string | null;
  access_scopes?: Record<string, unknown> | null;
  actionEvidence?: { gmailReadAt?: string; gmailSendAuthorized?: boolean; gmailSentAt?: string; gmailSentSubjectBound?: boolean; calendarWorkedAt?: string; whatsappMessageAt?: string; paymentCompletedAt?: string; sheetsPickerAuthorized?: boolean; sheetsOpenedAt?: string; equipmentReadAt?: string; taxInvoiceAt?: string };
};
/**
 * NOT_CONNECTED, SETTING_UP, TESTING: not usable for live work yet.
 * CONNECTED: signed in on a live account, but nothing has shown it works yet (or not for a month).
 * WORKING: the job's own action succeeded recently (a message came in or went out, a sync finished,
 *   a test payment or test SMS passed). Only this state says the tool is doing the job.
 * NEEDS_ATTENTION: the provider's last answer was an error.
 */
export type PluginState = 'NOT_CONNECTED' | 'SETTING_UP' | 'TESTING' | 'CONNECTED' | 'WORKING' | 'NEEDS_ATTENTION';
import { EQUIPMENT_ADAPTERS } from './equipment/index.js';
import { platformStopped, smsLiveVerified } from './liveSending.js';
import { googleSubjectEvidence } from './googleActionEvidence.js';
import { gmailSender, mailbox } from './gmailOutbound.js';
import { GOOGLE_CALENDAR_SCOPE, calendarAllowed } from './googleCalendar.js';
import { getSheetsPickerPublicConfig, sheetsPickerEnabled } from './googleSheetsPickerProvider.js';
import { TAX_PROVIDER } from './taxInvoices/index.js';
import type { SupabaseClient } from '@supabase/supabase-js';

/** Tools that need technical setup. Operators don't see them unless the business already uses one. */
const DEVELOPER_SETUP = new Set(['MCP_APP', 'PHONE_SMS_GATEWAY']);
const WORKING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

/**
 * Read only timestamp evidence for the exact tenant and connection. A provider's
 * generic last_event_at/last_sync_at does not prove a specific capability worked.
 * At most ten connections are inspected concurrently. Missing evidence fails closed.
 */
export async function withConnectorActionEvidence(db: SupabaseClient, organizationId: string, rows: readonly ConnectionRow[]) {
  const result: ConnectionRow[] = [];
  const pickerReady=sheetsPickerEnabled(organizationId)&&Boolean(getSheetsPickerPublicConfig());
  for (let offset = 0; offset < rows.length; offset += 10) {
    result.push(...await Promise.all(rows.slice(offset, offset + 10).map(async row => {
      const actionEvidence: NonNullable<ConnectionRow['actionEvidence']> = {};
      if (row.status !== 'ACTIVE') return { ...row, actionEvidence };
      try {
        if (row.provider_key === 'GOOGLE_WORKSPACE') {
          const { data: cursor, error } = await db.from('integration_sync_cursors')
            .select('last_successful_run_id').eq('organization_id', organizationId).eq('connection_id', row.id)
            .eq('resource_key', 'gmail_messages').maybeSingle();
          if (!error && cursor?.last_successful_run_id) {
            const { data: run, error: runError } = await db.from('integration_sync_runs')
              .select('completed_at,status').eq('organization_id', organizationId).eq('connection_id', row.id)
              .eq('id', cursor.last_successful_run_id).maybeSingle();
            if (!runError && run?.status === 'SUCCEEDED' && run.completed_at) actionEvidence.gmailReadAt = run.completed_at;
          }
          const sender=gmailSender(row.configuration,organizationId);
          if(sender){
            actionEvidence.gmailSendAuthorized=true;
            const subjectHash=googleSubjectEvidence(row.configuration);
            // A provider import updates the From header, but preserves native
            // provenance. New evidence is bound to the exact Google subject,
            // so a display name or consent expansion cannot erase proof.
            const sentQuery=()=>db.from('communication_messages').select('occurred_at')
              .eq('organization_id',organizationId).eq('connection_id',row.id).eq('channel','EMAIL')
              .eq('direction','OUTBOUND').eq('delivery_status','SENT').eq('provenance->>source','GMAIL_NATIVE_SEND')
              .not('provider_message_id','is',null);
            if(subjectHash){
              const {data:sent,error:sentError}=await sentQuery()
                .eq('provenance->>gmail_sender_subject_hash',subjectHash)
                .order('occurred_at',{ascending:false}).limit(1).maybeSingle();
              if(!sentError&&sent?.occurred_at){actionEvidence.gmailSentAt=sent.occurred_at;actionEvidence.gmailSentSubjectBound=true;}
            }
            // Legacy sends have no subject hash. Normalize only their stored
            // sender header, never message body or other recipient information,
            // and only accept proof from the current authorization period.
            const authorizedAt=time(row.configuration?.authorized_at);
            if(!actionEvidence.gmailSentSubjectBound && authorizedAt!==null){
              const {data:legacy,error:legacyError}=await db.from('communication_messages').select('occurred_at,sender:content->>from')
                .eq('organization_id',organizationId).eq('connection_id',row.id).eq('channel','EMAIL')
                .eq('direction','OUTBOUND').eq('delivery_status','SENT').eq('provenance->>source','GMAIL_NATIVE_SEND')
                .is('provenance->>gmail_sender_subject_hash',null).not('provider_message_id','is',null)
                .gte('occurred_at',new Date(authorizedAt).toISOString()).order('occurred_at',{ascending:false}).limit(25);
              const match=!legacyError&&legacy?.find(record=>mailbox(record.sender)===sender);
              if(match?.occurred_at && (time(actionEvidence.gmailSentAt)??0)<Date.parse(match.occurred_at)){
                actionEvidence.gmailSentAt=match.occurred_at;actionEvidence.gmailSentSubjectBound=false;
              }
            }
          }
          const subjectHash=googleSubjectEvidence(row.configuration);
          if(subjectHash && calendarAllowed(row.configuration,organizationId)){
            const {data:calendar,error:calendarError}=await db.from('audit_records').select('occurred_at')
              .eq('organization_id',organizationId).eq('resource_type','INTEGRATION_CONNECTION').eq('resource_id',row.id)
              .eq('action','GOOGLE_CALENDAR_ACTION_COMPLETED').eq('outcome','SUCCESS')
              .eq('metadata->>google_subject_hash',subjectHash).order('occurred_at',{ascending:false}).limit(1).maybeSingle();
            if(!calendarError&&calendar?.occurred_at)actionEvidence.calendarWorkedAt=calendar.occurred_at;
          }

          const subject=(row.configuration?.provider_identity as {subject?:unknown}|undefined)?.subject;
          if(pickerReady && typeof subject==='string'){
            const {data:grant,error:grantError}=await db.from('google_sheets_picker_grants').select('revision')
              .eq('organization_id',organizationId).eq('connection_id',row.id).eq('google_subject',subject).maybeSingle();
            if(!grantError&&grant?.revision){
              actionEvidence.sheetsPickerAuthorized=true;
              const {data:file,error:fileError}=await db.from('google_sheets_picker_files').select('opened_at')
                .eq('organization_id',organizationId).eq('connection_id',row.id).eq('google_subject',subject)
                .not('opened_at','is',null).order('opened_at',{ascending:false}).limit(1).maybeSingle();
              if(!fileError&&file?.opened_at)actionEvidence.sheetsOpenedAt=file.opened_at;
            }
          }
        } else if (Object.hasOwn(EQUIPMENT_ADAPTERS, row.provider_key)) {
          // Signing in proves nothing: a full check must have finished and found at least one device.
          const [checked, device] = await Promise.all([
            db.from('equipment_connection_checks').select('last_success_at').eq('organization_id', organizationId).eq('connection_id', row.id).maybeSingle(),
            db.from('equipment_connection_devices').select('id').eq('organization_id', organizationId).eq('connection_id', row.id).limit(1).maybeSingle(),
          ]);
          if (!checked.error && !device.error && device.data && checked.data?.last_success_at) actionEvidence.equipmentReadAt = checked.data.last_success_at;
        } else if (row.provider_key === TAX_PROVIDER) {
          // A key that signs in proves nothing: ZRA must have given a real receipt.
          const { data, error } = await db.from('tax_invoices').select('registered_at').eq('organization_id', organizationId).eq('connection_id', row.id)
            .eq('status', 'REGISTERED').eq('mode', 'LIVE').order('registered_at', { ascending: false }).limit(1).maybeSingle();
          if (!error && data?.registered_at) actionEvidence.taxInvoiceAt = data.registered_at;
        } else if (row.provider_key === 'WHATSAPP_BUSINESS') {
          const { data, error } = await db.from('communication_messages').select('occurred_at')
            .eq('organization_id', organizationId).eq('connection_id', row.id).eq('channel', 'WHATSAPP')
            .in('delivery_status', ['RECEIVED', 'DELIVERED', 'READ']).not('provider_message_id', 'is', null)
            .order('occurred_at', { ascending: false }).limit(1).maybeSingle();
          if (!error && data?.occurred_at) actionEvidence.whatsappMessageAt = data.occurred_at;
        } else if (row.provider_key === 'PAWAPAY_MOBILE_MONEY' && row.configuration?.environment === 'production' &&
                   row.configuration.account_verified === true && time(row.configuration.verified_at) !== null) {
          // The account check is not a payment. Exclude collections started before the
          // current token/environment was verified (including older sandbox requests).
          const { data, error } = await db.from('integration_mobile_money_collections').select('completed_at')
            .eq('organization_id', organizationId).eq('connection_id', row.id).eq('status', 'successful')
            .gte('initiated_at', String(row.configuration.verified_at)).not('completed_at', 'is', null)
            .not('last_reconciled_at', 'is', null).order('completed_at', { ascending: false }).limit(1).maybeSingle();
          if (!error && data?.completed_at) actionEvidence.paymentCompletedAt = data.completed_at;
        }
      } catch { /* Existing connection stays manageable; never claim success without evidence. */ }
      return { ...row, actionEvidence };
    })));
  }
  return result;
}

function googleToolAuthorized(pluginKey: string, row: ConnectionRow) {
  const scopes = Array.isArray(row.configuration?.granted_provider_scopes) ? row.configuration.granted_provider_scopes : [];
  if(row.access_scopes?.read !== true || !row.credential_ciphertext)return false;
  // The Picker grant is separate and per-file, not broad spreadsheets.readonly.
  if(pluginKey==='gmail-send')return row.actionEvidence?.gmailSendAuthorized===true;
  if(pluginKey==='google-sheets')return row.actionEvidence?.sheetsPickerAuthorized===true;
  if(pluginKey==='google-calendar')return scopes.includes(GOOGLE_CALENDAR_SCOPE);
  return scopes.includes('https://www.googleapis.com/auth/gmail.readonly');
}

/** A completed action, never account authentication or generic sync health. */
function lastWorked(plugin: ConnectorPlugin, row: ConnectionRow): number | null {
  if (plugin.key === 'gmail-send') return time(row.actionEvidence?.gmailSentAt);
  if (plugin.key === 'google-calendar') return time(row.actionEvidence?.calendarWorkedAt);
  if (plugin.key === 'gmail') return time(row.actionEvidence?.gmailReadAt);
  if (plugin.key === 'google-sheets') return time(row.actionEvidence?.sheetsOpenedAt);
  if (plugin.providerKey === 'WHATSAPP_BUSINESS') return time(row.actionEvidence?.whatsappMessageAt);
  if (plugin.providerKey === 'PAWAPAY_MOBILE_MONEY') return time(row.actionEvidence?.paymentCompletedAt);
  if (plugin.providerKey && Object.hasOwn(EQUIPMENT_ADAPTERS, plugin.providerKey)) return time(row.actionEvidence?.equipmentReadAt);
  if (plugin.providerKey === TAX_PROVIDER) return time(row.actionEvidence?.taxInvoiceAt);
  const proof = row.configuration?.live_verification as Record<string, unknown> | undefined;
  return smsLiveVerified(row) ? time(proof?.verified_at) : null;
}

/** The state of one tool for one company, from its own connections. */
export function pluginState(plugin: ConnectorPlugin, connections: readonly ConnectionRow[], connectedApps = 0, now = Date.now()):
  { state: PluginState; connectionId: string | null; lastWorkedAt: string | null } {
  if (!plugin.providerKey) return { state: 'NOT_CONNECTED', connectionId: null, lastWorkedAt: null };
  // Apps connected by MCP address are kept apart from account connections.
  if (plugin.providerKey === 'MCP_APP') return { state: connectedApps > 0 ? 'CONNECTED' : 'NOT_CONNECTED', connectionId: null, lastWorkedAt: null };
  const mine = connections.filter(c => c.provider_key === plugin.providerKey && c.status === 'ACTIVE');
  if (!mine.length) return { state: 'NOT_CONNECTED', connectionId: null, lastWorkedAt: null };
  const ready = mine.find(c => plugin.providerKey === 'GOOGLE_WORKSPACE' ? googleToolAuthorized(plugin.key, c) : Boolean(c.credential_ciphertext));
  if (!ready) return { state: 'SETTING_UP', connectionId: mine[0].id, lastWorkedAt: null };
  const environment = ready.configuration?.environment;
  // Live only once this company's own account has passed its live test.
  const live = plugin.providerKey === 'PHONE_SMS_GATEWAY' ? smsLiveVerified(ready)
    : plugin.providerKey === 'AFRICAS_TALKING_SMS' ? environment === 'live' && smsLiveVerified(ready)
    : plugin.providerKey === 'PAWAPAY_MOBILE_MONEY' ? environment === 'production' && ready.configuration?.account_verified === true
    : plugin.providerKey === TAX_PROVIDER ? ready.configuration?.mode === 'LIVE'
    : environment !== 'sandbox';
  if ((plugin.providerKey === 'PAWAPAY_MOBILE_MONEY' && (platformStopped('PAWAPAY_LIVE') || process.env.PAWAPAY_COLLECTION_STOP === 'true')) ||
      (['PHONE_SMS_GATEWAY','AFRICAS_TALKING_SMS'].includes(plugin.providerKey) && platformStopped('SMS'))) return { state: 'NEEDS_ATTENTION', connectionId: ready.id, lastWorkedAt: null };
  if (plugin.providerKey === TAX_PROVIDER && ready.last_error_code) return { state: 'NEEDS_ATTENTION', connectionId: ready.id, lastWorkedAt: null };
  if (!live) return { state: 'TESTING', connectionId: ready.id, lastWorkedAt: null };
  if (ready.last_error_code && !(['google-sheets','google-calendar'].includes(plugin.key) && ready.last_error_code.startsWith('GMAIL_'))) return { state: 'NEEDS_ATTENTION', connectionId: ready.id, lastWorkedAt: null };
  const observed = lastWorked(plugin, ready);
  const identityBoundSince = plugin.providerKey === 'PAWAPAY_MOBILE_MONEY'
    ? time(ready.configuration?.verified_at)
    : (plugin.key==='gmail'||(plugin.key==='gmail-send'&&!ready.actionEvidence?.gmailSentSubjectBound)) || plugin.providerKey === 'WHATSAPP_BUSINESS' || Object.hasOwn(EQUIPMENT_ADAPTERS, plugin.providerKey ?? '') ? time(ready.configuration?.authorized_at) : null;
  const worked = observed !== null && observed <= now && (identityBoundSince === null || observed >= identityBoundSince) ? observed : null;
  const lastWorkedAt = worked === null ? null : new Date(worked).toISOString();
  return { state: worked !== null && worked <= now && now - worked <= WORKING_WINDOW_MS ? 'WORKING' : 'CONNECTED', connectionId: ready.id, lastWorkedAt };
}

/**
 * Jobs for this company: only those its turned-on work areas need, each with the tools it can
 * connect today. Planned tools are not shown. Developer setup is shown only to a business that
 * already uses it. A tool that serves several jobs is listed once, under the first, with the
 * other jobs named, so one connection never looks like several.
 */
export function connectorJobsFor(input: { enabledWorkAreas: readonly string[]; connections: readonly ConnectionRow[]; listedProviders?: readonly string[]; listedCapabilities?: readonly string[]; connectedApps?: number; now?: number }) {
  const enabled = new Set(input.enabledWorkAreas);
  const listed = input.listedProviders ? new Set(input.listedProviders) : null;
  const capabilities = input.listedCapabilities ? new Set(input.listedCapabilities) : null;
  const jobs = CONNECTOR_JOB_LIST.filter(job => !job.workAreas.length || job.workAreas.some(area => enabled.has(area)));
  const shownJobs = new Set(jobs.map(job => job.key));
  const placed = new Set<string>();
  return jobs
    .map(job => ({
      ...job,
      workAreas: [...job.workAreas],
      tools: CONNECTOR_PLUGINS
        .filter(plugin => plugin.status === 'AVAILABLE' && plugin.jobs.includes(job.key))
        .filter(plugin => !plugin.providerKey || !listed || listed.has(plugin.providerKey))
        .filter(plugin => plugin.key !== 'microsoft365' || listed?.has('MICROSOFT_365') === true)
        .filter(plugin => !capabilities || plugin.key !== 'google-sheets' || capabilities.has('GOOGLE_WORKSPACE:sheets_picker'))
        .filter(plugin => plugin.key !== 'gmail-send' || capabilities?.has('GOOGLE_WORKSPACE:gmail_send') === true)
        .filter(plugin => plugin.key !== 'google-calendar' || capabilities?.has('GOOGLE_WORKSPACE:calendar') === true)
        .map(plugin => ({ plugin, ...pluginState(plugin, input.connections, input.connectedApps ?? 0, input.now) }))
        .filter(entry => !DEVELOPER_SETUP.has(entry.plugin.providerKey ?? '') || entry.state !== 'NOT_CONNECTED')
        .filter(entry => { if (placed.has(entry.plugin.key)) return false; placed.add(entry.plugin.key); return true; })
        .map(({ plugin, ...state }) => ({ key: plugin.key, providerKey: plugin.providerKey, name: plugin.name, adds: plugin.adds, setup: plugin.setup,
          steps: [...plugin.steps], whoPays: plugin.whoPays, status: plugin.status,
          alsoFor: plugin.jobs.filter(other => other !== job.key && shownJobs.has(other)).map(other => CONNECTOR_JOB_LIST.find(entry => entry.key === other)!.title),
          ...state })),
    }))
    // A job with nothing that works today is left out rather than shown as "coming soon".
    // "Other apps" is only shown once the business has one connected.
    .filter(job => job.tools.length > 0 || (job.freeWay.status === 'AVAILABLE' && job.workAreas.length > 0));
}
