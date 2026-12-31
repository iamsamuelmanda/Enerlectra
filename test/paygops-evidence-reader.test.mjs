import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPaygOpsEvidenceReader } from '../server/src/services/paygOpsEvidenceReader.ts';

// Shapes checked against PaygOps Community running locally with practice data, not against a real business.
const tenant = { organizationId:'org-1', permissions:['payment.read'] };
const query = { connectionId:'connection-1', transactionId:'TX-1', walletOperator:'Airtel',
  contractReference:'CON-1', receptionFrom:'2026-12-10T00:00:00Z', receptionTo:'2026-12-11T00:00:00Z' };
const base = 'https://provider.example/api/v1';
const payment = { transaction_id:'TX-1', wallet_operator:'Airtel', reception_datetime:'2026-12-10T06:00:00.123456Z',
  currency:'ZMW', amount:'150.00', wallet_name:'PRIVATE-NOT-MAPPED', wallet_msisdn:'PRIVATE-NOT-MAPPED',
  destinations:[{ destination_type:'contract_repayment', contract_reference:'CON-1', repayment_id:50, reversed:false }] };
const repayment = {id:50, contract_reference:'CON-1', amount_paid:'150.00', reversed:false, reconciled_payments:[90]};
function make(handlers = {}, bindingOverride = {}, linked = true) {
  const calls = [];
  const inspect = createPaygOpsEvidenceReader({
    approvedApiBases:new Set([base]),
    async canReadLinkedContract(organization, connection, contract) {
      assert.equal(organization,tenant.organizationId);
      assert.equal(connection,query.connectionId);
      assert.equal(contract,query.contractReference);
      return linked;
    },
    async resolveReadBinding(organization, connection) {
      assert.equal(organization, tenant.organizationId);
      assert.equal(connection, query.connectionId);
      return { organizationId:organization, connectionId:connection, providerKey:'PAYGOPS', apiBase:base,
        scope:'VIEW_PAYMENTS_AND_CLIENTS', readToken:'test.payload.signature', ...bindingOverride };
    },
    async fetch(url, init) {
      calls.push({url,init});
      assert.equal(init.method,'GET');
      assert.equal(init.redirect,'error');
      assert.equal(url.origin,'https://provider.example');
      assert.equal(url.searchParams.get('include_objects'),'true');
      assert.equal(url.searchParams.get('page_size'),'50');
      const path = url.pathname.split('/').at(-1);
      const payload = handlers[path] ? handlers[path](url) : path === 'payments' ? [payment] : [repayment];
      return payload instanceof Response ? payload : Response.json(payload);
    },
  });
  return { calls, inspect };
}
test('read lists with a tenant-bound token and return independently verified posted credit, never settlement or unlock', async () => {
  const h = make();
  const evidence = await h.inspect(tenant,query);
  assert.equal(evidence.payment,'RECORDED');
  assert.equal(evidence.credit,'POSTED_LINKED_REPAYMENT');
  assert.equal(evidence.settlement,'UNVERIFIED');
  assert.equal(evidence.deviceUnlock,'UNVERIFIED');
  assert.deepEqual(evidence.repaymentIds,[50]);
  assert.equal(h.calls.length,2);
  assert.equal(h.calls[0].url.pathname,'/api/v1/payments');
  assert.equal(h.calls[0].url.searchParams.get('wallet_operator'),'Airtel');
  assert.equal(h.calls[1].url.pathname,'/api/v1/contract_repayments');
  assert.equal(h.calls[1].url.searchParams.get('contract_reference'),'CON-1');
  assert.doesNotMatch(JSON.stringify(evidence),/PRIVATE|signature/);
});
test('payment alone cannot imply credit, including missing repayment, reversed record or another contract', async () => {
  for (const rows of [[], [{...repayment,reversed:true}], [{...repayment,contract_reference:'other'}], [{...repayment,amount_paid:'0.00'}]]) {
    const h = make({contract_repayments:()=>rows});
    const result = await h.inspect(tenant,query);
    assert.equal(result.payment,'RECORDED');
    assert.equal(result.credit,'UNVERIFIED');
  }
  const h = make({}, {}, false);
  assert.equal((await h.inspect(tenant,query)).credit,'UNVERIFIED');
  assert.equal(h.calls.length,1);
});
test('mismatched operator, duplicates, missing currency and inconclusive pagination fail closed', async () => {
  const cases = [
    [[{...payment,wallet_operator:'OTHER'}],'NOT_FOUND_IN_VISIBLE_WINDOW'],
    [[payment,payment],'AMBIGUOUS'],
    [[{...payment,currency:null}],'UNVERIFIED'],
    [Array.from({length:50},()=>payment),'UNVERIFIED'],
  ];
  for (const [rows,expected] of cases) {
    const h=make({payments:()=>rows});
    assert.equal((await h.inspect(tenant,query)).payment,expected);
    assert.ok(h.calls.length <= 4);
  }
});
test('foreign binding, unapproved URL and missing permission stop before any network call', async () => {
  for (const binding of [{organizationId:'other'}, {apiBase:'http://127.0.0.1/api/v1'}, {scope:'WRITE'}]) {
    const h = make({},binding);
    await assert.rejects(h.inspect(tenant,query),/READ_BINDING_REQUIRED/);
    assert.equal(h.calls.length,0);
  }
  const h=make();
  await assert.rejects(h.inspect({...tenant,permissions:[]},query),/READ_DENIED/);
  assert.equal(h.calls.length,0);
});
test('malformed or denied provider response never becomes evidence or leaks response body', async () => {
  for (const payload of [{ rows:[payment] }, new Response('secret-body',{status:403}), new Response('secret-body',{status:302})]) {
    const h = make({payments:()=>payload});
    await assert.rejects(h.inspect(tenant,query),{message:'PAYGOPS_READ_UNAVAILABLE'});
    assert.equal(h.calls.length,1);
  }
});

test('honor actual Community UTC serialization and ignore unscoped timestamps', async () => {
  const h = make();
  assert.equal((await h.inspect(tenant,query)).receivedAt,'2026-12-10T06:00:00.123456Z');
  await assert.rejects(h.inspect(tenant,{...query,receptionFrom:'2026-12-10T00:00:00'}),/INVALID_INQUIRY/);
  await assert.rejects(h.inspect(tenant,{...query,receptionFrom:'2026-11-31T00:00:00Z'}),/INVALID_INQUIRY/);
  const boundary = make({payments:()=>[{...payment,reception_datetime:query.receptionTo}]});
  assert.equal((await boundary.inspect(tenant,query)).payment,'UNVERIFIED');
});
test('repayment service denied does not erase payment received, but credit remains unverified', async () => {
  const h = make({contract_repayments:()=>new Response('provider sensitive details',{status:403})});
  const proof = await h.inspect(tenant,query);
  assert.equal(proof.payment,'RECORDED');
  assert.equal(proof.credit,'UNVERIFIED');
  assert.equal(proof.settlement,'UNVERIFIED');
});
// Copied from PaygOps Community itself (practice data): every part carries all the fields, amounts are numbers.
const part = (repayment_id, more = {}) => ({ repayment_id, lead_id:null, user_id:null, client_id:null, add_on_reference:null, contract_reference:'CON-1', reversed:false, destination_type:'contract_repayment', destination:'CON-1', ...more });
const posted = (id, more = {}) => ({ ...repayment, id, type:id === 1 ? 'Downpayment' : 'Contract Payment', amount_paid:id === 1 ? 50000.0 : 2000.0, reconciled_payments:[id], reversed_by:null, ...more });
const credit = async (destinations, repayments) => (await make({ payments:()=>[{...payment,amount:52000.0,destinations}], contract_repayments:()=>repayments }).inspect(tenant,query));

test('a deposit split into a down payment and time bought is credited only when every part is', async () => {
  const both = await credit([part(1),part(2)],[posted(1),posted(2),posted(3)]);
  assert.equal(both.credit,'POSTED_LINKED_REPAYMENT'); assert.deepEqual(both.repaymentIds,[1,2]);
  for (const [destinations, repayments] of [
    [[part(1),part(2)],[posted(1)]],
    [[part(1),part(2)],[posted(1),posted(2,{reversed:true})]],
    [[part(1),part(2)],[posted(1),posted(1)]],
    [[part(1),part(null)],[posted(1)]],
    [[part(1),part(9,{contract_reference:'CON-2',destination:'CON-2'})],[posted(1)]],
    [[part(null,{lead_id:1,contract_reference:null,destination_type:'lead'})],[]],
    [[],[posted(1)]],
  ]) assert.equal((await credit(destinations,repayments)).credit,'UNVERIFIED');
});
test('a finished reversal is no longer credit, and credit given again afterwards is', async () => {
  const undone = [part(5,{reversed:true}),part(4,{reversed:true})];
  assert.equal((await credit(undone,[posted(1),posted(2)])).credit,'UNVERIFIED');
  assert.deepEqual((await credit([...undone,part(6)],[posted(6)])).repaymentIds,[6]);
});
