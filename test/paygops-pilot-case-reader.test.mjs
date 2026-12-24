import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPaygOpsPilotCaseReader,paygOpsNextStep} from '../server/src/services/paygOpsPilotCaseReader.ts';
import {readFile} from 'node:fs/promises';

const org='65535e00-0000-4000-8000-000000000001',caseId='65535e00-0000-4000-8000-000000000002',
 contractId='65535e00-0000-4000-8000-000000000003',connectionId='65535e00-0000-4000-8000-000000000004';
const base='https://provider.example/api/v1', now=Date.parse('2026-12-11T00:00:00Z');
const mapping=JSON.stringify({organizationId:org,caseId,contractId,connectionId,contractReference:'PC-1',nativeContractReference:'NC-1',
 walletOperator:'Airtel',transactionId:'TX-1',receptionFrom:'2026-12-10T00:00:00Z',receptionTo:'2026-12-11T00:00:00Z',
 apiBase:base,expiresAt:'2026-12-12T00:00:00Z'});
const tenant={organizationId:org,permissions:['organization.manage','customer.read'],operatingContext:{capabilities:['PAYMENT_RECONCILIATION','CONTRACT_MANAGEMENT']}};
function setup(opts={}){
 const fixtures={
  payment_reconciliation_cases:{id:caseId, provider_key:'PAYGOPS', provider_transaction_reference:'TX-1',
    transaction_amount:'150.00', currency:'ZMW', status:'OPEN', updated_at:'1'},
  contracts:{id:contractId,contract_reference:'NC-1',status:'ACTIVE',updated_at:'1'},
  integration_connections:{id:connectionId,provider_key:'PAYGOPS',status:'ACTIVE',access_scopes:{read:true,proposed_write:false,execute:false},
    credential_ciphertext:'vault-encrypted-test',updated_at:'1'},
 };
 const queries=[],calls=[];
 const db={from(table){const filters={};return {select(){return this;},eq(k,v){filters[k]=v;return this;},async maybeSingle(){
   queries.push({table,filters});assert.equal(filters.organization_id,org);
   const row=fixtures[table];assert.equal(filters.id,row.id);
   return {data:structuredClone(row),error:null};
 }};}};
 const inspect=createPaygOpsPilotCaseReader(db,{
   env:()=>({enabled:opts.enabled??'true',mapping:opts.mapping??mapping}),now:()=>now,
   decrypt(cipher){assert.equal(cipher,'vault-encrypted-test');return {paygops_scope:'VIEW_PAYMENTS_AND_CLIENTS',
     paygops_read_token:'test.payload.signature',paygops_api_base:opts.secretHost??base};},
   async fetch(url,init){calls.push([url.pathname,init.method]);opts.onFetch?.(fixtures);
     if(url.pathname.endsWith('/payments'))return Response.json([{transaction_id:'TX-1',wallet_operator:'Airtel',amount:opts.providerAmount??150,
       currency:'ZMW',reception_datetime:'2026-12-10T06:00:00Z',destinations:[{destination_type:'contract_repayment',
       contract_reference:'PC-1',repayment_id:50,reversed:false}]}]);
     return Response.json([{id:50,contract_reference:'PC-1',amount_paid:150,reversed:false,reconciled_payments:[90]}]);}
 });
 return {inspect,calls,queries,fixtures};
}
test('read the pinned native case and match PaygOps payment vs contract credit without changing case or device',async()=>{
 const h=setup();const r=await h.inspect(tenant,caseId);
 assert.equal(r.status,'READ');assert.equal(r.caseId,caseId);
 assert.equal(r.evidence.payment,'RECORDED');assert.equal(r.evidence.credit,'POSTED_LINKED_REPAYMENT');
 assert.equal(r.evidence.settlement,'UNVERIFIED');assert.equal(r.evidence.deviceUnlock,'UNVERIFIED');
 assert.deepEqual(h.calls,[['/api/v1/payments','GET'],['/api/v1/contract_repayments','GET']]);
 assert.equal(h.fixtures.payment_reconciliation_cases.status,'OPEN');
 assert.doesNotMatch(JSON.stringify(r),/signature|vault-encrypted/);
});
test('default-off, wrong tenant, missing native access and wrong case halt before database or external read',async()=>{
 const off=setup({enabled:'false'});
 assert.equal((await off.inspect(tenant,caseId)).status,'NOT_AVAILABLE');
 const h=setup();
 assert.equal((await h.inspect({...tenant,organizationId:contractId},caseId)).status,'NOT_AVAILABLE');
 assert.equal((await h.inspect(tenant,contractId)).status,'NOT_AVAILABLE');
 assert.equal((await h.inspect({...tenant,permissions:['organization.manage']},caseId)).status,'DENIED');
 assert.deepEqual([...off.calls,...off.queries,...h.calls,...h.queries],[]);
});
test('credential host mismatch, toggled write access or stale native link never call provider',async()=>{
 const h=setup({secretHost:'https://other.example/api/v1'});
 assert.equal((await h.inspect(tenant,caseId)).status,'NOT_AVAILABLE');
 const w=setup();w.fixtures.integration_connections.access_scopes.execute=true;
 assert.equal((await w.inspect(tenant,caseId)).status,'NOT_AVAILABLE');
 const stale=setup();stale.fixtures.contracts.contract_reference='OTHER';
 assert.equal((await stale.inspect(tenant,caseId)).status,'NOT_AVAILABLE');
 assert.deepEqual([...h.calls,...w.calls,...stale.calls],[]);
});
test('amount mismatch and mid-read revocation never deliver evidence',async()=>{
 const h=setup({providerAmount:151});
 assert.deepEqual(await h.inspect(tenant,caseId),{status:'MISMATCH'});
 const revoked=setup({onFetch(f){f.integration_connections.status='REVOKED';}});
 assert.deepEqual(await revoked.inspect(tenant,caseId),{status:'NOT_AVAILABLE'});
 assert.equal(revoked.calls.length,1);
});
test('authenticated native route does not accept provider parameters or write state',async()=>{
 const route=await readFile(new URL('../server/src/routes/capabilityOperations.ts',import.meta.url),'utf8');
 const readiness=route.slice(route.indexOf("router.get('/payment-reconciliation/records/:caseId/paygops-evidence/readiness'"),route.indexOf("router.get('/payment-reconciliation/records/:caseId/paygops-evidence'"));
 assert.match(readiness,/if\(result.status==='UNAVAILABLE'\)return err\(res,503/);
 assert.match(readiness,/return res.json\(\{ready:result.status==='READY'\}\)/);
 const entry=route.slice(route.indexOf("router.get('/payment-reconciliation/records/:caseId/paygops-evidence'"),route.indexOf("router.post('/payment-reconciliation/records/:caseId/reconcile'"));
 assert.match(entry,/await ctx\(req\)/);assert.match(entry,/Object\.keys\(req\.query\)\.length/);
 assert.match(entry,/readPaygOpsPilotCase\(t,req\.params\.caseId\)/);
 assert.match(entry,/Cache-Control','no-store/);assert.doesNotMatch(entry,/req\.body|\.update\(|\.insert\(/);
});

test('next work belongs to the team that can close the actual evidence gap',()=>{
 for(const payment of ['NOT_FOUND_IN_VISIBLE_WINDOW','AMBIGUOUS','UNVERIFIED']){
  const r=paygOpsNextStep({payment,credit:'UNVERIFIED',deviceUnlock:'UNVERIFIED'});
  assert.equal(r.code,'CHECK_PAYMENT_RAIL');assert.equal(r.ownerQueue,'PAYMENT_RECONCILIATION');
 }
 const a=paygOpsNextStep({payment:'RECORDED',credit:'UNVERIFIED',deviceUnlock:'UNVERIFIED'});
 assert.equal(a.code,'CHECK_CONTRACT_ALLOCATION');assert.equal(a.resolution,'OPEN');
 const b=paygOpsNextStep({payment:'RECORDED',credit:'POSTED_LINKED_REPAYMENT',deviceUnlock:'UNVERIFIED'});
 assert.equal(b.code,'CONFIRM_POWER_RESTORED');assert.equal(b.ownerQueue,'CUSTOMER_SUPPORT');assert.equal(b.resolution,'OPEN');
});

test('readiness requires the same native authority and never calls the provider',async()=>{
 const h=setup();
 assert.deepEqual(await h.inspect(tenant,caseId,true),{status:'READY'});
 assert.equal((await h.inspect({...tenant,permissions:['customer.read']},caseId,true)).status,'DENIED');
 const off=setup({enabled:'false'});
 assert.equal((await off.inspect(tenant,caseId,true)).status,'NOT_AVAILABLE');
 assert.deepEqual([...h.calls,...off.calls],[]);
});
test('the native case entry guards readiness, identity and settled/unlocked claims',async()=>{
 const at=path=>readFile(new URL('../client/src/components/'+path,import.meta.url),'utf8');
 const [entry,review,panel]=await Promise.all([at('NativeDomainOperations.tsx'),at('PaymentReconciliationReview.tsx'),at('PaygOpsCaseEvidence.tsx')]);
 assert.match(entry,/paygOpsEligible=\{row\.provider_key==='PAYGOPS'&&permissions\.includes\('organization.manage'\)&&permissions\.includes\('customer.read'\)\}/);
 assert.match(review,/paygOpsEligible&&!locked&&<PaygOpsCaseEvidence key=\{id\} id=\{id\}/);
 assert.match(panel,/apiGet<\{ready:boolean\}>\(base\+'\/readiness',before\)/);
 assert.match(panel,/readiness!=='ready'\|\|busy\|\|getActiveOrganizationId\(\)!==before\.organizationId/);
 assert.match(panel,/result\.caseId!==id\|\|result\.evidence\.source!=='PAYGOPS'\|\|result\.evidence\.organizationId!==before\.organizationId/);
 assert.match(panel,/Settlement and device unlock: Not verified/);
 assert.match(panel,/The case stays open. No work was assigned/);
 assert.doesNotMatch(panel,/apiPost|apiPatch|apiPut|apiDelete/);
});
