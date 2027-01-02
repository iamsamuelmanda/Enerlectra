import type {ApiWriteScope} from './api';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './api';

export type CapabilityActivation = { key: string; state: 'AVAILABLE' | 'PARTIAL' | 'NOT_AVAILABLE'; supportedWorkflows: string[]; missingWorkflows: string[]; explanation: string };

export type OrganizationOperatingContext = {
  profileId: string;
  profileName: string;
  profileConfiguration: Record<string, unknown>;
  capabilities: string[];
  capabilityConfiguration: Record<string, Record<string, unknown>>;
  capabilityStatuses?: Record<string, 'ENABLED' | 'DISABLED' | 'CONFIGURED'>;
  policies: Record<string, unknown>;
};

export type Customer = {
  id: string;
  organization_id: string;
  external_ref: string | null;
  party_id?: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  status: string;
  metadata?: Record<string, unknown>;
};

export type Site = {
  id: string;
  organization_id: string;
  customer_id: string | null;
  name: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  status: string;
  metadata?: Record<string, unknown>;
};

export type Asset = {
  id: string;
  organization_id: string;
  site_id: string | null;
  customer_id: string | null;
  asset_type: string;
  manufacturer?: string | null;
  model?: string | null;
  serial_number?: string | null;
  status: string;
  installed_at?: string | null;
  metadata?: Record<string, unknown>;
};

export type OperationalAction = {
  id: string;
  work_item_id: string;
  action_type: string;
  consequence_class: string;
  status: string;
  attempts: Array<{
    id: string;
    attempt_number: number;
    status: string;
    result_code?: string | null;
    result_summary?: string | null;
  }>;
};

export type OperationalQueueItem = {
  id: string;
  situation_type: string;
  status: string;
  severity: string;
  title: string;
  summary?: string | null;
  customer_id?: string | null;
  site_id?: string | null;
  asset_id?: string | null;
  opened_at?: string | null;
  workItems: Array<{
    id: string;
    situation_id?: string | null;
    work_type: string;
    status: string;
    priority: string;
    title?: string | null;
    assigned_actor_id?: string | null;
    due_at?: string | null;
    actions: OperationalAction[];
  }>;
  recommendations: Array<{
    id: string;
    status: string;
    recommendation_type: string;
    summary: string;
    rationale?: string | null;
    confidence?: number | null;
  }>;
};

export async function getOrganizationContext(scope?: ApiWriteScope, signal?: AbortSignal) {
  return apiGet<{
    organizationId: string;
    canManage: boolean;
    permissions: string[];
    operatingContext: OrganizationOperatingContext;
    capabilityActivation: CapabilityActivation[];
    canReadNotifications?: boolean;
  }>('/organization/context', scope, signal);
}

export async function updateOrganizationContext(body: {
  profileName: string;
  profileConfiguration: Record<string, unknown>;
  capabilities: Array<{ key: string; status: string; configuration: Record<string, unknown> }>;
  policies?: Array<{ key: string; value: Record<string, unknown> }>;
}, scope?: ApiWriteScope) {
  return apiPut<{
    success: boolean;
    organizationId: string;
    capabilityActivation: CapabilityActivation[];
    canReadNotifications?: boolean;
    operatingContext: OrganizationOperatingContext;
    permissions: string[];
  }>('/organization/context', body, scope);
}

export async function listCustomers(options: { search?: string; group?: string; page?: number; pageSize?: number;recordId?:string } = {}) {
  const params = new URLSearchParams();
  if (options.recordId) params.set('recordId',options.recordId);
  if (options.search?.trim()) params.set('search', options.search.trim());
  if (options.group?.trim()) params.set('group', options.group.trim());
  if (options.page) params.set('page', String(options.page));
  if (options.pageSize) params.set('pageSize', String(options.pageSize));
  const query = params.toString();
  return apiGet<{
    customers: Customer[];
    organizationId: string;
    canWrite: boolean;
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  }>(`/resources/customers${query ? `?${query}` : ''}`);
}

export async function recordManualWhatsAppInteraction(customerId: string, body: { channel: 'WHATSAPP_MESSENGER'; outcome: 'CONTACTED'|'NO_ANSWER'|'FOLLOW_UP_REQUIRED'|'CUSTOMER_REPLIED'; note: string; observedAt?: string }) {
  return apiPost<{ success: boolean; observation: { id: string; actor_id: string; customer_id: string; source: string; observation_type: string; observed_at: string; received_at: string; value: Record<string, unknown>; provenance: Record<string, unknown> }; organizationId: string }>(
    '/resources/customers/' + encodeURIComponent(customerId) + '/observations/manual-communication', body,
  );
}
export async function createCustomer(body: { name: string; externalRef?: string; phone?: string; email?: string; customerGroups?: string[] }) {
  return apiPost<{ success: boolean; customer: Customer; organizationId: string }>('/resources/customers', body);
}
export async function updateCustomerGroups(customerId:string,groups:string[]){return apiPatch<{success:boolean;customer:Customer;organizationId:string}>('/resources/customers/'+encodeURIComponent(customerId)+'/groups',{groups});}

export type PartyEngagement = {
  id: string;
  primary_party_id: string;
  engagement_type: string;
  status: string;
  subject: string;
  started_at: string;
  ended_at: string | null;
  metadata: Record<string, unknown>;
  party?: { id: string; display_name: string; party_kind: string } | null;
};
export type PartyRelationshipType = { id: string; key: string; label: string; description?: string | null; is_active: boolean; is_system_default: boolean };
export type PartyRelationship = { id: string; relationship_type_id: string; status: string; valid_from: string; valid_to: string | null; notes: string | null; type?: PartyRelationshipType | null };
export type Party = { id: string; party_kind: 'PERSON'|'ORGANIZATION'|'UNCLASSIFIED'; display_name: string; email: string | null; phone: string | null; external_ref: string | null; customerId?: string | null; relationships?: PartyRelationship[] };
export async function listPartyEngagements(limit=50): Promise<{engagements:PartyEngagement[]}> {
  return apiGet('/resources/engagements?limit='+encodeURIComponent(String(limit)));
}

export async function createPartyEngagement(partyId:string,input:{engagementType:string;subject:string;startedAt?:string;status?:'OPEN'|'COMPLETED';metadata?:Record<string,unknown>}): Promise<{engagement:PartyEngagement}> {
  return apiPost('/resources/parties/'+encodeURIComponent(partyId)+'/engagements',input);
}

export async function getParty(partyId:string) { return apiGet<{party:Party;organizationId:string}>('/resources/parties/'+encodeURIComponent(partyId)); }
export async function listParties(search = '', group = '', role = '') {
  const params = new URLSearchParams();
  if (search.trim()) params.set('search', search.trim());
  if (group) params.set('group', group);
  if (role) params.set('role', role);
  const query = params.size ? '?' + params : '';
  return apiGet<{ parties: Party[]; groups?: string[]; truncated?: boolean; organizationId: string }>('/resources/parties' + query);
}
export async function listPartyRelationshipTypes() {
  return apiGet<{ relationshipTypes: PartyRelationshipType[]; organizationId: string }>('/resources/relationship-types');
}
export async function createParty(body: { partyKind: 'PERSON'|'ORGANIZATION'|'UNCLASSIFIED'; displayName: string; email?: string; phone?: string; externalRef?: string }) {
  return apiPost<{ party: Party; organizationId: string }>('/resources/parties', body);
}
export async function makePartyCustomer(partyId: string) {
  return apiPost<{ customer: Customer; organizationId: string }>('/resources/parties/' + encodeURIComponent(partyId) + '/make-customer', {});
}
export async function createPartyRelationship(partyId: string, body: { relationshipType: string; notes?: string }) {
  return apiPost<{ relationship: PartyRelationship; organizationId: string }>('/resources/parties/' + encodeURIComponent(partyId) + '/relationships', body);
}

export type ResourceLookupOptions={search?:string;page?:number;pageSize?:number;siteId?:string;recordId?:string};
function resourceLookupQuery(options:ResourceLookupOptions){const query=new URLSearchParams();for(const [key,value] of Object.entries(options))if(value!==undefined)query.set(key,String(value));return query.size?'?'+query.toString():'';}
export async function listSites(options:Omit<ResourceLookupOptions,'siteId'>={}) {
  return apiGet<{ sites: Site[]; organizationId: string; canWrite: boolean;page?:number;pageSize?:number;total?:number;totalPages?:number }>('/resources/sites'+resourceLookupQuery(options));
}

export async function createSite(body: { name: string; customerId?: string; address?: string; latitude?: number; longitude?: number }) {
  return apiPost<{ success: boolean; site: Site; organizationId: string }>('/resources/sites', body);
}
export async function updateSite(id:string,body:{name?:string;address?:string|null;status?:'ACTIVE'|'INACTIVE'|'ARCHIVED'}) {
  return apiPatch<{success:boolean;site:Site;organizationId:string}>('/resources/sites/'+encodeURIComponent(id),body);
}
export type EquipmentReport={id:string;source:'MONITORING'|'CUSTOMER_SUPPORT';evidence:'VERIFIED_TELEMETRY'|'STAFF_OBSERVATION'|'CUSTOMER_REPORT';channel:'MANUAL'|'WHATSAPP'|'WEBHOOK'|'ADAPTER';title:string;severity:string|null;alertCode:string|null;observedAt:string;receivedAt:string;status:string;stale:'DELAYED'|'OLDER_THAN_LATEST'|null;open:boolean;lastSeenAt?:string|null;stoppedAt?:string|null;occurrences?:number};
export type EquipmentLifecycle={
  organizationId:string;
  asset:{id:string;manufacturer:string|null;model:string|null;serialNumber:string|null;assetType:string;status:string;installedAt:string|null;siteId:string|null;customerId:string|null};
  stages:Array<{key:string;done:boolean;detail:string}>;
  readings:{state:'LIVE'|'STALE'|'NO_READINGS_YET'|'NOT_CONNECTED';lastVerifiedAt:string|null};
  reports:EquipmentReport[];openFault:EquipmentReport|null;
  warranty:{state:'COVERED'|'EXPIRED'|'NONE';policyReference:string|null;endsOn:string|null}|null;
  openCaseId:string|null;openVisit:{id:string;status:string;dueAt:string|null}|null;
  resolved:Array<{id:string;title:string;cost:number;currency:string;borneBy:string}>;
  nextAction:{kind:string;text:string;reason:string;recordId?:string;recordSource?:'MONITORING'|'CUSTOMER_SUPPORT'|'FIELD_SERVICE'}|null;
  suggestedTechnician:{actorId:string;name:string;reason:string}|null;
  possibleParts?:Array<{name:string;reason:string;inStock:number|null;unit:string|null}>;
};
export async function openFaultCase(alertId:string){
  return apiPost<{duplicate:boolean;case:{id:string;title:string;status:string}}>(`/capability-operations/monitoring/records/${encodeURIComponent(alertId)}/case`,{});
}
export async function raiseFaultWarrantyClaim(alertId:string){
  return apiPost<{duplicate:boolean;claim:{id:string;title:string;status:string}}>(`/capability-operations/monitoring/records/${encodeURIComponent(alertId)}/warranty-claim`,{});
}
export async function recordFaultResolution(alertId:string,body:{outcome:string;evidence:Array<{type:string;reference:string}>;cost:{amount:number;currency:string;borneBy:'WARRANTY'|'CUSTOMER'|'COMPANY'}|null}){
  return apiPost<{record:{id:string;status:string}}>(`/capability-operations/monitoring/records/${encodeURIComponent(alertId)}/resolution`,body);
}
export async function getEquipmentLifecycle(assetId:string){
  return apiGet<EquipmentLifecycle>('/resources/assets/'+encodeURIComponent(assetId)+'/lifecycle');
}
export type OperationHistoryRecord={id:string;source:string;title:string;status:string;occurredAt:string;dueAt:string|null};
export async function getOperationHistory(target:{siteId:string;assetId?:never}|{assetId:string;siteId?:never}){
  const query=new URLSearchParams();
  if('siteId' in target&&typeof target.siteId==='string')query.set('siteId',target.siteId);
  else query.set('assetId',target.assetId);
  return apiGet<{history:OperationHistoryRecord[];organizationId:string;targetId:string}>('/resources/operations-history?'+query.toString());
}

export async function updateSiteLocation(siteId: string, latitude: number, longitude: number) {
  return apiPut<{ site: Site; organizationId: string }>(
    '/resources/sites/' + encodeURIComponent(siteId) + '/location', { latitude, longitude },
  );
}

export async function getSiteRoute(originSiteId: string, destinationSiteId: string) {
  return apiPost<{ route: { distanceMeters: number; durationSeconds: number }; organizationId: string }>(
    '/resources/sites/route', { originSiteId, destinationSiteId },
  );
}

export async function listAssets(options:ResourceLookupOptions={}) {
  return apiGet<{ assets: Asset[]; organizationId: string; canWrite: boolean;page?:number;pageSize?:number;total?:number;totalPages?:number }>('/resources/assets'+resourceLookupQuery(options));
}

export async function createAsset(body: {
  assetType: string;
  manufacturer?: string;
  model?: string;
  serialNumber?: string;
  installedAt?: string;
  customerId?: string;
  siteId?: string;
}) {
  return apiPost<{ success: boolean; asset: Asset; organizationId: string }>('/resources/assets', body);
}
export async function updateAsset(id:string,body:{assetType?:string;manufacturer?:string|null;model?:string|null;serialNumber?:string|null;status?:'ACTIVE'|'INACTIVE'|'FAULTED'|'RETIRED';customerId?:string|null;siteId?:string|null;installedAt?:string|null}) {
  return apiPatch<{success:boolean;asset:Asset;organizationId:string}>('/resources/assets/'+encodeURIComponent(id),body);
}

export async function createOperationalIssue(body: {
  title: string;
  summary?: string;
  severity: string;
  priority: string;
  workType: string;
  observationType: string;
  observationValue: Record<string, unknown>;
  source: string;
  customerId?: string;
  siteId?: string;
  assetId?: string;
  assignedActorId?: string;
  idempotencyKey?: string;
}) {
  return apiPost<{ success: boolean; situationId: string; workItemId: string; organizationId: string }>(
    '/operational-issues',
    body,
  );
}

export async function getOperationalQueue(recordId?: string) {
  return apiGet<{
    situations: OperationalQueueItem[];
    metrics: {
      openSituations: number;
      criticalSituations: number;
      highPriorityWork: number;
      unassignedWork: number;
      overdueWork: number;
      oldestOpenAt: string | null;
    };
    organizationId: string;
    permissions: string[];
  }>('/operations/queue' + (recordId ? '?recordId=' + encodeURIComponent(recordId) : ''));
}

export async function createAction(body: {
  workItemId: string;
  actionType: string;
  consequenceClass: string;
  target?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
}) {
  return apiPost<{ success: boolean; action: OperationalAction; actorId: string; organizationId: string }>(
    '/actions',
    body,
  );
}

export async function authorizeAction(id: string) {
  return apiPost<{ success: boolean; action: OperationalAction }>(`/actions/${id}/authorize`, {});
}

export async function transitionAction(id: string, status: string) {
  return apiPost<{ success: boolean; action: OperationalAction }>(`/actions/${id}/transition`, { status });
}

export async function createActionAttempt(id: string, attemptNumber: number, executionIdempotencyKey = crypto.randomUUID()) {
  return apiPost<{ success: boolean; attempt: OperationalAction['attempts'][number] }>(
    `/actions/${id}/attempts`,
    { attemptNumber, executionIdempotencyKey },
  );
}

export async function transitionActionAttempt(id: string, attemptId: string, status: string, result?: Record<string, unknown>) {
  return apiPost<{ success: boolean; attempt: OperationalAction['attempts'][number] }>(
    `/actions/${id}/attempts/${attemptId}/transition`,
    { status, result },
  );
}

export async function createVerification(body: {
  situationId?: string;
  workItemId?: string;
  actionId?: string;
  verificationType: string;
  status: string;
  result: Record<string, unknown>;
  observationId?: string;
  eventId?: string;
}) {
  return apiPost<{
    success: boolean;
    verification: {
      verification_id: string;
      situation_id?: string | null;
      verification_status: string;
      verification_type: string;
    };
  }>('/verifications', body);
}

export type WorkCentreItem = {
  id: string; situation_id: string | null; work_type: string; status: string; priority: string;
  title: string; description?: string | null; customer_id?: string | null; assigned_actor_id?: string | null;
  due_at?: string | null; completed_at?: string | null; created_at: string; updated_at: string;
  situation?: { id: string; title: string; status: string } | null;
  customer?: { id: string; name: string } | null;
  contractSource?: {contractId:string;actionId:string} | null;
  maintenanceSource?: {planId:string;scheduledFor:string} | null;
  fieldVisit?: {id:string;status:string;assigned_to:string|null;scheduled_start:string|null;scheduled_end:string|null} | null;
  site?: Pick<Site,'id'|'name'|'address'|'status'> | null;
  asset?: Pick<Asset,'id'|'asset_type'|'manufacturer'|'model'|'serial_number'|'status'> | null;
  evidence?: Array<{ id: string; evidence_type: string; statement: string; source: string; recorded_by_actor_id: string; recorded_at: string }>;
  history?: Array<{ id: string; event_type: string; previous_status: string | null; new_status: string | null; reason: string | null; actor_id: string | null; occurred_at: string; metadata: Record<string, unknown> }>;
};
export async function createWorkItem(body: { title: string; workType: string; priority?: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'; description?: string; customerId?: string; siteId?: string; assetId?: string; assignedActorId?: string; dueAt?: string; idempotencyKey?: string }) {
  return apiPost<{ success: boolean; work: WorkCentreItem; organizationId: string }>('/operations/work', body);
}

export async function createMonitoringAlertFollowUp(alertId:string) {
  return apiPost<{success:boolean;work:WorkCentreItem;monitoringAlertId:string;organizationId:string}>(`/capability-operations/monitoring/records/${encodeURIComponent(alertId)}/work`,{});
}

export async function transitionWorkItem(id: string, status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED', reason?: string) {
  return apiPost<{ success: boolean; work: WorkCentreItem; organizationId: string }>(`/operations/work/${id}/transition`, { status, reason });
}

export async function listWorkCentreItems(recordId?:string) {
  return apiGet<{ work: WorkCentreItem[]; organizationId: string; permissions: string[]; total: number; summary: { open: number; unassigned: number; overdue: number } }>('/operations/work'+(recordId?'?recordId='+encodeURIComponent(recordId):''));
}

export type ContractActionWorkLink={action_id:string;work:WorkCentreItem};
export async function listContractActionWork(contractId:string){return apiGet<{links:ContractActionWorkLink[];organizationId:string}>('/capability-operations/contracts/'+encodeURIComponent(contractId)+'/action-work');}
export async function createContractActionWork(contractId:string,actionId:string){return apiPost<{work:WorkCentreItem;organizationId:string}>('/capability-operations/contracts/'+encodeURIComponent(contractId)+'/action-work/'+encodeURIComponent(actionId),{});}

export type ContractActionPlanLink={id:string;action_id:string;plan_id:string;created_at:string;plan:{id:string;title:string;status:string;maintenance_type:string;site_id:string;asset_id:string|null;due_at:string|null}};
export async function listContractActionPlans(contractId:string){return apiGet<{links:ContractActionPlanLink[];organizationId:string}>('/capability-operations/contracts/'+encodeURIComponent(contractId)+'/action-plans');}
export async function createContractActionPlan(contractId:string,actionId:string,planId:string){return apiPost<{link:{id:string;action_id:string;plan_id:string;created_at:string};organizationId:string}>('/capability-operations/contracts/'+encodeURIComponent(contractId)+'/action-plans/'+encodeURIComponent(actionId),{planId});}
export async function deleteContractActionPlan(contractId:string,linkId:string){return apiDelete<{success:boolean;linkId:string;organizationId:string}>('/capability-operations/contracts/'+encodeURIComponent(contractId)+'/action-plans/'+encodeURIComponent(linkId));}

export type IntegrationConnection = {
  id: string; connector_key: string; provider_key: string; status: 'ACTIVE'|'SUSPENDED'|'REVOKED';
  display_name: string; data_categories: string[]; field_mappings: Record<string, string>; access_scopes: { read: boolean; proposed_write: boolean; execute: boolean };
  configuration?: Record<string, unknown>; authorization_required?: boolean; sync_status: string; last_sync_at: string|null; last_event_at: string|null; last_error_code: string|null; created_at: string;
};
export async function listIntegrationConnections() {
  return apiGet<{ connections: IntegrationConnection[]; organizationId: string }>('/integrations/connections');
}
export async function createIntegrationConnection(body: { connectorKey: string; displayName: string; dataCategories: string[]; accessScopes: { read: boolean; proposed_write: boolean } }) {
  return apiPost<{ connection: IntegrationConnection; credential: string; webhookUrl: string; signatureInstructions: string }>('/integrations/connections', body);
}
export async function setIntegrationConnectionStatus(id: string, status: 'ACTIVE'|'SUSPENDED'|'REVOKED', scope: ApiWriteScope) {
  return apiPut<{ connection: IntegrationConnection; organizationId: string; providerAuthorizationRevoked?: boolean | null }>(`/integrations/connections/${encodeURIComponent(id)}/status`, { status }, scope);
}
export type TaxConnection = { id: string; taxPin: string | null; test: boolean; needsKey: boolean; problem: string | null };
export type TaxLine = { lineNumber: number; description: string; goods: boolean; ready: boolean; problem: string | null; fixable: boolean;
  classCode: string | null; className: string | null; vat: string | null; vatKnown?: boolean; unit: string | null; origin: string | null };
export type TaxReceipt = { receiptNumber: string; signature: string | null; internalData: string | null; receiptUrl: string | null; reference: string; registeredAt: string;
  taxable: number; tax: number; test: boolean; customerTpin: string | null; taxDiffers: boolean };
export type TaxInvoiceView = { organizationId: string; available: true; locked: boolean; connection: TaxConnection | null; canConnect: boolean; canSend: boolean;
  status: 'NOT_SENT' | 'WAITING' | 'SENDING' | 'REGISTERED' | 'NEEDS_ATTENTION'; problem: string | null; registered: TaxReceipt | null; blocked: string | null;
  needsExchangeRate: string | null; exchangeRate: number | null; customer: { name: string; tpin: string | null; canEdit: boolean };
  vatChoices: Array<{ code: string; label: string; rate: number }>; unitChoices: Array<{ code: string; label: string }>; lines: TaxLine[] };
export async function getTaxConnection() { return apiGet<{ organizationId: string; connection: TaxConnection | null }>('/tax-invoices/connection'); }
export async function connectTaxAccount(apiKey: string, scope: ApiWriteScope) { return apiPost<{ connected: true; test: boolean }>('/tax-invoices/connection', { apiKey }, scope); }
export async function getTaxInvoice(invoiceId: string) { return apiGet<TaxInvoiceView | { organizationId: string; available: false }>('/tax-invoices/invoices/' + encodeURIComponent(invoiceId)); }
export async function searchProductTypes(query: string) { return apiGet<{ types: Array<{ code: string; name: string }> }>('/tax-invoices/product-types?q=' + encodeURIComponent(query)); }
export async function saveTaxLine(invoiceId: string, lineNumber: number, details: { classCode: string; vat: string; unit?: string; origin?: string }) {
  return apiPut<TaxInvoiceView>('/tax-invoices/invoices/' + encodeURIComponent(invoiceId) + '/lines/' + lineNumber, details);
}
export type SupplierBillMatch = { lineId: string; productId: string; quantity: number };
export type SupplierBill = { id: string; kind: 'PURCHASE' | 'IMPORT'; goods: boolean; note: 'CREDIT' | 'DEBIT' | null; supplier: string | null; supplierTpin: string | null; number: string | null; date: string | null; currency: string; total: number; tax: number | null;
  status: 'NEW' | 'NEEDS_ATTENTION' | 'ACCEPTING' | 'REJECTING' | 'ACCEPTED' | 'REJECTED'; problem: string | null; canRefuse: boolean; orderId: string | null; matches: SupplierBillMatch[]; reason: string | null; likelyOrders: string[];
  lines: Array<{ id: string; name: string; quantity: number; unit: string | null; total: number | null; tax: number | null; classCode: string | null; origin: string | null; before: string | null }> };
export type SupplierBillsView = { organizationId: string; available: false } | { organizationId: string; available: true; canDecide: boolean; test: boolean; readyProducts: string[]; vatChoices: Array<{ code: string; label: string; rate: number }>; unitChoices: Array<{ code: string; label: string }>;
  covered: Array<{ billId: string; orderId: string; productId: string; quantity: number }>; bills: SupplierBill[] };
export async function listSupplierBills() { return apiGet<SupplierBillsView>('/tax-invoices/bills'); }
export async function acceptSupplierBill(id: string, answer: { orderId?: string; matches: SupplierBillMatch[] }) { return apiPost<SupplierBillsView>('/tax-invoices/bills/' + encodeURIComponent(id) + '/accept', answer); }
export async function refuseSupplierBill(id: string, reason: string) { return apiPost<SupplierBillsView>('/tax-invoices/bills/' + encodeURIComponent(id) + '/refuse', { reason }); }
export async function saveProductTax(productId: string, details: { classCode: string; vat: string; unit?: string; origin?: string }) { return apiPut<SupplierBillsView>('/tax-invoices/products/' + encodeURIComponent(productId), details); }
export async function sendTaxInvoice(invoiceId: string, details: { tpin?: string; exchangeRate?: number }) {
  return apiPost<TaxInvoiceView>('/tax-invoices/invoices/' + encodeURIComponent(invoiceId) + '/send', details);
}
export type ConnectedDevice = { id: string; siteName: string; manufacturer: string | null; model: string | null; serialNumber: string | null;
  kind: 'INVERTER' | 'BATTERY' | 'SOLAR_CHARGER' | 'METER' | 'GATEWAY' | 'OTHER'; online: boolean | null; lastReportedAt: string | null;
  equipment: { id: string; assetType: string; manufacturer: string | null; model: string | null; serialNumber: string | null } | null };
export type EquipmentConnectionView = { organizationId: string; providerKey: string; maker: string;
  fields: Array<{ key: string; label: string; secret: boolean; help?: string; optional?: boolean; options?: Array<{ value: string; label: string }> }>;
  connection: { id: string; account: string; lastCheckedAt: string | null; signInEndsAt: string | null; needsSignIn: boolean; problem: string | null } | null;
  deviceCount: number; devices: ConnectedDevice[] };
export async function getEquipmentConnection(providerKey: string) {
  return apiGet<EquipmentConnectionView>('/integrations/equipment/' + encodeURIComponent(providerKey));
}
export async function signInEquipmentConnection(providerKey: string, details: Record<string, string>, scope: ApiWriteScope) {
  return apiPost<{ connected: true; connectionId: string; account: string }>('/integrations/equipment/' + encodeURIComponent(providerKey) + '/sign-in', details, scope);
}
export async function linkEquipmentDevice(deviceId: string, assetId: string | null) {
  return apiPut<{ assetId: string | null; faultsLinked: number }>('/integrations/equipment/devices/' + encodeURIComponent(deviceId) + '/equipment', { assetId });
}
export async function rotateIntegrationCredential(id: string) {
  return apiPost<{ connection: IntegrationConnection; credential: string }>('/integrations/connections/' + id + '/rotate-credential', {});
}

export type IntegrationSourceRecord = {
  id: string; resource_key: string; external_record_id: string; entity_type: string;
  source_uri: string | null; current_normalized: Record<string, unknown>; last_seen_at: string;
};
export async function listIntegrationSourceRecords(connectionId: string, resourceKeys?: string[]) {
  const query = resourceKeys?.length ? '?resourceKeys=' + encodeURIComponent(resourceKeys.join(',')) : '';
  return apiGet<{ records: IntegrationSourceRecord[]; providerKey: string; organizationId: string }>(
    '/integrations/connections/' + connectionId + '/records' + query,
  );
}

export type WorkspaceCapability = { key: string; label: string; providerKey: string; connectionId: string; connectionName: string; rendererKey: 'connected-records'; resourceKeys: string[]; access: 'READ'; canReply?: boolean; savedOnly?: boolean; signInNeeded?: boolean; requiredPermission: string; lastSyncAt: string | null };
export type WorkspaceConnectionStatus = { connectionId: string; connectorKey: string; providerKey: string; displayName: string; status: string; syncStatus: string | null; signInNeeded?: boolean; readiness: 'AVAILABLE' | 'PARTIAL' | 'NOT_AVAILABLE'; grantedRead: boolean; availableCapabilityKeys: string[]; missingRequirements: string[]; lastSyncAt: string | null };
export type WorkspaceCapabilityRegistryEntry = { key: string; signInNeeded?: boolean; kind: 'NATIVE' | 'CONNECTED'; label: string; enabled: boolean; readiness: 'AVAILABLE' | 'PARTIAL' | 'NOT_AVAILABLE'; access: 'INTERNAL' | 'READ' | 'RESTRICTED'; authorized: boolean; requiredPermission: string; supportedWorkflows: string[]; missingWorkflows: string[]; explanation: string; rendererKey: 'native-workspace' | 'connected-records'; routeKey?: string; providerKey?: string; connectionId?: string; connectionName?: string; resourceKeys?: string[]; lastSyncAt?: string | null; savedOnly?: boolean; sheetsPicker?: boolean };
export async function listWorkspaceCapabilities(scope?: ApiWriteScope, signal?: AbortSignal) {
  return apiGet<{ organizationId: string; capabilities: WorkspaceCapability[]; registry: { entries: WorkspaceCapabilityRegistryEntry[]; nativeCapabilities: WorkspaceCapabilityRegistryEntry[]; connectedCapabilities: WorkspaceCapability[]; connections: WorkspaceConnectionStatus[]; connectionsVisible: boolean }; generatedAt: string }>('/workspace/capabilities', scope, signal);
}

export type IntegrationEventRecord = { id: string; source_event_id: string; event_type: string; occurred_at: string; received_at: string; status: string; attempt_count: number; processed_at: string|null; last_error_code: string|null; };
export async function listIntegrationEvents(connectionId: string) { return apiGet<{ events: IntegrationEventRecord[]; organizationId: string }>('/integrations/connections/' + connectionId + '/events'); }

export async function updateIntegrationFieldMappings(connectionId: string, fieldMappings: Record<string, string>) { return apiPut<{ connection: { id: string; connector_key: string; field_mappings: Record<string, string> } }>('/integrations/connections/' + connectionId + '/mappings', { fieldMappings }); }

export async function updateIntegrationAccessScopes(connectionId: string, accessScopes: { read: boolean; proposed_write: boolean }) { return apiPut<{ connection: IntegrationConnection }>('/integrations/connections/' + connectionId + '/scopes', { accessScopes }); }

export type ByocProvider = 'CUSTOM_WEBHOOK'|'EXCEL_INVENTORY'|'GOOGLE_WORKSPACE'|'WHATSAPP_BUSINESS'|'AFRICAS_TALKING_SMS'|'PHONE_SMS_GATEWAY'|'LENCO_MOBILE_MONEY'|'PAWAPAY_MOBILE_MONEY'|'MICROSOFT_365'|'AIRTEL_MONEY_DIRECT'|'MTN_MOMO_DIRECT';
export type ByocCatalogueCategory = { key: string; label: string; description: string };
export type ByocCatalogueItem = { providerKey: ByocProvider | 'PAYGOPS' | 'FLUTTERWAVE' | 'ODOO' | 'SOLARMAN' | 'OPENSOLAR' | 'MCP_APP' | 'VICTRON_VRM' | 'DEYE_CLOUD' | 'DIGITAX'; name: string; category: string; workAreas?: Array<{ key: string; label: string }>; connectionMethod: string; capabilities: Array<string | { key: string; label: string; availability: 'AVAILABLE'|'PLANNED'; access: 'READ'|'WRITE'|'INBOUND'|'IMPORT' }>; availability: 'AVAILABLE'|'SETUP_REQUIRED'|'COMING_SOON'; description: string; existingAccountRequired?: boolean; accountCreationByEnerlectra?: false; authorizationModel?: string; regions?: string[]; productBoundary?: string };
export type ConnectorToolState = 'NOT_CONNECTED'|'SETTING_UP'|'TESTING'|'CONNECTED'|'WORKING'|'NEEDS_ATTENTION';
export type ConnectorJobTool = { key: string; providerKey: string|null; name: string; adds: string; setup: 'ONE_TAP'|'WITH_HELP'|'TECHNICAL'; steps: string[]; whoPays: string; status: 'AVAILABLE'|'COMING_SOON'; state: ConnectorToolState; connectionId: string|null; alsoFor?: string[]; lastWorkedAt?: string|null };
export type ConnectorJob = { key: string; title: string; example: string; workAreas: string[]; freeWay: { title: string; how: string; status: 'AVAILABLE'|'COMING_SOON' }; tools: ConnectorJobTool[] };
export async function getConnectorJobs() { return apiGet<{ organizationId: string; jobs: ConnectorJob[] }>('/integrations/connections/jobs'); }
export async function getByocCatalogue() { return apiGet<{ categories?: ByocCatalogueCategory[]; integrations: ByocCatalogueItem[] }>('/integrations/connections/catalogue'); }
export async function createByocConnection(body: { providerKey: ByocProvider; connectorKey: string; displayName: string; dataCategories: string[]; accessScopes: { read: boolean; proposed_write: boolean } }, scope?: ApiWriteScope) {
  return apiPost<{ connection: IntegrationConnection; credential?: string; webhookUrl?: string; deliveryReportUrl?: string; signatureInstructions?: string; oauthUrl?: string; importUrl?: string; instructions?: string; requiredCredentials?: string[]; operators?: string[]; currency?: string }>('/integrations/connections', body, scope);
}
export async function saveByocCredentials(id: string, credentials: Record<string,string>, scope?: ApiWriteScope) { return apiPut<{ connection: IntegrationConnection; credentialsStored: boolean }>('/integrations/connections/' + id + '/credentials', { credentials }, scope); }
export async function startWhatsAppEmbeddedSignup(id: string) {
  return apiPost<{ appId: string; configurationId: string; state: string; returnMode?: 'SETTINGS_BOUND'; graphApiVersion: string | null; expiresInSeconds: number; preferredConnectionMethod: string; alternativeConnectionMethod: string }>(
    '/integrations/connections/' + encodeURIComponent(id) + '/whatsapp/embedded-signup', {}
  );
}
export async function completeWhatsAppEmbeddedSignup(body: { state: string; code: string; wabaId: string; phoneNumberId?: string }) {
  return apiPost<{ connected: boolean; connectionId: string; syncStatus: string; initialSync?: Array<{ syncType: string; status: 'ACCEPTED' | 'ALREADY_REQUESTED' | 'FAILED'; requestId?: string; errorCode?: string }>; warningCode?: string }>(
    '/integrations/connections/whatsapp/embedded-signup/callback', body
  );
}
export async function startGoogleOAuth(id: string, capabilities: Array<'gmail_read'|'drive_files'|'sheets_read'|'gmail_send'|'calendar'>, attemptId: string, scope?: ApiWriteScope) {
  return apiPost<{ authorizationUrl: string; expiresInSeconds: number; requestedCapabilities: string[]; returnMode?: 'SETTINGS_BOUND' }>('/integrations/connections/' + encodeURIComponent(id) + '/google/oauth-url', { capabilities, attemptId, dataUseNotice:'google-workspace-data-use-v1' }, scope);
}
export async function completeGoogleConnection(id: string, attemptId: string) {
  return apiPost<{ connected: boolean; syncStatus: string; sheetsRangeRequired?: boolean; initialGmail?: { recordsSeen: number; moreAvailable: boolean } }>('/integrations/connections/' + encodeURIComponent(id) + '/google/complete', { attemptId });
}
export async function runByocSync(id: string) { return apiPost<{ runId: string; recordsSeen: number; pages: number; status: string }>('/integrations/connections/' + id + '/sync', {}); }
export async function createMobileMoneyCollection(id: string, body: { requestKey: string; amountZmw: number; phone: string; operator: 'mtn'|'airtel'|'zamtel' }) { return apiPost<{ reference: string; status: string; currency: string; amount: number; operator: string; customerActionRequired: boolean; confirmationRequired: boolean }>('/integrations/connections/' + id + '/mobile-money/collections', body); }
export async function reconcileMobileMoneyCollection(id: string, reference: string) { return apiGet<{ collection: { reference: string; amount: number; currency: string; phone: string; operator: string; status: string; provider_reference: string|null } }>('/integrations/connections/' + id + '/mobile-money/collections/' + encodeURIComponent(reference)); }

export type PawapayEnvironment = 'sandbox' | 'production';
export async function createPawapayConnection(body: { connectorKey: string; displayName: string; allowCollections: boolean }) { return apiPost<{ connection: IntegrationConnection; callbackPath: string }>('/integrations/connections/pawapay', body); }
export async function savePawapayToken(id: string, apiToken: string, environment: PawapayEnvironment) { return apiPut<{ credentialsStored: boolean; callbackPath: string }>('/integrations/connections/' + encodeURIComponent(id) + '/pawapay/credentials', { apiToken, environment }); }
export async function verifyPawapayConnection(id: string) { return apiPost<{ verified: boolean; environment: PawapayEnvironment; operators: Array<'mtn'|'airtel'|'zamtel'>; callbackPath: string }>('/integrations/connections/' + encodeURIComponent(id) + '/pawapay/verify', {}); }

export async function importExcelInventoryRows(id: string, rows: Array<Record<string, unknown>>, sourceName: string) {
  return apiPost<{ runId: string; imported: number; rejectedRows: number[]; entityType: string; source: string }>(
    '/integrations/connections/' + id + '/excel-inventory-import', { rows, sourceName },
  );
}

export type IntegrationIdentityLink = {
  id: string; source_record_id: string; canonical_entity_type: 'CUSTOMER' | 'ASSET' | 'SITE'; canonical_entity_id: string;
  match_method: string; confidence: number; status: string; evidence: Record<string, unknown>; created_at: string;
  canonicalRecord?: {
    id: string;
    name?: string | null;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    serial_number?: string | null;
    manufacturer?: string | null;
    model?: string | null;
    asset_type?: string | null;
  } | null;
};
export type IntegrationReconciliationCase = {
  id: string; source_record_id: string; entity_type?: string | null; canonical_entity_type: string | null; canonical_entity_id: string | null;
  conflict_key: string; conflict_kind: string; source_value: Record<string, unknown> | null;
  canonical_value: Record<string, unknown> | null; evidence: Record<string, unknown>; status: string; created_at: string;
};
export async function getIntegrationReconciliation(connectionId: string) {
  return apiGet<{ cases: IntegrationReconciliationCase[]; identityLinks: IntegrationIdentityLink[]; organizationId: string }>(
    '/integrations/connections/' + encodeURIComponent(connectionId) + '/reconciliation'
  );
}
export async function decideIntegrationIdentityLink(connectionId: string, linkId: string, status: 'CONFIRMED' | 'REJECTED') {
  return apiPut<{ identityLink: IntegrationIdentityLink; organizationId: string }>(
    '/integrations/connections/' + encodeURIComponent(connectionId) + '/identity-links/' + encodeURIComponent(linkId), { status }
  );
}
export async function resolveIntegrationReconciliationCase(
  connectionId: string,
  caseId: string,
  decision: { action: 'LINK'; canonicalEntityId: string } | { action: 'APPLY_SOURCE' | 'KEEP_CANONICAL' | 'DISMISS' },
) {
  return apiPut<{ resolved: boolean; action: string; status?: string; canonicalEntityId?: string }>(
    '/integrations/connections/' + encodeURIComponent(connectionId) + '/reconciliation/' + encodeURIComponent(caseId), decision
  );
}

export type NativeCapabilityKey = 'CUSTOMER_MANAGEMENT'|'SITE_MANAGEMENT'|'INSTALLATION'|'COMMISSIONING'|'WARRANTY'|'MAINTENANCE'|'FIELD_SERVICE'|'PAYMENT_RECONCILIATION'|'COLLECTIONS'|'CUSTOMER_SUPPORT'|'REMOTE_SERVICE'|'MONITORING'|'CONTRACT_MANAGEMENT'|'PORTFOLIO_REPORTING';
export type NativeCapabilityRecord = {id:string;title:string;status:string;outcome?:string|null;created_at:string;[key:string]:unknown};
export type ContractAction = {id:string;title:string;status:'OPEN'|'IN_PROGRESS'|'COMPLETED'|'CANCELLED';ownerId:string|null;ownerName?:string|null;dueAt:string|null;outcome?:string|null;evidence?:Array<{type:string;reference:string}>;createdAt:string;createdBy:string;updatedAt:string;updatedBy:string;completedAt?:string|null};
export type CapabilityOperationEvent = {id:string;event_type:'CREATED'|'UPDATED';actor_id:string|null;actor_name:string|null;before_state:Record<string,unknown>|null;after_state:Record<string,unknown>;occurred_at:string};
export type PortfolioBreakdownItem = {key:string;label:string;value:number};
export type PortfolioSummaryMetric = {key:string;label:string;value:number|null;available:boolean;breakdown?:PortfolioBreakdownItem[]};
export type PortfolioReportSummary = {organizationId:string;generatedAt:string;metrics:PortfolioSummaryMetric[]};
export type PortfolioReportSnapshot = {id:string;generatedAt:string;generatedBy:string;filters:PortfolioReportFilters;dimensions?:string[];metrics:PortfolioSummaryMetric[]};
export type PortfolioReportFilters = {createdFrom?:string;createdTo?:string};
export type AssignableMember = {actorId:string;name:string;label?:string;role?:string;email?:string};
export const remoteServiceSafetyRequirements=[
 {key:'operator_and_customer_authority',label:'The operator and organisation are authorised'},
 {key:'target_identity',label:'The correct system, location or equipment is selected'},
 {key:'customer_consent_and_scope',label:'The customer approved the requested work and its limits'},
 {key:'risk_assessment_and_controls',label:'Risks and safeguards have been reviewed'},
 {key:'safe_state_and_control_measures',label:'The system is in a safe state and control measures are in place'},
 {key:'stop_and_recovery_plan',label:'A stop and recovery plan is agreed'},
 {key:'communications_and_supervision',label:'Communication and supervision are available throughout'},
] as const;
export type RemoteServiceSafetyCheck={id:string;attempt_number?:number;check_key:string;passed:boolean;evidence:Array<{type:string;reference:string}>;notes:string|null;performed_by:string;performed_at:string};
export async function listNativeCapabilityRecords(key:Exclude<NativeCapabilityKey,'COLLECTIONS'>,options:{q?:string;status?:string;page?:number;pageSize?:number;recordId?:string}={}){const query=new URLSearchParams();if(options.recordId)query.set('recordId',options.recordId);if(options.q)query.set('q',options.q);if(options.status)query.set('status',options.status);if(options.page)query.set('page',String(options.page));if(options.pageSize)query.set('pageSize',String(options.pageSize));return apiGet<{actorId:string;records:NativeCapabilityRecord[];page:number;pageSize:number;total:number}>('/capability-operations/'+encodeURIComponent(key)+'/records'+(query.size?'?'+query.toString():''));}
export async function createNativeCapabilityRecord(key:Exclude<NativeCapabilityKey,'COLLECTIONS'>,body:Record<string,unknown>){return apiPost<{record:NativeCapabilityRecord}>('/capability-operations/'+encodeURIComponent(key)+'/records',body);}
export async function editNativeCapabilityRecord(key:Exclude<NativeCapabilityKey,'COLLECTIONS'>,id:string,body:{expectedUpdatedAt?:string;title?:string;ownerId?:string|null;dueAt?:string|null;assignedTo?:string|null;scheduledStart?:string|null;scheduledEnd?:string|null;recurrence?:Record<string,unknown>|null;metrics?:string[];dimensions?:string[];filters?:PortfolioReportFilters}){return apiPatch<{record:NativeCapabilityRecord}>('/capability-operations/'+encodeURIComponent(key)+'/records/'+encodeURIComponent(id),body);}
export async function createContractAction(contractId:string,body:{title:string;ownerId?:string|null;dueAt?:string|null}){return apiPost<{success:boolean;action:ContractAction}>('/capability-operations/contracts/records/'+encodeURIComponent(contractId)+'/obligations',body);}
export async function updateContractAction(contractId:string,actionId:string,body:{title?:string;ownerId?:string|null;dueAt?:string|null;status?:'IN_PROGRESS'|'COMPLETED'|'CANCELLED';outcome?:string;evidence?:Array<{type:string;reference:string}>}){return apiPatch<{success:boolean;action:ContractAction}>('/capability-operations/contracts/records/'+encodeURIComponent(contractId)+'/obligations/'+encodeURIComponent(actionId),body);}
export type ContractAmendment={id:string;note:string;recordedAt:string;recordedBy:string;changes:Record<string,{from:unknown;to:unknown}>};
export type ContractRenewal={id:string;previousEndDate:string|null;newEndDate:string;reference:string|null;note:string|null;recordedAt:string;recordedBy:string};
export async function amendContract(contractId:string,body:{contractReference?:string;contractType?:string;effectiveFrom?:string|null;effectiveTo?:string|null;note:string}){return apiPatch<{success:boolean;amendment:ContractAmendment;contract:NativeCapabilityRecord}>('/capability-operations/contracts/records/'+encodeURIComponent(contractId)+'/amendment',body);}
export async function renewContract(contractId:string,body:{effectiveTo:string;reference?:string;note?:string}){return apiPost<{success:boolean;renewal:ContractRenewal;contract:NativeCapabilityRecord}>('/capability-operations/contracts/records/'+encodeURIComponent(contractId)+'/renew',body);}
export type PaymentReconciliationReview={id:string;decision:'MATCHED'|'PARTIALLY_MATCHED'|'UNMATCHED'|'DISPUTED';transactionReference:string;transactionAmount:number;transactionCurrency:string;settlementReference:string|null;settlementAmount:number|null;settlementCurrency:string|null;note:string;evidenceReference:string;recordedAt:string;recordedBy:string};
export async function savePaymentReconciliationReview(caseId:string,body:{decision:PaymentReconciliationReview['decision'];settlementReference?:string;settlementAmount?:number;feeAmount?:number;currency?:string;note:string;evidenceReference:string}){return apiPost<{success:boolean;record:NativeCapabilityRecord;review:PaymentReconciliationReview}>('/capability-operations/payment-reconciliation/records/'+encodeURIComponent(caseId)+'/reconcile',body);}
export type WarrantyCoverage={asset?:(Pick<Asset,'id'|'site_id'|'customer_id'|'asset_type'|'manufacturer'|'model'|'serial_number'|'status'>&{replaced_by?:string|null})|null;id:string;organization_id:string;asset_id:string;policy_reference:string;coverage_type:string;starts_on:string;ends_on:string;evidence_reference:string;status:'ACTIVE'|'VOID';created_at:string;updated_at:string};
export type WarrantyCoverageReview={decision:'APPROVED'|'REJECTED';coverageId:string|null;policyReference:string;coverageStartsOn:string;coverageEndsOn:string;activeAtClaim:boolean;note:string;evidenceReference:string;recordedAt:string;recordedBy:string};
export async function listWarrantyCoverages(coverageId?:string){return apiGet<{coverages:WarrantyCoverage[]}>('/capability-operations/warranty/coverages'+(coverageId?'?coverageId='+encodeURIComponent(coverageId):''));}
export async function createWarrantyCoverage(body:{assetId:string;policyReference:string;coverageType:string;startsOn:string;endsOn:string;evidenceReference:string}){return apiPost<{coverage:WarrantyCoverage}>('/capability-operations/warranty/coverages',body);}
export async function decideWarrantyClaim(claimId:string,body:{decision:WarrantyCoverageReview['decision'];coverageId?:string;policyReference?:string;coverageStartsOn?:string;coverageEndsOn?:string;note:string;evidenceReference?:string}){return apiPost<{success:boolean;record:NativeCapabilityRecord;review:WarrantyCoverageReview}>('/capability-operations/warranty/records/'+encodeURIComponent(claimId)+'/decision',body);}
export async function listNativeCapabilityEvents(key:Exclude<NativeCapabilityKey,'COLLECTIONS'>,id:string){return apiGet<{events:CapabilityOperationEvent[]}>('/capability-operations/'+encodeURIComponent(key)+'/records/'+encodeURIComponent(id)+'/events');}
export async function transitionNativeCapabilityRecord(key:Exclude<NativeCapabilityKey,'COLLECTIONS'>,id:string,body:{status:string;outcome:string;evidence:Array<{type:string;reference:string}>},scope?:ApiWriteScope){return apiPatch<{record:NativeCapabilityRecord}>('/capability-operations/'+encodeURIComponent(key)+'/records/'+encodeURIComponent(id)+'/outcome',body,scope);}
export async function getPortfolioReportSummary(){return apiGet<PortfolioReportSummary>('/capability-operations/portfolio/summary');}
export async function runPortfolioReport(body:{metrics:string[];filters:PortfolioReportFilters;dimensions?:string[]}){return apiPost<PortfolioReportSummary>('/capability-operations/portfolio/run',body);}
export async function runSavedPortfolioReport(reportId:string){return apiPost<{reportId:string;title:string;generatedAt:string;filters:PortfolioReportFilters;dimensions:string[];metrics:PortfolioSummaryMetric[];history:PortfolioReportSnapshot[];previous:PortfolioReportSnapshot|null}>('/capability-operations/portfolio/records/'+encodeURIComponent(reportId)+'/run',{});}
export async function arrangeWorkFieldVisit(workItemId:string,body:{id:string;purpose:string;assignedTo:string;scheduledStart:string;scheduledEnd:string}){return apiPost<{visit:NativeCapabilityRecord}>('/operations/work/'+encodeURIComponent(workItemId)+'/field-visit',body);}
export async function listAssignableMembers(capability?: 'MONITORING'){return apiGet<{members:AssignableMember[]}>('/capability-operations/assignable-members'+(capability?'?capability='+capability:''));}
export async function listRemoteServiceSafetyChecks(sessionId:string){return apiGet<{safetyChecks:RemoteServiceSafetyCheck[];retriesEnabled?:boolean}>('/capability-operations/remote-service/'+encodeURIComponent(sessionId)+'/safety-checks');}
export async function recordRemoteServiceSafetyCheck(sessionId:string,body:{key:string;passed:boolean;evidence:Array<{type:string;reference:string}>;notes?:string}){return apiPost<{safetyCheck:RemoteServiceSafetyCheck}>('/capability-operations/remote-service/'+encodeURIComponent(sessionId)+'/safety-checks',body);}
export type PaymentDeliveryStatus='NOT_TRACKED'|'PENDING'|'DELIVERED'|'FAILED';
export async function linkPaymentCheck(caseId:string,body:{customerId:string|null;obligationId:string|null}){return apiPatch<{record:NativeCapabilityRecord}>('/capability-operations/payment-reconciliation/records/'+encodeURIComponent(caseId)+'/links',body);}
export async function correctPostedPaymentReversal(caseId:string,note:string){return apiPost<{correction:{idempotent:boolean;outstanding:number}}>('/capability-operations/payment-reconciliation/records/'+encodeURIComponent(caseId)+'/reverse-allocation',{note});}
export async function applyPaymentCheck(caseId:string){return apiPost<{allocation:{allocationId:string;idempotent:boolean;outstanding:number;amountApplied:number;status:string}}>('/capability-operations/payment-reconciliation/records/'+encodeURIComponent(caseId)+'/apply',{});}
export async function recordPaymentDelivery(caseId:string,body:{status:Exclude<PaymentDeliveryStatus,'NOT_TRACKED'>;reference?:string;note?:string}){return apiPost<{paymentCheck:NativeCapabilityRecord;supportCase:NativeCapabilityRecord|null}>('/capability-operations/payment-reconciliation/records/'+encodeURIComponent(caseId)+'/delivery',body);}
export type CollectionObligation={id:string;customer_id:string;description:string;amount_due:number;amount_allocated:number;currency:string;status:string;due_at:string|null;external_reference:string|null};
export type CollectionPaymentActivity={id:string;reversed_at?:string|null;payment_reference:string;amount:number;currency:string;provider:string|null;confirmed_at:string;attempt_id:string|null};
export async function listCollectionObligations(recordId?:string){return apiGet<{obligations:CollectionObligation[]}>('/collections/obligations'+(recordId?'?recordId='+encodeURIComponent(recordId):''));}
export type CollectionReminder={id:string;reminder_at:string;note:string;status:'SCHEDULED'|'COMPLETED'|'CANCELLED';resolution_note:string|null;evidence_reference:string|null};
export async function listCollectionReminders(){return apiGet<{reminders:Array<CollectionReminder&{obligation_id:string}>}>('/collections/reminders');}
export type PaymentRequest={attemptId:string;amount:number;currency:string;status:string;failureReason:string|null;operator:'mtn'|'airtel'|'zamtel';phoneEnding:string;testMoney: boolean; reversed?: boolean;createdAt:string};
export type PaymentRequestOptions={options:Array<{connectionId:string;name:string;operators:PaymentRequest['operator'][];testMoney:boolean}>;amountLeft:number;currency:string;phone:string|null;requests:PaymentRequest[]};
// Amounts owed shown on the same page are asked for together, up to 20 at a time, so their buttons appear at once.
const paymentRequestQueue=new Map<string,Array<{resolve:(value:PaymentRequestOptions)=>void;reject:(error:unknown)=>void}>>();
async function readPaymentRequests(){
  const waiting=[...paymentRequestQueue];paymentRequestQueue.clear();
  for(let start=0;start<waiting.length;start+=20){
    const group=waiting.slice(start,start+20);
    void (async()=>{
      try{
        const views=group.length===1
          ?{[group[0][0]]:await apiGet<PaymentRequestOptions>('/collections/payment-options?obligationId='+encodeURIComponent(group[0][0]))}
          :(await apiGet<{views:Record<string,PaymentRequestOptions>}>('/collections/payment-options?obligationIds='+group.map(([id])=>encodeURIComponent(id)).join(','))).views;
        for(const [id,callers] of group)for(const caller of callers)if(views[id])caller.resolve(views[id]);else caller.reject(new Error('This amount owed was not found.'));
      }catch(error){for(const [,callers] of group)for(const caller of callers)caller.reject(error);}
    })();
  }
}
export function getPaymentRequests(obligationId:string){return new Promise<PaymentRequestOptions>((resolve,reject)=>{
  if(!paymentRequestQueue.size)setTimeout(()=>void readPaymentRequests(),0);
  paymentRequestQueue.set(obligationId,[...(paymentRequestQueue.get(obligationId)??[]),{resolve,reject}]);
});}
export async function askForPayment(obligationId:string,body:{requestKey:string;connectionId:string;amount:number;phone:string;operator:string}){return apiPost<{request:{attemptId:string;status:string;failureReason:string|null}}>('/collections/obligations/'+encodeURIComponent(obligationId)+'/payment-requests',body);}
export async function checkPaymentRequest(attemptId:string){return apiPost<{request:{attemptId:string;status:string;failureReason:string|null;canStopWaiting?:boolean}}>('/collections/payment-requests/'+encodeURIComponent(attemptId)+'/check',{});}
export async function stopWaitingForPayment(attemptId:string){return apiPost<{request:{status:string}}>('/collections/payment-requests/'+encodeURIComponent(attemptId)+'/stop-waiting',{});}
export async function getCollectionObligationDetails(id:string){return apiGet<{obligation:CollectionObligation;attempts:Array<{id:string;channel:string;amount_requested:number;currency:string;status:string;failure_code:string|null;created_at:string}>;allocations:CollectionPaymentActivity[];events:Array<{id:string;event_type:string;source:string;occurred_at:string}>;reminders:CollectionReminder[]}>('/collections/obligations/'+encodeURIComponent(id));}
export async function scheduleCollectionReminder(id:string,body:{reminderAt:string;note:string}){return apiPost<{reminder:CollectionReminder}>('/collections/obligations/'+encodeURIComponent(id)+'/reminders',body);}
export async function resolveCollectionReminder(id:string,reminderId:string,body:{status:'COMPLETED'|'CANCELLED';resolutionNote:string;evidenceReference:string}){return apiPatch<{reminder:CollectionReminder}>('/collections/obligations/'+encodeURIComponent(id)+'/reminders/'+encodeURIComponent(reminderId),body);}
export async function createCollectionObligation(body:{customerId:string;description:string;amountDue:number;currency:string;dueAt?:string;externalReference?:string}){return apiPost<{obligation:CollectionObligation}>('/collections/obligations',body);}
export async function createCollectionAttempt(id:string,body:{amountRequested:number;currency:string;channel:'MOBILE_MONEY'|'BANK_TRANSFER'|'CASH'|'CARD'|'MANUAL';idempotencyKey:string}){return apiPost<{attempt:{id:string;status:string}}>('/collections/obligations/'+encodeURIComponent(id)+'/attempts',body);}
export async function confirmCollectionPayment(id:string,body:{attemptId:string;paymentReference:string;amount:number;currency:string;confirmedAt:string}){return apiPost<{allocation:{allocationId:string;idempotent:boolean;amountAllocated:number;outstanding:number;status:string}}>('/collections/obligations/'+encodeURIComponent(id)+'/confirm-payment',body);}
export async function generateMaintenanceWork(planId:string,scheduledFor:string){return apiPost<MaintenanceScheduleReceipt>('/capability-operations/maintenance/'+encodeURIComponent(planId)+'/generate-work',{scheduledFor});}
export type InstallationStep={id:string;title:string;status:'OPEN'|'IN_PROGRESS'|'BLOCKED'|'COMPLETED';outcome:string|null;evidence:Array<{type:string;reference:string}>;createdAt:string;completedAt?:string;completedBy?:string};
export async function listInstallationSteps(installationId:string){return apiGet<{installationOrderId:string;steps:InstallationStep[]}>('/capability-operations/installation/'+encodeURIComponent(installationId)+'/steps');}
export async function addInstallationStep(installationId:string,title:string){return apiPost<{installationOrderId:string;step:InstallationStep}>('/capability-operations/installation/'+encodeURIComponent(installationId)+'/steps',{title});}
export async function updateInstallationStep(installationId:string,stepId:string,body:{status:'IN_PROGRESS'|'BLOCKED'|'COMPLETED';outcome?:string;evidence?:Array<{type:string;reference:string}>}){return apiPatch<{installationOrderId:string;step:InstallationStep}>('/capability-operations/installation/'+encodeURIComponent(installationId)+'/steps/'+encodeURIComponent(stepId),body);}
export async function recordInstallationHandover(installationId:string,body:{acceptedBy:string;evidence:Array<{type:string;reference:string}>}){return apiPost<{record:NativeCapabilityRecord}>('/capability-operations/installation/'+encodeURIComponent(installationId)+'/handover',body);}
export type OrganizationWorkTeam={id:string;name:string;description:string|null;status:string};
export async function listAssignableWorkTeams(){return apiGet<{teams:OrganizationWorkTeam[]}>('/organization/work-routing/teams');}
export type InstallationCrewAssignment={id:string;teamId:string;teamName:string;memberIds:string[];reason:string;assignedAt:string;assignedBy:string};
export async function assignInstallationCrew(installationId:string,body:{teamId:string;reason:string}){return apiPost<{success:boolean;record:NativeCapabilityRecord;assignment:InstallationCrewAssignment}>('/capability-operations/installation/'+encodeURIComponent(installationId)+'/crew',body);}
export type CustomerSupportResponse={id:string;channel:'EMAIL'|'PHONE'|'WHATSAPP'|'IN_PERSON'|'OTHER';summary:string;sentAt:string;recordedBy:string;recordedAt:string};
export async function recordCustomerSupportResponse(caseId:string,body:{channel:CustomerSupportResponse['channel'];summary:string;sentAt?:string}){return apiPost<{caseId:string;response:CustomerSupportResponse}>('/capability-operations/customer-support/'+encodeURIComponent(caseId)+'/responses',body);}

export async function ingestNativeMonitoringEvent(body:{sourceKey:string;sourceEventId:string;alertCode:string;title:string;severity:string;observedAt:string;siteId?:string;assetId?:string;details?:Record<string,unknown>}){return apiPost<{capability:'MONITORING';duplicate:boolean;alert:NativeCapabilityRecord}>('/capability-operations/monitoring/events',body);}

export type CommissioningTestInput={testCode:string;testName:string;result:'PASS'|'FAIL'|'NOT_APPLICABLE';isRequired:boolean;measuredValue?:unknown;acceptanceCriteria?:Record<string,unknown>;evidence:Array<{type:string;reference:string}>;finalize:boolean};
export async function acceptCommissioningRun(runId:string,body:{acceptanceStatement:string;evidence:Array<{type:string;reference:string}>}){return apiPost<{capability:'COMMISSIONING';acceptance:Record<string,unknown>;run:NativeCapabilityRecord}>('/capability-operations/commissioning/'+encodeURIComponent(runId)+'/acceptance',body);}

export async function recordCommissioningTest(runId:string,body:CommissioningTestInput){return apiPost<{capability:'COMMISSIONING';test:Record<string,unknown>;runStatus:string;finalized:boolean}>('/capability-operations/commissioning/'+encodeURIComponent(runId)+'/tests',body);}

export type ContractPaymentTerm={id:string;title:string;amount_due:number;currency:string;due_at:string;agreement_reference:string;status:'AGREED'|'CANCELLED';collection_obligation_id:string|null;cancellation_note:string|null};
export type ContractPaymentSchedule={terms:ContractPaymentTerm[];obligations:Array<{id:string;status:string;amount_due:number;amount_allocated:number;currency:string}>;collectionsEnabled:boolean;contract:{id:string;status:string;customer_id:string|null}};
export function listContractPaymentTerms(id:string){return apiGet<ContractPaymentSchedule>('/capability-operations/contracts/'+id+'/payment-terms');}
export function changeContractPaymentTerm(contractId:string,action:'create'|'cancel'|'issue',body:Record<string,unknown>){return apiPost<{term:ContractPaymentTerm}>('/capability-operations/contracts/'+contractId+'/payment-terms/'+action,body);}

export type ServiceCaseCapability='CUSTOMER_SUPPORT'|'WARRANTY';
export type ServiceCaseVisit={field_service_order_id:string;created_at:string;visit:{id:string;title:string;status:string;assigned_to:string|null;scheduled_start:string|null;scheduled_end:string|null;outcome:string|null;updated_at:string}};
export type ServiceCaseVisitHistory={available:boolean;reason?:'NOT_ENABLED'|'ACCESS_REQUIRED';canCreate:boolean;visits:ServiceCaseVisit[];total:number|null;page?:number;organizationId?:string};
export type ServiceCaseVisitDraft={purpose:string;siteId?:string;assignedTo?:string;scheduledStart?:string;scheduledEnd?:string};
export function listServiceCaseVisits(capability:ServiceCaseCapability,id:string,page=1){return apiGet<ServiceCaseVisitHistory>('/capability-operations/service-cases/'+capability+'/'+encodeURIComponent(id)+'/visits?page='+page);}
export function arrangeServiceCaseVisit(capability:ServiceCaseCapability,id:string,visitId:string,payload:ServiceCaseVisitDraft,scope?:ApiWriteScope){return apiPost<{visit:NativeCapabilityRecord;organizationId:string}>('/capability-operations/service-cases/'+capability+'/'+encodeURIComponent(id)+'/visits',{id:visitId,...payload},scope);}

export type VisitReportInput={workSummary:string;materialsDisposition:'NONE_USED'|'RECORDED';materials:Array<{description:string;quantity:number;unit:string;reference:string|null}>;acknowledgement:{status:'CONFIRMED'|'DECLINED'|'UNAVAILABLE'|'NOT_APPLICABLE';personName:string|null;note:string|null;reference:string|null};evidence:Array<{type:string;reference:string}>;correctionReason:string|null};
export type VisitReportHeader={id:string;revision:number;recorded_by_actor_id:string;performed_by_actor_id:string;recorded_by_name?:string;performed_by_name?:string;recording_basis:'PERFORMER'|'REPORTED_TO_MANAGER';supersedes_report_id:string|null;created_at:string;correction_reason?:string|null};
export type VisitReport=VisitReportHeader&{body:VisitReportInput};
export type VisitReports={partsInStock?:boolean;stockParts?:Array<{name:string;unit:string|null}>;visit:{id:string;status:string;assigned_to:string|null;latest_completion_report_id:string|null;completion_report_id:string|null};reports:VisitReportHeader[];latest:VisitReport|null;canRecord:boolean;canComplete:boolean;page:number;total:number;organizationId:string};
const visitReportsPath=(id:string)=>'/capability-operations/field-service/'+encodeURIComponent(id)+'/reports';
export function listVisitReports(id:string,page=1){return apiGet<VisitReports>(visitReportsPath(id)+'?page='+page);}
export function getVisitReport(id:string,reportId:string){return apiGet<{report:VisitReport;organizationId:string}>(visitReportsPath(id)+'/'+encodeURIComponent(reportId));}
export function saveVisitReport(id:string,reportId:string,body:VisitReportInput){return apiPost<{report:VisitReport;organizationId:string}>(visitReportsPath(id),{id:reportId,...body});}
export function completeVisitFromReport(id:string,reportId:string){return apiPost<{visit:NativeCapabilityRecord;organizationId:string}>(visitReportsPath(id)+'/complete',{reportId});}

export type MaintenanceOccurrence={scheduled_for:string;next_due_at:string|null;interval_days:number|null;adopted_legacy:boolean;created_at:string;created_by_actor_id:string;created_by_name?:string;work:Pick<WorkCentreItem,'id'|'title'|'status'|'due_at'|'assigned_actor_id'|'completed_at'>&{assigned_name?:string|null}};
export type MaintenanceWorkHistory={plan:{id:string;title:string;status:string;owner_id:string|null;due_at:string|null;recurrence:{intervalDays?:number}|null};occurrences:MaintenanceOccurrence[];currentOccurrence:MaintenanceOccurrence|null;page:number;total:number;canSchedule:boolean;setupRequired:'PLAN_NOT_ACTIVE'|'DATE_REQUIRED'|'RECURRENCE_INVALID'|'WORK_EXECUTION_REQUIRED'|'ASSIGN_PERMISSION_REQUIRED'|'SITE_UNAVAILABLE'|'EQUIPMENT_CHANGED'|'CUSTOMER_UNAVAILABLE'|'OWNER_UNAVAILABLE'|null;organizationId:string};
export function listMaintenanceWork(id:string,page=1){return apiGet<MaintenanceWorkHistory>('/capability-operations/maintenance/'+encodeURIComponent(id)+'/work-occurrences?page='+page);}

export type MaintenanceScheduleReceipt={work:WorkCentreItem;maintenancePlan:NativeCapabilityRecord;occurrence:Omit<MaintenanceOccurrence,'work'>&{work_item_id:string};created:boolean};

export type WorkspaceSearchRecord = {
  id:string;
  kind:'customer'|'site'|'asset'|'payment'|'alert'|'activity'|'record';
  title:string;
  detail:string;
  href:string;
  status?:string;
  occurredAt?:string;
};
export function searchWorkspace(query:string) {
  return apiGet<{results:WorkspaceSearchRecord[];partial:boolean}>('/workspace/search?'+new URLSearchParams({q:query}).toString());
}

// Customer notices: payment reminders and warranty messages by SMS or WhatsApp.
// The server writes the text from the record; the app only chooses the channel.
export type CustomerNoticePurpose = 'COLLECTION_PAYMENT_REMINDER'|'WARRANTY_CLAIM_UPDATE'|'WARRANTY_COVERAGE_EXPIRY'|'PAYGO_PAYMENT_RECEIVED'|'INSTALLATION_STATUS_UPDATE'|'COMMISSIONING_STATUS_UPDATE'|'SERVICE_VISIT_STATUS_UPDATE';
export type CustomerNoticeChannel = 'SMS'|'WHATSAPP';
export type CustomerNoticeChannelState = { channel: CustomerNoticeChannel; available: boolean; reason: string|null; mode?: 'SMS'|'WHATSAPP_TEXT'|'WHATSAPP_TEMPLATE'; environment?: 'sandbox'|'live'; template?: { name: string; language: string }|null; recipientPhone?:string };
export type CustomerNoticeOptions = {
  purpose: CustomerNoticePurpose; sourceId: string; version:string;organizationId:string;canShareStatus?:boolean;hasStatusLink?:boolean;
  customer: { id: string; name: string; phone: string|null; operator: 'MTN'|'AIRTEL'|'ZAMTEL'|null };
  text: string; channels: CustomerNoticeChannelState[];
  optOuts: Array<{ id: string; channel: 'SMS'|'WHATSAPP'|'ALL'; reason: string|null; recorded_at: string }>;
  withinHours: boolean;
  /** Free path: the staff member sends it from their own phone. */
  fromPhone?: { available: boolean; reason: string|null; whatsappUrl: string|null; smsUrl: string|null };
};
export type CustomerNoticeSendResult = { message?: { id: string; channel: string; delivery_status: string; provider_message_id: string|null; occurred_at: string }; providerAccepted?: boolean; alreadySubmitted?: boolean; outcomeUnknown?: boolean; environment?: 'sandbox'|'live'|null; code?: string; error?: string };
export async function getCustomerNoticeOptions(purpose: CustomerNoticePurpose, sourceId: string,scope?:import('./api').ApiWriteScope) {
  return apiGet<CustomerNoticeOptions>('/customer-messages/options?purpose=' + encodeURIComponent(purpose) + '&sourceId=' + encodeURIComponent(sourceId),scope);
}
export async function sendCustomerNotice(body: { purpose: CustomerNoticePurpose; sourceId: string; channel: CustomerNoticeChannel; idempotencyKey: string;expectedVersion:string;includeStatusLink?:boolean },scope?:import('./api').ApiWriteScope) {
  return apiPost<CustomerNoticeSendResult>('/customer-messages/send', body,scope);
}
export async function recordCustomerNoticeSentFromPhone(body: { purpose: CustomerNoticePurpose; sourceId: string; channel: CustomerNoticeChannel; idempotencyKey: string;expectedVersion:string },scope?:import('./api').ApiWriteScope) {
  return apiPost<{ message?: { id: string }; alreadySubmitted?: boolean; sentFromPhone?: boolean }>('/customer-messages/sent-from-phone', body,scope);
}
export async function revokeCustomerStatusLinks(body:{purpose:CustomerNoticePurpose;sourceId:string},scope?:import('./api').ApiWriteScope){return apiPost<{revoked:number}>('/customer-messages/status-links/revoke',body,scope);}
export async function recordCustomerMessageOptOut(body: { customerId: string; channel: 'SMS'|'WHATSAPP'|'ALL'; reason?: string },scope?:import('./api').ApiWriteScope) {
  return apiPost<{ optOut?: { id: string }; alreadyRecorded?: boolean }>('/customer-messages/opt-outs', body,scope);
}
// Stock (migration 238): products, locations, levels, serial-numbered units and movements.
export type StockMovementType = 'RECEIVE'|'TRANSFER'|'ISSUE'|'RETURN'|'ADJUST_IN'|'ADJUST_OUT'|'WRITE_OFF';
export type StockProduct = { id:string; sku:string; name:string; category:string|null; unit:string; tracks_serials:boolean; reorder_level:number|string; unit_cost:number|string|null; sale_price:number|string|null; currency:string; status:'ACTIVE'|'ARCHIVED'; onHand:number; sold?:number; hasStockLedger?:boolean; levels:{locationId:string;quantity:number}[]; low:boolean };
export type StockLocation = { id:string; name:string; location_type:string; site_id:string|null; status:'ACTIVE'|'ARCHIVED' };
export type StockMovement = { id:string; product_id:string; movement_type:StockMovementType; quantity:number|string; from_location_id:string|null; to_location_id:string|null; serial_numbers:string[]; unit_condition:'GOOD'|'FAULTY'|null; reference_type:string|null; reference_id:string|null; reference_text:string|null; customer_id:string|null; site_id:string|null; note:string|null; recorded_by_actor_id:string; created_at:string };
export type StockUnit = { id:string; product_id:string; serial_number:string; status:string; location_id:string|null; asset_id:string|null; last_movement_id:string; updated_at:string };
export async function getStockSummary(search = '') {
  return apiGet<{ products: StockProduct[]; locations: StockLocation[]; faulty?: {productId:string;locationId:string;quantity:number}[]; lowStock: number; canWrite: boolean }>('/stock/summary' + (search.trim() ? '?search=' + encodeURIComponent(search.trim()) : ''));
}
export async function listStockMovements(productId?: string) {
  return apiGet<{ movements: StockMovement[] }>('/stock/movements' + (productId ? '?productId=' + encodeURIComponent(productId) : ''));
}
export async function findStockUnits(serial: string) {
  return apiGet<{ units: StockUnit[] }>('/stock/units?serial=' + encodeURIComponent(serial));
}
export async function createStockProduct(body: { sku:string; name:string; category?:string|null; unit?:string; tracksSerials?:boolean; reorderLevel?:number; unitCost?:number|null; salePrice?:number|null }) {
  return apiPost<{ product: StockProduct }>('/stock/products', body);
}
export async function updateStockProduct(productId: string, body: Partial<{ name:string; category:string|null; unit:string; reorderLevel:number; unitCost:number|null; salePrice:number|null; status:'ACTIVE'|'ARCHIVED' }>) {
  return apiPatch<{ product: StockProduct }>('/stock/products/' + encodeURIComponent(productId), body);
}
export async function createStockLocation(body: { name:string; locationType:string; siteId?:string|null }) {
  return apiPost<{ location: StockLocation }>('/stock/locations', body);
}
export type VisitStockPart = { productId:string; productName:string; tracksSerials:boolean; quantity:number; serialNumber:string|null; locationId:string|null; replacesSerial:string|null };
export type VisitStockParts = { visitId:string; title:string; siteId:string|null; supportCaseId:string|null; warrantyClaimId:string|null; parts:VisitStockPart[] };
export async function getVisitStockParts(visitId:string) { return apiGet<{ visit: VisitStockParts | null }>('/stock/visit-parts/' + encodeURIComponent(visitId)); }
export async function recordStockMovement(body: { id:string; productId:string; movementType:StockMovementType; quantity:number; fromLocationId?:string; toLocationId?:string; serialNumbers?:string[]; condition?:'GOOD'|'FAULTY'; referenceType?:string; referenceId?:string; referenceText?:string; installAtSiteId?:string; note?:string }) {
  return apiPost<{ movement: StockMovement }>('/stock/movements', body);
}

// Pay-as-you-go accounts (migration 239).
export type PaygoPlan = { id:string; name:string; product_id:string|null; deposit_amount:number|string; deposit_days:number; daily_rate:number|string; full_price:number|string; currency:string; status:'ACTIVE'|'ARCHIVED' };
export type PaygoAccount = { id:string; account_number:string; customer_id:string; site_id:string|null; asset_id:string|null; plan_id:string; status:'AWAITING_DEPOSIT'|'ACTIVE'|'PAID_OFF'|'REPOSSESSED'|'CANCELLED'; deposit_amount:number|string; deposit_days:number; daily_rate:number|string; full_price:number|string; currency:string; amount_paid:number|string; paid_until:string|null; activated_at:string|null; paid_off_at:string|null; last_payment_at:string|null; closed_reason:string|null; created_at:string; updated_at:string; customer?:{id:string;name:string;phone:string|null}|null; outOfCredit:boolean; daysLeft:number|null };
export type PaygoPayment = { id:string; amount:number|string; currency:string; received_at:string; payment_reference:string|null; payment_check_id:string|null; days_bought:number|string; paid_until_after:string|null; status_after:string; created_at:string };
export type PaygoToken = { id:string; payment_id:string|null; token_hint:string; days:number|null; delivered_via:string; delivery_status:string; note:string|null; created_at:string };
export type PaygoAccountDetail = { account: PaygoAccount; payments: PaygoPayment[]; tokens: PaygoToken[] };
export async function getPaygoSummary(options: { filter?: string; search?: string } = {}) {
  const query = new URLSearchParams(); if (options.filter) query.set('filter', options.filter); if (options.search?.trim()) query.set('search', options.search.trim());
  return apiGet<{ plans: PaygoPlan[]; accounts: PaygoAccount[]; counts: { active:number; outOfCredit:number; awaitingDeposit:number; paidOff:number }; canWrite: boolean }>('/paygo/summary' + (query.size ? '?' + query.toString() : ''));
}
export async function getPaygoAccount(accountId: string) { return apiGet<PaygoAccountDetail>('/paygo/accounts/' + encodeURIComponent(accountId)); }
export async function createPaygoPlan(body: { name:string; depositAmount:number; depositDays?:number; dailyRate:number; fullPrice:number; productId?:string|null }) { return apiPost<{ plan: PaygoPlan }>('/paygo/plans', body); }
export async function openPaygoAccount(body: { id:string; customerId:string; planId:string; accountNumber?:string; siteId?:string; assetId?:string }) { return apiPost<{ account: PaygoAccount }>('/paygo/accounts', body); }
export async function recordPaygoPayment(accountId: string, body: { id:string; amount:number; reference?:string; receivedAt?:string; paymentCheckId?:string }) { return apiPost<{ payment: PaygoPayment }>('/paygo/accounts/' + encodeURIComponent(accountId) + '/payments', body); }
export async function recordPaygoToken(accountId: string, body: { id:string; tokenHint:string; days?:number; deliveredVia:string; paymentId?:string; note?:string }) { return apiPost<{ token: PaygoToken }>('/paygo/accounts/' + encodeURIComponent(accountId) + '/tokens', body); }
export async function closePaygoAccount(accountId: string, body: { status:'REPOSSESSED'|'CANCELLED'; reason:string }) { return apiPost<{ account: PaygoAccount }>('/paygo/accounts/' + encodeURIComponent(accountId) + '/close', body); }

// Quotes and invoices (migration 240).
export type Quote = { customerReply?:'APPROVED'|'DECLINED'|null; id:string; quote_number:string; customer_id:string|null; prospect_party_id?:string|null; prospectName?:string|null; site_id:string|null; status:'DRAFT'|'SENT'|'ACCEPTED'|'DECLINED'|'EXPIRED'|'CANCELLED'; valid_until:string|null; currency:string; notes:string|null; subtotal:number|string; tax_total:number|string; total:number|string; sent_at:string|null; accepted_at:string|null; accepted_by_name:string|null; acceptance_reference:string|null; closed_reason:string|null; created_at:string; updated_at:string; customerName?:string|null };
export type Invoice = { id:string; invoice_number:string; customer_id:string; site_id:string|null; quote_id:string|null; status:'ISSUED'|'VOID'; issue_date:string; due_date:string; currency:string; notes:string|null; subtotal:number|string; tax_total:number|string; total:number|string; collection_obligation_id:string; void_reason:string|null; created_at:string; updated_at:string; paid:number; credited?:number; outstanding:number; paymentStatus:'UNPAID'|'PART_PAID'|'PAID'|'CREDITED'|'OVERDUE'|'VOID'; collectionStatus:string|null; customerName?:string|null };
export type SalesLine = { line_number:number; product_id:string|null; description:string; quantity:number|string; unit_price:number|string; tax_rate:number|string; vat_category?:VatCategory|null; line_subtotal:number|string; line_tax:number|string; quantity_delivered?:number|string; quantity_credited?:number|string; quantity_restocked?:number|string };
export type VatCategory = 'A'|'C3'|'D';
/** VAT today, from the server. Never written into the screen, because the rate changes by law on a given day. */
export type VatToday = { standard:number; choices:Array<{ code:VatCategory; label:string; rate:number }>; products:Record<string,VatCategory> };
export type SalesLineInput = { productId?:string; description:string; quantity:number; unitPrice:number; taxRate:number; vatCategory?:VatCategory };
export async function getSalesSummary() { return apiGet<{ quotes: Quote[]; invoices: Invoice[]; outstanding: number; refundsDue?: {id:string;credit_number:string;invoice_id:string;customer_id:string;refund_due:number|string}[]; canWrite: boolean; vat?: VatToday }>('/sales/summary'); }
export type QuoteEnquiry = {id:string;channel:string;text:string|null;at:string;connectionId?:string|null;contactId?:string|null};
export async function getQuoteEnquiry(messageId:string,recipient:{customerId?:string;prospectId?:string}) { return apiGet<{enquiry:QuoteEnquiry;organizationId:string}>('/sales/quote-enquiry/'+encodeURIComponent(messageId)+'?'+new URLSearchParams(recipient as Record<string,string>).toString()); }
export async function getQuote(quoteId: string) { return apiGet<{ quote: Quote; lines: SalesLine[]; enquiry?:QuoteEnquiry|null }>('/sales/quotes/' + encodeURIComponent(quoteId)); }
export async function getInvoice(invoiceId: string) { return apiGet<{ invoice: Invoice; lines: SalesLine[]; creditNotes?: CreditNote[] }>('/sales/invoices/' + encodeURIComponent(invoiceId)); }
export async function saveQuote(body: { id:string; customerId?:string; prospectPartyId?:string; sourceEnquiryMessageId?:string; siteId?:string; validUntil?:string; notes?:string; lines:SalesLineInput[] }) { return apiPost<{ quote: Quote }>('/sales/quotes', body); }
export async function setQuoteStatus(quoteId: string, body: { status:'SENT'|'DECLINED'|'EXPIRED'|'CANCELLED'|'DRAFT'; reason?:string }) { return apiPost<{ quote: Quote }>('/sales/quotes/' + encodeURIComponent(quoteId) + '/status', body); }
export async function acceptQuote(quoteId: string, body: { invoiceId:string; acceptedByName:string; acceptanceReference?:string; dueDate?:string }) { return apiPost<{ invoice: Invoice }>('/sales/quotes/' + encodeURIComponent(quoteId) + '/accept', body); }
export async function createInvoice(body: { id:string; customerId:string; siteId?:string; dueDate?:string; notes?:string; lines:SalesLineInput[] }) { return apiPost<{ invoice: Invoice }>('/sales/invoices', body); }
export async function voidInvoice(invoiceId: string, body: { reason:string }) { return apiPost<{ invoice: Invoice }>('/sales/invoices/' + encodeURIComponent(invoiceId) + '/void', body); }
export type StockImportResult = { row:number; sku:string; product:'created'|'existing'|'failed'; received?:number; kept?:boolean; error?:string };
export async function importStock(body: { importId:string; rows: Array<Record<string, unknown>> }) { return apiPost<{ results: StockImportResult[]; imported:number; failed:number }>('/stock/import', body); }
export type PaygoImportResult = { row:number; accountNumber:string; status?:string; error?:string };
export async function importPaygoAccounts(body: { importId:string; rows: Array<Record<string, unknown>> }) { return apiPost<{ results: PaygoImportResult[]; imported:number; failed:number }>('/paygo/import', body); }
export async function getPaygoPaymentForCheck(paymentCheckId: string) { return apiGet<{ payment: (PaygoPayment & { account_id:string; accountNumber:string|null }) | null }>('/paygo/payments?paymentCheckId=' + encodeURIComponent(paymentCheckId)); }
export async function listPaygoAccountsForCustomer(customerId: string) { return apiGet<{ accounts: PaygoAccount[] }>('/paygo/summary?customerId=' + encodeURIComponent(customerId)); }

// Buying, counting and after-sales (migration 242).
export type PurchaseOrderLine = { line_number:number; product_id:string; quantity_ordered:number|string; quantity_received:number|string; unit_cost:number|string };
export type MarketPurchaseOutcome = { expectedDeliveryOn:string|null;recordedReceiptOn:string|null;arrivalStatus:'SCOPE_CHANGED'|'NOT_COMPLETE'|'RECEIPT_DATE_UNVERIFIED'|'RECEIPT_RECORDED_ON_TIME'|'RECEIPT_RECORDED_LATE';quotedDeliveredTotal:number|null;currency:string|null;canReadCost:boolean;canRecordCost:boolean;actualCost:{id:string;total:number;currency:string;recordedAt:string;reference:string;evidenceDocumentId:string;variance:number|null;basis:'STAFF_RECORDED_DOCUMENT_EVIDENCE'}|null };
export type PurchaseOrder = { id:string; po_number:string; supplier_party_id:string; supplierName:string|null; status:'DRAFT'|'ORDERED'|'PARTLY_RECEIVED'|'RECEIVED'|'CLOSED'|'CANCELLED'; expected_on:string|null; currency:string; notes:string|null; total:number|string; ordered_at:string|null; closed_reason:string|null; updated_at:string; lines:PurchaseOrderLine[]; marketOutcome?:MarketPurchaseOutcome };
export type StockCountLine = { product_id:string; counted_quantity:number|string|null; counted_serials:string[]|null; system_quantity?:number|string|null; variance?:number|string|null };
export type StockCount = { id:string; count_number:string; location_id:string; status:'OPEN'|'SUBMITTED'|'APPROVED'|'CANCELLED'; note:string|null; mine:boolean; submitted_at:string|null; approved_at:string|null; created_at:string; lines:StockCountLine[] };
export type CreditNote = { id:string; credit_number:string; invoice_id:string; customer_id:string; reason:string; subtotal:number|string; tax_total:number|string; total:number|string; reduced_balance:number|string; refund_due:number|string; refund_status:'NONE'|'DUE'|'PAID'; refund_reference:string|null; refunded_at:string|null; created_at:string };
export async function recordMarketPurchaseCost(orderId:string,body:{id:string;documentId:string;actualTotal:number;currency:string;reference:string;confirmed:true;supersedesId?:string;correctionReason?:string},scope:import('./api').ApiWriteScope){
 return apiPost<{result:unknown}>('/stock/purchase-orders/'+encodeURIComponent(orderId)+'/market-cost',body,scope);
}
export async function listPurchaseOrders() { return apiGet<{ orders: PurchaseOrder[]; canOrder: boolean; canReceive: boolean }>('/stock/purchase-orders'); }
export type MarketPurchaseOffer = { version:string;offerId:string; requestId:string; supplierName:string; supplierEmail:string; requestedModel:string; alternatives:string[]; quantity:number; deliveredTotal:number; unitCost:number; currency:string; deliveryDate:string; validUntil:string|null; destination:string; quotedAt:string; existingOrderId:string|null; quantityEvidence:string; priceEvidence:string; deliveryEvidence:string };
export async function getMarketPurchaseOffer(offerId:string,scope?:import('./api').ApiWriteScope) {return apiGet<{offer:MarketPurchaseOffer;organizationId:string}>('/stock/market-offers/'+encodeURIComponent(offerId),scope);}
export async function prepareMarketPurchaseOffer(offerId:string,body:{id:string;supplierId:string;productId:string;confirmed:true;expectedVersion:string},scope?:import('./api').ApiWriteScope) {return apiPost<{result:PurchaseOrder}>('/stock/market-offers/'+encodeURIComponent(offerId)+'/purchase-order',body,scope);}
export async function savePurchaseOrder(body: { id:string; supplierId:string; expectedOn?:string; notes?:string; lines:{productId:string;quantity:number;unitCost:number}[] }) { return apiPost<{ result: PurchaseOrder }>('/stock/purchase-orders', body); }
export async function setPurchaseOrderStatus(orderId: string, body: { status:'ORDERED'|'DRAFT'|'CANCELLED'|'CLOSED'; reason?:string }) { return apiPost<{ result: PurchaseOrder }>('/stock/purchase-orders/' + encodeURIComponent(orderId) + '/status', body); }
export async function receivePurchaseOrder(orderId: string, body: { id:string; locationId:string; supplierReference?:string; lines:{lineNumber:number;quantity:number;serialNumbers?:string[]}[] }) { return apiPost<{ result: PurchaseOrder }>('/stock/purchase-orders/' + encodeURIComponent(orderId) + '/receipts', body); }
export async function listStockCounts() { return apiGet<{ counts: StockCount[] }>('/stock/counts'); }
export async function startStockCount(body: { id:string; locationId:string; note?:string }) { return apiPost<{ result: StockCount }>('/stock/counts', body); }
export async function recordStockCountLine(countId: string, body: { productId:string; countedQuantity?:number; serialNumbers?:string[] }) { return apiPost<{ result: null }>('/stock/counts/' + encodeURIComponent(countId) + '/lines', body); }
export async function changeStockCount(countId: string, action: 'submit'|'approve'|'cancel') { return apiPost<{ result: StockCount }>('/stock/counts/' + encodeURIComponent(countId) + '/' + action, {}); }
export async function recordFaultyOutcome(body: { id:string; productId:string; locationId:string; quantity?:number; serialNumbers?:string[]; outcome:'REPAIRED'|'RETURNED_TO_SUPPLIER'|'SCRAPPED'; supplierId?:string; note?:string }) { return apiPost<{ result: unknown }>('/stock/faulty', body); }
export async function swapStockUnit(body: { id:string; productId:string; faultySerial:string; replacementSerial:string; fromLocationId:string; returnLocationId:string; warrantyClaimId?:string; supportCaseId?:string }) { return apiPost<{ result: { replacementAssetId:string | null } }>('/stock/swaps', body); }
export async function deliverInvoice(invoiceId: string, body: { id:string; locationId:string; installAtSiteId?:string; lines:{lineNumber:number;quantity:number;serialNumbers?:string[]}[] }) { return apiPost<{ invoice: Invoice }>('/sales/invoices/' + encodeURIComponent(invoiceId) + '/deliveries', body); }
export async function createCreditNote(invoiceId: string, body: { id:string; reason:string; restockLocationId?:string; condition?:'GOOD'|'FAULTY'; lines:{lineNumber:number;quantity:number;serialNumbers?:string[]}[] }) { return apiPost<{ creditNote: CreditNote }>('/sales/invoices/' + encodeURIComponent(invoiceId) + '/credit-notes', body); }
export async function recordCreditRefund(creditId: string, body: { reference:string }) { return apiPost<{ creditNote: CreditNote }>('/sales/credit-notes/' + encodeURIComponent(creditId) + '/refund', body); }


// Connected apps (MCP): another app's tools, used by people on Home and by Ellie.
export type ConnectedAppTool = { name: string; title: string | null; description: string | null; inputSchema: { type?: string; properties?: Record<string, { type?: string; description?: string; enum?: unknown[] }>; required?: string[] }; readsOnly: boolean; enabled: boolean };
export type ConnectedApp = { id: string; name: string; status: 'ACTIVE' | 'ERROR'; lastCheckedAt: string | null; lastError: string | null; url?: string; authHeader?: string | null; hasKey?: boolean; tools: ConnectedAppTool[] };
export async function listConnectedApps() { return apiGet<{ apps: ConnectedApp[]; canManage: boolean }>('/integrations/connected-apps'); }
export async function addConnectedApp(body: { name: string; url: string; authHeader?: string; key?: string }) { return apiPost<{ app: ConnectedApp }>('/integrations/connected-apps', body); }
export async function refreshConnectedApp(id: string) { return apiPost<{ refreshed: boolean }>('/integrations/connected-apps/' + encodeURIComponent(id) + '/refresh', {}); }
export async function setConnectedAppTool(id: string, tool: string, enabled: boolean) { return apiPatch<{ tool: { name: string; enabled: boolean } }>('/integrations/connected-apps/' + encodeURIComponent(id) + '/tools/' + encodeURIComponent(tool), { enabled }); }
export async function removeConnectedApp(id: string) { return apiDelete<{ removed: boolean }>('/integrations/connected-apps/' + encodeURIComponent(id)); }
export async function runConnectedAppTool(id: string, tool: string, input: Record<string, unknown>, confirmed = false, attempt?:{id:string;scope:import('./api').ApiWriteScope}) {
  return apiPost<{ ok: boolean; text: string; app: string; status?:'SUCCEEDED'|'FAILED'|'UNKNOWN';runId?:string;alreadySubmitted?:boolean }>('/integrations/connected-apps/' + encodeURIComponent(id) + '/tools/' + encodeURIComponent(tool) + '/run', { input, confirmed, ...(attempt?{requestId:attempt.id}:{}) },attempt?.scope);
}
