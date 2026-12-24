export type CapabilityActivationState = 'AVAILABLE' | 'PARTIAL' | 'NOT_AVAILABLE';
export type OrganizationCapabilityActivation = {
  key: string;
  state: CapabilityActivationState;
  supportedWorkflows: string[];
  missingWorkflows: string[];
  explanation: string;
};

/**
 * Runtime-backed capability coverage, not a marketing feature list.
 * AVAILABLE means a tenant-scoped workflow exists; PARTIAL means only a
 * bounded subset exists; NOT_AVAILABLE means selection is context only.
 */
const DEFINITIONS: Record<string, Omit<OrganizationCapabilityActivation, 'key'>> = {
  CUSTOMER_MANAGEMENT: {
    state: 'AVAILABLE',
    supportedWorkflows: ['add, search, view and import customer records', 'update customer details and status', 'assign customer records to reusable groups', 'filter a customer list by group and create follow-up work', 'assign an owner and due date to relationship work', 'view related sites, equipment, work and notes', 'record customer communications'],
    missingWorkflows: [],
    explanation: 'You can manage customer records, group them for targeted work, assign relationship follow-ups and review customer activity.',
  },
  SITE_MANAGEMENT: {
    state: 'AVAILABLE',
    supportedWorkflows: ['register and update sites', 'register and update equipment details and status', 'record, review and close site inspections', 'view combined site service history across operations'],
    missingWorkflows: [],
    explanation: 'You can manage sites and equipment, complete evidence-backed inspections and review service history across operations.',
  },
  INSTALLATION: {
    state: 'AVAILABLE',
    supportedWorkflows: ['create, plan, schedule and track installation orders with an owner, target date and evidence', 'assign an active team with its current members and an assignment reason', 'add checklist steps and record evidence backed outcomes', 'record the named customer handover after all steps are complete'],
    missingWorkflows: [],
    explanation: 'You can create and schedule installation orders, assign an active team, complete an evidence backed checklist and record customer handover.',
  },
  COMMISSIONING: {
    state: 'AVAILABLE',
    supportedWorkflows: ['create commissioning runs', 'record evidence backed tests', 'finalise test results', 'independently approve a passed handover'],
    missingWorkflows: [],
    explanation: 'Commissioning runs support evidence backed checks and independent approval of a passed handover.',
  },
  WARRANTY: {
    state: 'PARTIAL',
    supportedWorkflows: ['create and track warranty investigations', 'save reusable policy coverage against registered equipment', 'see current, upcoming and expired coverage dates', 'create linked review work for coverage expiring within 30 days or already expired', 'review claims against saved coverage and record evidence backed decisions', 'move approved claims into repair or resolution'],
    missingWorkflows: ['send proactive notifications before coverage expires'],
    explanation: 'You can register equipment coverage, create review work as expiry approaches, and decide claims against the saved policy with an evidence backed outcome. Automatic expiry notifications are not available yet.',
  },
  MAINTENANCE: {
    state: 'AVAILABLE',
    supportedWorkflows: ['create and update one-time or recurring maintenance plans', 'schedule one attributable Work item for each planned date with safe retry', 'retain overdue deadlines, configured owners and one-time or recurring history', 'reopen current maintenance work from its plan'],
    missingWorkflows: [],
    explanation: 'You can schedule one-time or recurring maintenance, keep each planned date and owner, and reopen the related work from the plan.',
  },
  FIELD_SERVICE: {
    state: 'PARTIAL',
    supportedWorkflows: ['create and schedule site visits', 'assign an active technician', 'dispatch visits and require the assigned technician to accept', 'record visit outcomes and evidence', 'plan the day’s route by appointment time or shortest drive and open it in Google Maps', 'keep a visit report on the phone when there is no signal and send it automatically later'],
    missingWorkflows: ['use the whole app without an internet connection'],
    explanation: 'You can schedule visits, assign a technician, dispatch the work, plan the day’s route and record the outcome. A report written without signal is kept on the phone and sent when it reconnects. Using the rest of the app offline is not available yet.',
  },
  PAYMENT_RECONCILIATION: {
    state: 'PARTIAL',
    supportedWorkflows: ['create and track payment checks', 'compare a recorded transaction with settlement details', 'save full, partial, unmatched or disputed review outcomes with evidence'],
    missingWorkflows: ['import settlements automatically from bank or payment provider accounts', 'exchange resolution updates with connected providers'],
    explanation: 'You can compare settlement details entered by your team and record the result with evidence. Automatic bank or provider imports and updates are not available until those accounts are connected.',
  },
  COLLECTIONS: {
    state: 'PARTIAL',
    supportedWorkflows: ['create payment obligations with a due date', 'see how long unpaid obligations have been overdue', 'record payment attempts and confirmed receipts', 'review a payment case history', 'schedule, complete or cancel in workspace follow-up reminders with evidence'],
    missingWorkflows: ['send automatic payment reminders to customers'],
    explanation: 'You can schedule and manage reminders for your team inside Collections. Enerlectra does not send reminder messages to customers.',
  },
  CUSTOMER_SUPPORT: {
    state: 'PARTIAL',
    supportedWorkflows: ['create, assign, update and close customer cases', 'log replies sent through different channels on the case', 'track the time from case opening to the first recorded reply'],
    missingWorkflows: ['send and sync messages automatically across connected channels'],
    explanation: 'You can manage a case and log replies sent through other channels, with the time to first recorded reply. Automatic message sending and sync need connected providers.',
  },
  REMOTE_SERVICE: {
    state: 'PARTIAL',
    supportedWorkflows: ['create and track a remote service request', 'record a named team member’s result for each required safety check', 'start a session only after every required check passes with evidence'],
    missingWorkflows: ['connect to a customer’s equipment or software for live diagnosis', 'control a connected system remotely'],
    explanation: 'You can prepare a request and complete an attributed safety checklist. Live remote access and control require a connected service provider and are not available here.',
  },
  MONITORING: {
    state: 'PARTIAL',
    supportedWorkflows: ['record and review equipment alerts', 'update alert status with an outcome and evidence', 'create and reopen one linked follow-up work item per alert', 'review operational situations'],
    missingWorkflows: ['receive live equipment readings', 'choose which alerts to receive'],
    explanation: 'You can record alerts, document outcomes and create or reopen linked follow-up work. Live device feeds and alert preferences need connected equipment providers.',
  },
  CONTRACT_MANAGEMENT: {
    state: 'PARTIAL',
    supportedWorkflows: ['create and search contract records by title', 'track agreed actions with an owner, due date, status and completion evidence', 'see overdue and upcoming action dates in the contract register', 'send an open contract action into Work with its owner and deadline', 'reopen linked work from an agreement and review its current progress', 'record agreement amendments with a change note', 'renew active agreements and keep a renewal history', 'record agreed payment schedules and issue linked collection obligations', 'review payment receipts and outstanding balances from the contract'],
    missingWorkflows: ['send automatic deadline notifications to action owners', 'link agreement deliverables to project and service plans'],
    explanation: 'You can manage agreements, track assigned actions and see upcoming or overdue deadlines. Linking agreement deliverables to project and service plans is not available yet.',
  },
  PORTFOLIO_REPORTING: {
    state: 'PARTIAL',
    supportedWorkflows: ['run saved reports over exact, permission checked live record counts', 'break figures down by record status', 'compare each run with the previous saved result', 'download current and previous report results as CSV'],
    missingWorkflows: ['schedule reports to be sent'],
    explanation: 'You can save report layouts, compare each run with the previous result and download both. Scheduled delivery is not available yet.',
  },
  STOCK: {
    state: 'AVAILABLE',
    supportedWorkflows: ['keep a product list with SKUs, reorder levels, cost and sale prices', 'hold stock in warehouses, shops, vehicles and site stores', 'receive, transfer, issue, return, correct and write off stock with a reason and reference', 'track serial-numbered units from delivery to the customer site, where they become installed equipment', 'see what is running low and look up any serial number'],
    missingWorkflows: [],
    explanation: 'You can see what you hold and where, record every movement, and trace serial-numbered units to the site where they were installed. Stock never goes below zero.',
  },
  PAYGO: {
    state: 'PARTIAL',
    supportedWorkflows: ['set up plans with a deposit, days included, a daily price and a full price', 'open an account for a customer and device; plan prices are fixed when it opens', 'record payments, see the days each bought and the new paid-up date', 'apply a payment check to an account once', 'record the token issued and how it was delivered', 'see accounts that are out of credit, paid off, repossessed or cancelled'],
    missingWorkflows: ['generate unlock tokens (use your PAYGo provider)', 'switch devices on or off remotely'],
    explanation: 'You can run pay-as-you-go accounts: plans, payments, paid-up dates and tokens issued. Tokens come from your PAYGo provider; Enerlectra records them but does not generate them or switch devices.',
  },
  SALES: {
    state: 'AVAILABLE',
    supportedWorkflows: ['write quotes with products or free-text lines, quantities, prices and VAT', 'send, decline, expire or cancel a quote', 'record who accepted a quote and raise its invoice', 'raise an invoice directly for a counter sale', 'collect every invoice through Collections and see what is paid, part paid or overdue', 'print or save a quote or invoice as PDF', 'void an unpaid invoice with a reason'],
    missingWorkflows: [],
    explanation: 'You can quote, record acceptance and invoice, and each invoice is collected through Collections. Totals are worked out from the lines.',
  },
};

export const ORGANIZATION_CAPABILITY_KEYS = Object.freeze(Object.keys(DEFINITIONS));

function contractManagementExplanation(): string {
  const deadline = process.env.CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED==='true';
  const links = process.env.CONTRACT_DELIVERABLE_LINKS_ENABLED==='true';
  if (deadline && links) return 'You can manage agreements and assigned actions, receive deadline reminders in Enerlectra, record completion evidence, and link agreement actions to Work and service plans as tracked deliverables. Agreed payment terms can be added to Collections once the contract is active and Collections is enabled.';
  if (deadline) return 'You can manage agreements and assigned actions, receive deadline reminders in Enerlectra, and record completion evidence. Agreed payment terms can be added to Collections once the contract is active and Collections is enabled.';
  if (links) return 'You can manage agreements, track assigned actions, link agreement actions to Work and service plans as tracked deliverables, and see upcoming or overdue deadlines. Automatic deadline reminders are not enabled yet.';
  return DEFINITIONS.CONTRACT_MANAGEMENT.explanation;
}

export function getOrganizationCapabilityActivation(
  enabledCapabilities: readonly string[],
): OrganizationCapabilityActivation[] {
  const enabled = new Set(enabledCapabilities);
  return ORGANIZATION_CAPABILITY_KEYS.map(key => ({
    key,
    ...DEFINITIONS[key],
    ...(key==='CONTRACT_MANAGEMENT'?{
      supportedWorkflows:[
        ...DEFINITIONS[key].supportedWorkflows,
        ...(process.env.CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED==='true'?['receive in-app deadline reminders for assigned contract actions']:[]),
        ...(process.env.CONTRACT_DELIVERABLE_LINKS_ENABLED==='true'?['link agreement actions to service plans as tracked deliverables']:[]),
      ],
      missingWorkflows:DEFINITIONS[key].missingWorkflows.filter(item=>
        !(process.env.CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED==='true' && item==='send automatic deadline notifications to action owners') &&
        !(process.env.CONTRACT_DELIVERABLE_LINKS_ENABLED==='true' && item==='link agreement deliverables to project and service plans')),
    }:{}),
    ...(key==='WARRANTY'&&process.env.WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED==='true'?{
      supportedWorkflows:[...DEFINITIONS[key].supportedWorkflows,'receive in-app reminders before equipment coverage expires'],
      missingWorkflows:DEFINITIONS[key].missingWorkflows.filter(item=>item!=='send proactive notifications before coverage expires'),
    }:{}),
    ...(key==='MONITORING'&&process.env.MONITORING_ALERT_NOTIFICATIONS_ENABLED==='true'?{
      supportedWorkflows:[...DEFINITIONS[key].supportedWorkflows,'receive in-app notifications for new alerts and choose this category per account'],
      missingWorkflows:DEFINITIONS[key].missingWorkflows.filter(item=>item!=='choose which alerts to receive'),
    }:{}),
    ...(key==='PORTFOLIO_REPORTING'&&process.env.PORTFOLIO_SCHEDULED_DELIVERY_ENABLED==='true'?{
      supportedWorkflows:[...DEFINITIONS[key].supportedWorkflows,'receive in-app reminders to run saved reports'],
    }:{}),
    ...(key==='COLLECTIONS'&&process.env.COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED==='true'?{
      supportedWorkflows:[...DEFINITIONS[key].supportedWorkflows,'receive in-app overdue reminders for unpaid obligations'],
    }:{}),
    explanation: enabled.has(key)
      ? (key==='CONTRACT_MANAGEMENT'&&(process.env.CONTRACT_DEADLINE_NOTIFICATIONS_ENABLED==='true'||process.env.CONTRACT_DELIVERABLE_LINKS_ENABLED==='true')
          ?contractManagementExplanation()
          :key==='WARRANTY'&&process.env.WARRANTY_EXPIRY_NOTIFICATIONS_ENABLED==='true'
            ?'You can record and review equipment coverage, receive in-app reminders before coverage expires, and upload evidence. External provider reporting remains manual.'
            :key==='MONITORING'&&process.env.MONITORING_ALERT_NOTIFICATIONS_ENABLED==='true'
              ?'You can record alerts, get an in-app notification for each new alert, choose that notification category per account, and document outcomes. Live device feeds still need connected equipment providers.'
              :key==='PORTFOLIO_REPORTING'&&process.env.PORTFOLIO_SCHEDULED_DELIVERY_ENABLED==='true'
                ?'You can save reports and schedule reminders to run them. Automatic report generation and delivery are not available yet.'
                :key==='COLLECTIONS'&&process.env.COLLECTIONS_OVERDUE_NOTIFICATIONS_ENABLED==='true'
                  ?'You can schedule and manage reminders for your team inside Collections and receive in-app overdue reminders for unpaid obligations. Enerlectra still does not send reminder messages to customers.'
                  :DEFINITIONS[key].explanation)
      : 'Not set up for your business yet. ' + DEFINITIONS[key].explanation,
  }));
}

export function getCapabilityActivationDefinition(key: string) {
  return DEFINITIONS[key] ?? null;
}
