import { microsoft365Enabled, MS_PROVIDER } from './microsoft365.js';
import { EQUIPMENT_ADAPTERS, equipmentConnectionsEnabled } from './equipment/index.js';
import { taxInvoicesEnabled, TAX_PROVIDER } from './taxInvoices/index.js';
import { googleCalendarEnabled } from './googleCalendar.js';
import {gmailSendingEnabled} from './gmailOutbound.js';
import {googleSheetsEnabled} from './googleSheetsRange.js';
import {getSheetsPickerPublicConfig,sheetsPickerEnabled} from './googleSheetsPickerProvider.js';

export const MARKETPLACE_CATEGORIES = [
  { key: 'PAYGO_CREDIT_OPERATIONS', label: 'PAYGo & credit operations', description: 'Follow customer accounts, instalments and equipment access.' },
  { key: 'MESSAGING', label: 'Messages', description: 'Bring customer messages into the work they relate to.' },
  { key: 'MOBILE_MONEY', label: 'Payments', description: 'Check transactions on the payment rails your business already uses.' },
  { key: 'ACCOUNTING_ERP', label: 'Accounting & ERP', description: 'Compare invoices, receipts and business records.' },
  { key: 'ASSET_MONITORING', label: 'Asset monitoring', description: 'Review equipment readings and alarms alongside service work.' },
  { key: 'SOLAR_DESIGN', label: 'Solar design & engineering', description: 'Keep design handovers with installations and commissioning.' },
  { key: 'OTHER_APPS', label: 'Other apps', description: 'Any app that offers an MCP address: use its tools on Home and with Ellie.' },
] as const;
export type MarketplaceCategory = typeof MARKETPLACE_CATEGORIES[number]['key'];
export type MarketplaceWorkArea = { key: string; label: string };
const workArea = {
  relationships: { key: 'CUSTOMER_MANAGEMENT', label: 'Customers' },
  support: { key: 'CUSTOMER_SUPPORT', label: 'Customer support' },
  reconciliation: { key: 'PAYMENT_RECONCILIATION', label: 'Payment reconciliation' },
  collections: { key: 'COLLECTIONS', label: 'Collections' },
  contracts: { key: 'CONTRACT_MANAGEMENT', label: 'Contract management' },
  monitoring: { key: 'MONITORING', label: 'Monitoring' },
  maintenance: { key: 'MAINTENANCE', label: 'Maintenance' },
  installation: { key: 'INSTALLATION', label: 'Installation' },
  commissioning: { key: 'COMMISSIONING', label: 'Commissioning' },
  sales: { key: 'SALES', label: 'Quotes & invoices' },
} as const;

export type MarketplaceAvailability = 'AVAILABLE' | 'SETUP_REQUIRED' | 'COMING_SOON';
export type MarketplaceCapability = {
  key: string;
  label: string;
  availability: 'AVAILABLE' | 'PLANNED';
  access: 'READ' | 'WRITE' | 'INBOUND' | 'IMPORT';
};
export type MarketplaceProvider = {
  providerKey: string;
  name: string;
  category: MarketplaceCategory | 'DEVELOPER_TOOLS';
  workAreas: readonly MarketplaceWorkArea[];
  connectionMethod: string;
  availability: MarketplaceAvailability;
  description: string;
  existingAccountRequired: boolean;
  accountCreationByEnerlectra: false;
  authorizationModel: string;
  regions: string[];
  capabilities: MarketplaceCapability[];
  productBoundary: string;
  userFacing?: boolean;
};

const providerCatalog: readonly MarketplaceProvider[] = [
  {
    providerKey: 'GOOGLE_WORKSPACE',
    name: 'Google',
    category: 'MESSAGING',
    workAreas: [workArea.relationships, workArea.support],
    connectionMethod: 'ONE_GOOGLE_ACCOUNT_OAUTH',
    availability: 'AVAILABLE',
    description: 'Connect the Google account your organisation already uses. One provider connection is the parent for the Google services your organisation authorizes.',
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Google OAuth 2.0 / OpenID Connect with incremental, least-privilege scopes.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'gmail_read', label: 'Read Gmail messages', availability: 'AVAILABLE', access: 'READ' },
      { key: 'gmail_send', label: 'Send and reply to email', availability: 'PLANNED', access: 'WRITE' },
      { key: 'sheets_read', label: 'Saved spreadsheet data (legacy reader)', availability: 'PLANNED', access: 'READ' },
      { key: 'sheets_picker', label: 'Open, edit and create selected spreadsheets', availability: 'PLANNED', access: 'WRITE' },
      { key: 'drive_file_access', label: 'Google Drive files and file picker', availability: 'PLANNED', access: 'READ' },
      { key: 'docs_read', label: 'Google Docs', availability: 'PLANNED', access: 'READ' },
      { key: 'calendar', label: 'See and plan on Google Calendar', availability: 'PLANNED', access: 'WRITE' },
    ],
    productBoundary: 'One Google account connection; Gmail reading and optional sending use separate scopes. Selected spreadsheet editing and creation use per-file consent only when configured. Other Workspace services are not available.',
  },
  {
    providerKey: MS_PROVIDER,
    name: 'Microsoft 365',
    category: 'MESSAGING',
    workAreas: [workArea.relationships, workArea.support, workArea.installation],
    connectionMethod: 'ONE_MICROSOFT_ACCOUNT_OAUTH',
    availability: 'SETUP_REQUIRED',
    description: 'Use the Outlook mailbox, selected business OneDrive and Excel files, and calendar your team already works with.',
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Microsoft Entra organizational-account OAuth with delegated, explicitly chosen permissions. No tenant-wide application permissions.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'outlook_read', label: 'Read Outlook email', availability: 'AVAILABLE', access: 'READ' },
      { key: 'outlook_send', label: 'Send and reply to Outlook email', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'onedrive_files', label: 'Choose business OneDrive files', availability: 'AVAILABLE', access: 'READ' },
      { key: 'excel_workbooks', label: 'Read and edit selected Excel workbooks', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'microsoft_calendar', label: 'Read and edit the connected account’s appointments', availability: 'AVAILABLE', access: 'WRITE' },
    ],
    productBoundary: 'Direct bounded Graph access to a dedicated business account only: no shared mailboxes, other users, tenant-wide directory, SharePoint team libraries, Word editing, automatic sends or meeting invitations. Excel requires the delegated Files.ReadWrite scope, but Enerlectra only opens and edits files chosen by the workspace owner.',
  },
  {
    providerKey: 'LENCO_MOBILE_MONEY',
    userFacing: false, // Keep metadata for existing connections and evidence, not new discovery.
    name: 'Mobile Money',
    category: 'MOBILE_MONEY',
    workAreas: [workArea.reconciliation],
    connectionMethod: 'TENANT_MERCHANT_ONBOARDING_REQUIRED',
    availability: 'SETUP_REQUIRED',
    description: 'Mobile Money is not yet enabled for collections. Each organisation must complete independent Lenco merchant onboarding and verify its own settlement destination.',
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Tenant-specific Lenco merchant onboarding and settlement routing must be verified with Lenco. Enerlectra-managed platform credentials must never route tenant collections to EDE’s master merchant account.',
    regions: ['ZM'],
    capabilities: [
      { key: 'mtn_collections', label: 'MTN MoMo collections', availability: 'PLANNED', access: 'WRITE' },
      { key: 'airtel_collections', label: 'Airtel Money collections', availability: 'PLANNED', access: 'WRITE' },
      { key: 'zamtel_collections', label: 'Zamtel Kwacha collections', availability: 'PLANNED', access: 'WRITE' },
      { key: 'status_reconciliation', label: 'Collection status reconciliation', availability: 'PLANNED', access: 'READ' },
      { key: 'payouts', label: 'Payouts and transfers', availability: 'PLANNED', access: 'WRITE' },
    ],
    productBoundary: 'MTN, Airtel and Zamtel remain intended payment rails under one Mobile Money capability. Live collections and reconciliation are blocked until tenant-specific merchant ownership and direct settlement routing are confirmed by Lenco. Payouts are not implemented.',
  },
  {
    providerKey: 'PAWAPAY_MOBILE_MONEY',
    userFacing: false, // Listed unless the platform stop PAWAPAY_STOP is on; see listMarketplaceProviders.
    name: 'pawaPay',
    category: 'MOBILE_MONEY',
    workAreas: [workArea.collections, workArea.reconciliation],
    connectionMethod: 'OPERATOR_OWNED_PAWAPAY_ACCOUNT',
    availability: 'SETUP_REQUIRED',
    description: 'Request MTN, Airtel and Zamtel mobile-money payments into your own pawaPay account and see each payment\'s status here.',
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Each organisation opens its own pawaPay merchant account and saves that account\'s API token here. Payments settle from pawaPay to the organisation; Enerlectra never holds or routes the money.',
    regions: ['ZM'],
    capabilities: [
      { key: 'mtn_collections', label: 'MTN MoMo collections', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'airtel_collections', label: 'Airtel Money collections', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'zamtel_collections', label: 'Zamtel Kwacha collections', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'status_reconciliation', label: 'Payment status and callbacks', availability: 'AVAILABLE', access: 'READ' },
      { key: 'payouts', label: 'Payouts and refunds', availability: 'PLANNED', access: 'WRITE' },
    ],
    productBoundary: 'Payment requests and their status only. A completed payment is pawaPay\'s report of the deposit, not proof of settlement to the operator\'s bank. Live (production) payments stay off unless the deployment enables them. Payouts and refunds are not implemented.',
  },
  {
    providerKey: 'PAYGOPS',
    name: 'PaygOps',
    category: 'PAYGO_CREDIT_OPERATIONS',
    workAreas: [workArea.collections, workArea.reconciliation, workArea.contracts, workArea.support],
    connectionMethod: 'NOT_YET_AVAILABLE',
    availability: 'COMING_SOON',
    description: 'Planned pilot: help teams check payment, contract credit and device status without changing the tools they use to collect payments.',
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Operator-authorized, read-only access. Hosted API permissions and available fields have not been verified.',
    regions: ['ZM'],
    capabilities: [
      { key: 'paygo_payment_evidence', label: 'Payments recorded by PaygOps', availability: 'PLANNED', access: 'READ' },
      { key: 'paygo_contract_credit', label: 'Contract balances and credits', availability: 'PLANNED', access: 'READ' },
      { key: 'paygo_device_status', label: 'Verified device status, where available', availability: 'PLANNED', access: 'READ' },
    ],
    productBoundary: 'Not connectable today. A PaygOps payment record is not proof of settlement or device unlock. Enerlectra does not collect payments, issue tokens or change device state through this planned connection.',
  },
  {
    providerKey: 'WHATSAPP_BUSINESS',
    name: 'WhatsApp Business',
    category: 'MESSAGING',
    workAreas: [workArea.relationships, workArea.support, workArea.collections],
    connectionMethod: 'META_EMBEDDED_SIGNUP_V4',
    availability: 'SETUP_REQUIRED',
    description: 'Connect the WhatsApp Business account your organisation already uses. Connect an eligible existing WhatsApp Business App number through Meta-authorized coexistence.',
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Enerlectra-managed Meta Embedded Signup v4; the customer signs in and authorizes selected business assets. Meta app setup, review, token exchange and webhook subscription are Enerlectra responsibilities.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'inbound_messages', label: 'Inbound business messages', availability: 'AVAILABLE', access: 'INBOUND' },
      { key: 'message_statuses', label: 'Message delivery statuses', availability: 'AVAILABLE', access: 'INBOUND' },
      { key: 'business_app_message_echoes', label: 'Messages sent from WhatsApp Business App', availability: 'PLANNED', access: 'INBOUND' },
      { key: 'contacts_and_history', label: 'Permitted contacts and chat history sync', availability: 'PLANNED', access: 'IMPORT' },
      { key: 'outbound_messages', label: 'Replies inside the 24-hour customer service window', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'template_notices', label: 'Payment reminders and warranty notices with Meta-approved templates', availability: 'AVAILABLE', access: 'WRITE' },
    ],
    productBoundary: 'The customer-facing connection journey supports Meta-authorized WhatsApp Business App coexistence only. Eligibility and account authorization are confirmed by Meta; unsupported personal-account sync and link-only messaging are not represented as connected integrations.',
  },
  {
    providerKey: 'PHONE_SMS_GATEWAY',
    name: 'Business phone (SMS)',
    category: 'MESSAGING',
    workAreas: [workArea.collections, workArea.support],
    connectionMethod: 'API_KEY',
    availability: 'SETUP_REQUIRED',
    description: 'Send reminders from your own business SIM and see customers’ replies on their records, using an Android phone.',
    existingAccountRequired: false,
    accountCreationByEnerlectra: false,
    authorizationModel: 'The organisation installs the open-source SMS Gateway for Android app on its own business phone and enters the app’s cloud login. Enerlectra encrypts the login and never shows it again.',
    regions: ['ZM'],
    capabilities: [
      { key: 'sms_notices', label: 'Payment reminders and warranty notices by SMS from your SIM', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'sms_direct', label: 'Texts to a customer from their record', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'sms_replies', label: 'Customer replies on their record', availability: 'AVAILABLE', access: 'INBOUND' },
      { key: 'sms_delivery_reports', label: 'Sent and delivered status', availability: 'AVAILABLE', access: 'INBOUND' },
    ],
    productBoundary: 'Only texts from numbers saved on one customer are kept; the phone’s other messages are never stored. Messages pass through the SMS Gateway cloud service unless the company runs its own server. Bulk and marketing SMS are not offered.',
  },
  {
    providerKey: 'AFRICAS_TALKING_SMS',
    name: "Africa's Talking SMS",
    category: 'MESSAGING',
    workAreas: [workArea.collections, workArea.support],
    connectionMethod: 'API_KEY',
    availability: 'SETUP_REQUIRED',
    description: "Use your organisation's own Africa's Talking account for SMS notices and test two-way texts on customer records.",
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: "The organisation opens its own Africa's Talking account, registers its sender ID and enters its username and API key. Enerlectra encrypts the key and never shows it again.",
    regions: ['ZM'],
    capabilities: [
      { key: 'sms_notices', label: 'Payment reminders and warranty notices by SMS', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'sms_delivery_reports', label: 'SMS delivery reports', availability: 'AVAILABLE', access: 'INBOUND' },
      { key: 'sms_direct', label: 'Direct SMS from a customer record (sandbox)', availability: 'AVAILABLE', access: 'WRITE' },
      { key: 'sms_replies', label: 'Customer replies on a connected shortcode (sandbox)', availability: 'AVAILABLE', access: 'INBOUND' },
    ],
    productBoundary: 'Staff can test one-to-one SMS using their business account and a reply shortcode. Live direct SMS is off by default; bulk SMS, marketing and voice are not offered here.',
  },
  {
    providerKey: 'FLUTTERWAVE',
    name: 'Flutterwave',
    category: 'MOBILE_MONEY',
    workAreas: [workArea.reconciliation],
    connectionMethod: 'NOT_YET_AVAILABLE',
    availability: 'COMING_SOON',
    description: "Check a payment on the operator’s existing Flutterwave account and compare it with the expected receipt.",
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Planned operator-authorized read-only access. A live connection has not been verified.',
    regions: ['ZM'],
    capabilities: [
      { key: 'transaction_status', label: 'Transaction status', availability: 'PLANNED', access: 'READ' },
      { key: 'settlement_read', label: 'Settlement evidence', availability: 'PLANNED', access: 'READ' },
    ],
    productBoundary: "Checking a transaction and confirming settlement are separate. No charges, transfers or payouts.",
  },
  {
    providerKey: 'ODOO',
    name: 'Odoo',
    category: 'ACCOUNTING_ERP',
    workAreas: [workArea.reconciliation, workArea.contracts],
    connectionMethod: 'NOT_YET_AVAILABLE',
    availability: 'COMING_SOON',
    description: "Compare invoice and payment records already held in the operator’s accounting system.",
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Planned operator-authorized read-only access. A live connection has not been verified.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'invoice_read', label: 'Invoice records', availability: 'PLANNED', access: 'READ' },
      { key: 'accounting_payment_read', label: 'Recorded payments', availability: 'PLANNED', access: 'READ' },
    ],
    productBoundary: "Hosted API access may depend on the operator’s Odoo plan. A recorded payment is not proof of settlement. No invoice or ledger changes.",
  },
  {
    providerKey: 'VICTRON_VRM',
    name: 'Victron',
    category: 'ASSET_MONITORING',
    workAreas: [workArea.monitoring, workArea.maintenance],
    connectionMethod: 'API_KEY',
    availability: 'AVAILABLE',
    description: "Faults and equipment from the operator’s own Victron VRM account.",
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'The operator signs in with its own account. Read-only: Enerlectra has no way to send a device command.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'device_alarm_read', label: 'Equipment faults', availability: 'AVAILABLE', access: 'READ' },
      { key: 'device_read', label: 'Equipment list', availability: 'AVAILABLE', access: 'READ' },
    ],
    productBoundary: "No device commands. A fault that stops in VRM is evidence, not proof of a repair.",
  },
  {
    providerKey: 'DEYE_CLOUD',
    name: 'Deye',
    category: 'ASSET_MONITORING',
    workAreas: [workArea.monitoring, workArea.maintenance],
    connectionMethod: 'API_KEY',
    availability: 'AVAILABLE',
    description: "Faults and equipment from the operator’s own DeyeCloud account.",
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'The operator signs in with its own account. Read-only: Enerlectra has no way to send a device command.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'device_alarm_read', label: 'Equipment faults', availability: 'AVAILABLE', access: 'READ' },
      { key: 'device_read', label: 'Equipment list', availability: 'AVAILABLE', access: 'READ' },
    ],
    productBoundary: "No device commands. A fault that stops in DeyeCloud is evidence, not proof of a repair.",
  },
  {
    providerKey: 'DIGITAX',
    name: 'DigiTax',
    category: 'ACCOUNTING_ERP',
    workAreas: [workArea.sales],
    connectionMethod: 'API_KEY',
    availability: 'AVAILABLE',
    description: "Send invoices to ZRA through the operator’s own DigiTax account.",
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'The operator enters its own key. Nothing is sent until someone with sales access presses send on an invoice.',
    regions: ['ZM'],
    capabilities: [{ key: 'tax_invoice', label: 'ZRA tax invoices', availability: 'AVAILABLE', access: 'WRITE' }],
    productBoundary: 'Enerlectra is not a certified invoicing system; DigiTax is. A tax invoice counts only once ZRA’s receipt has come back. Credit notes are not sent.',
  },
  {
    providerKey: 'SOLARMAN',
    name: 'SOLARMAN',
    category: 'ASSET_MONITORING',
    workAreas: [workArea.monitoring, workArea.maintenance],
    connectionMethod: 'API_KEY',
    availability: 'AVAILABLE',
    description: "Faults and equipment from the operator’s own SOLARMAN account, whichever maker the inverter is.",
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'The operator signs in with its own account. Read-only: Enerlectra has no way to send a device command.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'device_alarm_read', label: 'Equipment faults', availability: 'AVAILABLE', access: 'READ' },
      { key: 'device_read', label: 'Equipment list', availability: 'AVAILABLE', access: 'READ' },
    ],
    productBoundary: "No device commands. SOLARMAN does not say when a fault ended; Enerlectra records when it first saw the unit working again. That is evidence, not proof of a repair.",
  },
  {
    providerKey: 'OPENSOLAR',
    name: 'OpenSolar',
    category: 'SOLAR_DESIGN',
    workAreas: [workArea.installation, workArea.commissioning],
    connectionMethod: 'NOT_YET_AVAILABLE',
    availability: 'COMING_SOON',
    description: "Use the operator’s design handover as reference for installation and commissioning.",
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'Planned operator-authorized read-only access. A live connection has not been verified.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'design_handover_read', label: 'Design handover documents', availability: 'PLANNED', access: 'READ' },
    ],
    productBoundary: "An imported design is not proof of what was installed or commissioned. No design authoring or approvals.",
  },
  {
    providerKey: 'MCP_APP',
    name: 'Any app with an MCP address',
    category: 'OTHER_APPS',
    workAreas: [workArea.relationships, workArea.monitoring, workArea.maintenance, workArea.reconciliation],
    connectionMethod: 'MCP',
    availability: 'AVAILABLE',
    description: 'Many apps now publish an MCP address. Connect one with its key, choose which of its tools your team may use, and they appear on Home. Tools that only look things up can be used by Ellie too.',
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'The business enters the app’s address and its own key. Every tool starts switched off; an administrator chooses which to use. Tools that change data need an administrator who confirms each run.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'app_tools_read', label: 'Tools that look things up', availability: 'AVAILABLE', access: 'READ' },
      { key: 'app_tools_write', label: 'Tools that change data (administrator confirms)', availability: 'AVAILABLE', access: 'WRITE' },
    ],
    productBoundary: 'What another app returns is shown as that app’s answer, not as Enerlectra’s records. Ellie never runs tools that change data.',
  },
  {
    providerKey: 'CUSTOM_WEBHOOK',
    userFacing: false,
    name: 'Existing system via signed webhook',
    category: 'DEVELOPER_TOOLS',
    workAreas: [],
    connectionMethod: 'SIGNED_INBOUND_WEBHOOK',
    availability: 'AVAILABLE',
    description: 'Connect an existing business system that can send signed events to Enerlectra.',
    existingAccountRequired: true,
    accountCreationByEnerlectra: false,
    authorizationModel: 'High-entropy webhook credential, HMAC signature, timestamp validation and idempotency.',
    regions: ['GLOBAL'],
    capabilities: [
      { key: 'inbound_events', label: 'Signed inbound events', availability: 'AVAILABLE', access: 'INBOUND' },
    ],
    productBoundary: 'Inbound event transport only; it does not provide a user interface or create the external system account.',
  },
] as const;

function sheetsCapabilityAvailable(key:string,organizationId?:string) {
  return key==='sheets_read' ? googleSheetsEnabled(organizationId) :
    key==='sheets_picker' && Boolean(organizationId&&sheetsPickerEnabled(organizationId)&&getSheetsPickerPublicConfig());
}
export function listMarketplaceProviders(organizationId?: string): MarketplaceProvider[] {
  const pawapayListed = process.env.PAWAPAY_STOP !== 'true';
  return providerCatalog.filter(provider => provider.providerKey!==MS_PROVIDER || microsoft365Enabled(organizationId)).filter(provider => provider.providerKey !== TAX_PROVIDER || taxInvoicesEnabled(organizationId)).filter(provider => !Object.hasOwn(EQUIPMENT_ADAPTERS, provider.providerKey) || equipmentConnectionsEnabled(organizationId)).filter(provider => provider.userFacing !== false || (pawapayListed && provider.providerKey === 'PAWAPAY_MOBILE_MONEY')).map(provider => ({
    ...provider,
    regions: [...provider.regions],
    workAreas: provider.workAreas.map(area => ({ ...area })),
    capabilities: provider.capabilities.map(capability => ({ ...capability, ...((sheetsCapabilityAvailable(capability.key,organizationId)||(capability.key==='gmail_send' && gmailSendingEnabled(organizationId)) || (capability.key==='calendar' && googleCalendarEnabled(organizationId)))?{availability:'AVAILABLE' as const}:{}) })),
  }));
}

export function getMarketplaceProvider(providerKey: string, organizationId?: string): MarketplaceProvider | undefined {
  if(providerKey===MS_PROVIDER&&!microsoft365Enabled(organizationId))return undefined;
  const provider=providerCatalog.find(item => item.providerKey === providerKey);
  return provider ? {...provider,capabilities:provider.capabilities.map(capability=>(sheetsCapabilityAvailable(capability.key,organizationId)||(capability.key==='gmail_send' && gmailSendingEnabled(organizationId)) || (capability.key==='calendar' && googleCalendarEnabled(organizationId)))?{...capability,availability:'AVAILABLE'}:capability)} : undefined;
}

export function getMarketplaceCatalogue(organizationId?: string) {
  return { categories: MARKETPLACE_CATEGORIES.map(category => ({ ...category })), integrations: listMarketplaceProviders(organizationId) };
}
