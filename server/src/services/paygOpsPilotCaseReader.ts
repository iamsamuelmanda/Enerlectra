import type { SupabaseClient } from '@supabase/supabase-js';
import { createPaygOpsEvidenceReader } from './paygOpsEvidenceReader.js';
import { decryptConnectorCredentials } from './integrationCredentialVault.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
type PilotMap = {
  organizationId: string; caseId: string; connectionId:string; contractId: string;
  contractReference: string; nativeContractReference: string; walletOperator: string;
  transactionId: string; receptionFrom: string; receptionTo: string; apiBase: string; expiresAt: string;
};
const strings = ['organizationId','caseId','connectionId','contractId','contractReference','nativeContractReference','walletOperator',
  'transactionId','receptionFrom','receptionTo','apiBase','expiresAt'] as const;
function parseMap(raw: string | undefined, now: number): PilotMap | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const o: unknown = JSON.parse(raw);
    if (!isObject(o) || Object.keys(o).length !== strings.length ||
      strings.some(k => typeof o[k] !== 'string' || !(o[k] as string).length || (o[k] as string).length > 250)) return null;
    const v = o as PilotMap;
    if (![v.organizationId,v.caseId,v.connectionId,v.contractId].every(x => UUID.test(x))) return null;
    if (!v.expiresAt.endsWith('Z') || !(Date.parse(v.expiresAt)>now) || Date.parse(v.expiresAt)-now>7*86_400_000) return null;
    return v;
  } catch { return null; }
}
const due = new Set(['OPEN','UNMATCHED','PARTIALLY_MATCHED','DISPUTED']);

// The native case stays open. Payment records cannot finish a delivery job.
export function paygOpsNextStep(evidence: {
 payment: 'RECORDED'|'NOT_FOUND_IN_VISIBLE_WINDOW'|'AMBIGUOUS'|'UNVERIFIED';
 credit: 'POSTED_LINKED_REPAYMENT'|'UNVERIFIED';
 deviceUnlock: 'UNVERIFIED';
}) {
 if (evidence.payment !== 'RECORDED') return {
  ownerQueue:'PAYMENT_RECONCILIATION', code:'CHECK_PAYMENT_RAIL',
  instruction:'Check the exact operator, reference, amount and currency against the payment rail. A missing PaygOps row does not mean the customer did not pay.',
  resolution:'OPEN',
 } as const;
 if (evidence.credit !== 'POSTED_LINKED_REPAYMENT') return {
  ownerQueue:'PAYMENT_RECONCILIATION',code:'CHECK_CONTRACT_ALLOCATION',
  instruction:'Check whether this payment was allocated to the exact contract. Do not request activation until the current allocation is verified.',
  resolution:'OPEN',
 } as const;
 return {
  ownerQueue:'CUSTOMER_SUPPORT',code:'CONFIRM_POWER_RESTORED',
  instruction:'Confirm the exact device and obtain a device acknowledgement or a direct power-restored confirmation. A generated or sent token does not prove the device unlocked.',
  resolution:'OPEN',
 } as const;
}

export function createPaygOpsPilotCaseReader(db: SupabaseClient, opts: {
  env?: () => { enabled?: string; mapping?: string };
  now?: () => number;
  decrypt?: typeof decryptConnectorCredentials;
  fetch?: typeof fetch;
} = {}) {
 const env = opts.env ?? (() => ({enabled:process.env.PAYGOPS_PILOT_READ_ENABLED,mapping:process.env.PAYGOPS_PILOT_CASE_BINDING}));
 const now = opts.now ?? Date.now;
 const decrypt = opts.decrypt ?? decryptConnectorCredentials;
 return async function inspect(t: {organizationId:string; permissions:readonly string[]; operatingContext:{capabilities:readonly string[]}}, caseId: string, readinessOnly=false) {
  const config = env();
  const pilot = config.enabled === 'true' ? parseMap(config.mapping,now()) : null;
  if (!pilot || pilot.organizationId !== t.organizationId || pilot.caseId !== caseId) return {status:'NOT_AVAILABLE'} as const;
  // Reuse existing native read gates. The tool never acquires an extra role.
  if (!t.operatingContext.capabilities.includes('PAYMENT_RECONCILIATION') || !t.operatingContext.capabilities.includes('CONTRACT_MANAGEMENT')
   || !t.permissions.includes('organization.manage') || !t.permissions.includes('customer.read')) return {status:'DENIED'} as const;
  async function snapshot() {
   const [payment,contract,connection]=await Promise.all([
    db.from('payment_reconciliation_cases').select('id,provider_key,provider_transaction_reference,transaction_amount,currency,status,updated_at')
      .eq('organization_id',t.organizationId).eq('id',caseId).maybeSingle(),
    db.from('contracts').select('id,contract_reference,status,updated_at')
      .eq('organization_id',t.organizationId).eq('id',pilot!.contractId).maybeSingle(),
    db.from('integration_connections').select('id,provider_key,status,access_scopes,credential_ciphertext,updated_at')
      .eq('organization_id',t.organizationId).eq('id',pilot!.connectionId).eq('provider_key','PAYGOPS').maybeSingle(),
   ]);
   if (payment.error || contract.error || connection.error) throw new Error('PAYGOPS_PILOT_READ_UNAVAILABLE');
   const p=payment.data,c=contract.data,b=connection.data;
   if (!p || p.id!==caseId || p.provider_key!=='PAYGOPS' || p.provider_transaction_reference!==pilot!.transactionId
     || !due.has(p.status) || !/^[A-Z]{3}$/.test(p.currency) || !(Number(p.transaction_amount)>0)
     || !c || c.id!==pilot!.contractId || c.status!=='ACTIVE' || c.contract_reference!==pilot!.nativeContractReference
     || !b || b.id!==pilot!.connectionId || b.provider_key!=='PAYGOPS' || b.status!=='ACTIVE' || b.access_scopes?.read!==true
     || b.access_scopes?.execute===true || b.access_scopes?.proposed_write===true || typeof b.credential_ciphertext!=='string') return null;
   return {payment:p,contract:c,connection:b};
  }
  try {
   const before=await snapshot();
   if (!before) return {status:'NOT_AVAILABLE'} as const;
   const creds=decrypt(before.connection.credential_ciphertext);
   // Require an explicitly approved read credential attached to this exact account and instance.
   if (creds.paygops_api_base!==pilot.apiBase || creds.paygops_scope!=='VIEW_PAYMENTS_AND_CLIENTS'
    || typeof creds.paygops_read_token!=='string') return {status:'NOT_AVAILABLE'} as const;
   if(readinessOnly) return {status:'READY'} as const;
   const reader=createPaygOpsEvidenceReader({
    fetch:opts.fetch,approvedApiBases:new Set([pilot.apiBase]),
    async resolveReadBinding(org,conn) {
     if (org!==pilot.organizationId || conn!==pilot.connectionId) return null;
     return {organizationId:org,connectionId:conn,providerKey:'PAYGOPS',apiBase:pilot.apiBase,
      scope:'VIEW_PAYMENTS_AND_CLIENTS',readToken:creds.paygops_read_token as string};
    },
    async canReadLinkedContract(org,conn,reference) {
     if (org!==pilot.organizationId || conn!==pilot.connectionId || reference!==pilot.contractReference) return false;
     const cur=await snapshot();
     return !!cur && cur.contract.updated_at===before.contract.updated_at
       && cur.connection.updated_at===before.connection.updated_at && cur.payment.updated_at===before.payment.updated_at;
    },
   });
   const evidence=await reader(t,{connectionId:pilot.connectionId,transactionId:pilot.transactionId,
     walletOperator:pilot.walletOperator,contractReference:pilot.contractReference,
     receptionFrom:pilot.receptionFrom,receptionTo:pilot.receptionTo});
   const after=await snapshot();
   const latest=env();
   if (!after || after.payment.updated_at!==before.payment.updated_at || after.contract.updated_at!==before.contract.updated_at
     || after.connection.updated_at!==before.connection.updated_at || after.connection.credential_ciphertext!==before.connection.credential_ciphertext
     || latest.enabled!=='true' || latest.mapping!==config.mapping || Date.parse(pilot.expiresAt)<=now()) return {status:'NOT_AVAILABLE'} as const;
   if (evidence.payment==='RECORDED' &&
     (Number(evidence.amount)!==Number(after.payment.transaction_amount) || evidence.currency!==after.payment.currency)) return {status:'MISMATCH'} as const;
   return {status:'READ', caseId, evidence, nextStep:paygOpsNextStep(evidence)} as const;
  } catch {return {status:'UNAVAILABLE'} as const;}
 };
}
