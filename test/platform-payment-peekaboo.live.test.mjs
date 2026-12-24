import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';
import { openNativeSupportBrowser } from './helpers/native-support-browser.mjs';

const protectedCandidate = process.env.CI_JOB_NAME === 'authenticated-candidate-gates' &&
  process.env.CI_COMMIT_BRANCH === 'main' && process.env.CI_COMMIT_REF_PROTECTED === 'true' &&
  process.env.REQUIRE_PARTY_RELATIONSHIP_TESTS === 'true';

test('signed-in Peekaboo: no-token case, statement replay and reversal, real quote stock holds', {
  skip: !protectedCandidate, timeout: 600_000,
}, async t => {
  const origin = 'https://nbtsjtemfvnrnohmbzie.supabase.co';
  const local = 'http://127.0.0.1:4173';
  const url = process.env.SUPABASE_TEST_URL, anon = process.env.SUPABASE_TEST_ANON_KEY;
  assert.equal(url, origin);
  // The candidate job passes only the URL and keys to this suite; the URL above pins the project.
  if (process.env.SUPABASE_TEST_PROJECT_REF) assert.equal(process.env.SUPABASE_TEST_PROJECT_REF, 'nbtsjtemfvnrnohmbzie');
  assert.equal(process.env.ONBOARDING_TEST_API_URL, local);
  const admin = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const session = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const id = randomUUID(), label = 'CI Synthetic Platform Payments ' + id;
  const identity = { email: 'enerlectra-payment-ci-' + id + '@example.invalid', password: 'CI!SyntheticAa9-' + id };
  let org, userId, browser;
  const ok = async q => { const r = await q; assert.ifError(r.error); return r.data; };
  async function req(path, method = 'GET', data, statuses = [200]) {
    const response = await fetch(local + '/api' + path, { method, headers: {
      Authorization: 'Bearer ' + identity.token, 'Content-Type': 'application/json',
      ...(org ? { 'X-Organization-ID': org } : {}),
    }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const body = await response.json();
    assert.ok(statuses.includes(response.status), method + ' ' + path + ': HTTP ' + response.status + ' ' + (body.code ?? ''));
    return body;
  }
  try {
    for (const [table, columns] of [['payment_reconciliation_cases','id,merchant_account_reference,service_delivery_status'],['quote_stock_holds','id,invalidated_at']]) {
      await ok(admin.from(table).select(columns).limit(0));
    }
    const { user } = await ok(admin.auth.admin.createUser({ ...identity, email_confirm: true }));
    userId = user.id;
    const signed = await ok(session.auth.signInWithPassword(identity));
    identity.token = signed.session.access_token;
    org = (await req('/onboarding/organizations','POST',{name:label,intent:'OWNER'},[201])).organization.id;
    const enabled = new Set(['CUSTOMER_MANAGEMENT','CUSTOMER_SUPPORT','PAYMENT_RECONCILIATION','COLLECTIONS','SALES','STOCK']);
    await req('/organization/context','PUT',{profileName:'CI synthetic payment job',profileConfiguration:{},
      capabilities:ORGANIZATION_CAPABILITY_KEYS.map(key=>({key,status:enabled.has(key)?'ENABLED':'DISABLED',configuration:{}}))});
    const {customer} = await req('/resources/customers','POST',{name:'Synthetic payment customer'},[201]);
    const {record: support} = await req('/capability-operations/CUSTOMER_SUPPORT/records','POST',{title:'CI paid but no token',category:'SERVICE',customerId:customer.id},[201]);
    const {obligation} = await req('/collections/obligations','POST',{customerId:customer.id,description:'Synthetic amount owed',amountDue:100,currency:'ZMW',dueAt:new Date(Date.now()+86400000).toISOString()},[201]);
    browser=await openNativeSupportBrowser({backend:local,organizationId:org,caseId:support.id,url,anon});
    const page=await browser.openWorkspace(identity);
    const location=new URL(page.url()).origin+'/workspace/capabilities/';
    const supportUrl=location+'CUSTOMER_SUPPORT?recordId='+support.id, recon=location+'PAYMENT_RECONCILIATION';
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'share', {value: async payload => { window.ciReceipt=payload.text; }});
    });
    await page.goto(supportUrl);
    const panel=page.getByRole('region',{name:'Payment and token evidence'});
    await panel.getByRole('button',{name:'Record a payment',exact:true}).click();
    await panel.getByLabel('Pays towards').selectOption(obligation.id);
    await panel.getByLabel('Amount',{exact:true}).fill('25.50');
    await panel.getByLabel('Date and time paid').fill('2026-12-21T09:00');
    await panel.getByLabel('Provider',{exact:true}).fill('CI Synthetic Provider');
    await panel.getByLabel('Merchant account reference').fill('ci-till');
    await panel.getByLabel('Payment reference',{exact:true}).fill('CI-PAY-'+id);
    await panel.getByRole('button',{name:'Save payment record'}).click();
    await panel.getByText('ZMW 25.50',{exact:true}).waitFor();
    await panel.getByText('Token or credit: Not recorded').waitFor();
    await panel.getByRole('button',{name:'Prepare payment acknowledgement'}).click();
    await panel.getByText('No single WhatsApp chat is linked to this customer',{exact:false}).waitFor();
    await panel.getByRole('button',{name:'Share from this phone instead (not tracked)'}).click();
    await panel.getByText(/Receipt shared from a staff phone/).waitFor();
    const receipt=await page.evaluate(()=>window.ciReceipt);
    assert.match(receipt,/Recorded by staff/); assert.match(receipt,/Not a tax invoice/); assert.ok(receipt.includes(label));
    const evidence=()=>req('/capability-operations/customer-support/records/'+support.id+'/payments');
    const ledger=async()=> await ok(admin.from('collection_obligations').select('amount_allocated').eq('organization_id',org).eq('id',obligation.id).single());
    const [payment]= (await evidence()).records;
    assert.equal((await ledger()).amount_allocated,0);
    assert.equal(payment.tokenStatus,'NOT_TRACKED','Recording a payment alone must not assert a token state');
    const focus=recon+'?recordId='+payment.id;
    const reconPayment='/capability-operations/payment-reconciliation/records/'+payment.id;
    const tokenPath='/capability-operations/customer-support/records/'+support.id+'/payments/'+payment.id+'/token-pending';
    const wroteToken=page.waitForResponse(response=>new URL(response.url()).pathname==='/api'+tokenPath&&response.request().method()==='POST');
    await panel.getByRole('button',{name:'Mark token as pending'}).click();
    const savedToken=await wroteToken;
    assert.equal(savedToken.status(),200);
    const replay=savedToken.request().postDataJSON();
    assert.equal((await req(tokenPath,'POST',replay)).idempotent,true);
    await req(tokenPath,'POST',{...replay,requestId:randomUUID()},[409]);
    assert.equal((await evidence()).records[0].tokenStatus,'PENDING');
    async function upload(status, till, expected) {
      await page.goto(recon);
      await page.getByText('Import a settlement statement',{exact:true}).first().click();
      const csv='provider_transaction_reference,transaction_amount,currency,provider_key,merchant_reference,transaction_status\n'+
        ['CI-PAY-'+id,'25.50','ZMW','CI Synthetic Provider',till,status].join(',');
      await page.getByLabel('CSV statement').setInputFiles({name:'synthetic-'+status+'.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
      await page.getByRole('button',{name:'Import statement',exact:true}).click();
      await page.getByText(expected,{exact:false}).first().waitFor();
    }
    await upload('CONFIRMED','different-till','1 rows need attention');
    assert.equal((await evidence()).records[0].paymentStatus,null);
    await upload('CONFIRMED','ci-till','1 verified');
    await upload('CONFIRMED','ci-till','1 duplicate rows skipped');
    assert.equal((await ledger()).amount_allocated,0);
    await page.goto(focus);
    await page.getByRole('button',{name:'Apply payment to amount owed'}).click();
    await page.getByText(/74.50 still owed/).first().waitFor();
    await req(reconPayment+'/apply','POST',{});
    assert.equal((await ledger()).amount_allocated,25.5);
    await upload('REVERSED','ci-till','1 reversals');
    assert.equal((await ledger()).amount_allocated,25.5);
    await page.goto(focus);
    await page.getByLabel('Reason for correcting the balance').fill('Synthetic statement confirms reversal');
    await page.getByRole('button',{name:'Apply reversal to balance'}).click();
    await page.getByText(/100.00 still owed/).first().waitFor();
    await req(reconPayment+'/reverse-allocation','POST',{note:'Synthetic statement confirms reversal'});
    await page.goto(supportUrl);
    await panel.getByText(/Reversal reported/).waitFor();
    await panel.getByText('Token or credit: Pending').waitFor();
    const final=(await evidence()).records;
    assert.equal(final.length,1); assert.equal(final[0].id,payment.id);
    assert.equal(final[0].paymentStatus,'REVERSED'); assert.equal(final[0].tokenStatus,'PENDING');
    assert.equal(final[0].corrected,true); assert.equal((await ledger()).amount_allocated,0);
    const allocations=await ok(admin.from('collection_allocations').select('id,amount,reversed_at').eq('organization_id',org).eq('obligation_id',obligation.id));
    assert.equal(allocations.length,1); assert.equal(allocations[0].amount,25.5); assert.ok(allocations[0].reversed_at);
    const history=(await req('/capability-operations/payment-reconciliation/imports')).imports;
    assert.equal(history.length,2,'Confirmation and reversal both persist; duplicate and review did not apply funds');
    const outbound=await admin.from('communication_messages').select('id',{head:true,count:'exact'}).eq('organization_id',org).eq('direction','OUTBOUND');
    assert.ifError(outbound.error); assert.equal(outbound.count,0);
    t.diagnostic('Payment acknowledgement stayed in a browser sink; verified and reversed one actual Peekaboo allocation; token stayed pending.');

    const {location: warehouse}=await req('/stock/locations','POST',{name:'CI warehouse'},[201]);
    async function product(sku,reorderLevel=0) {return (await req('/stock/products','POST',{sku,name:'CI '+sku,reorderLevel,unit:'each',salePrice:50},[201])).product;}
    const inverter=await product('INVERTER',7), empty=await product('EMPTY'), unknown=await product('UNKNOWN');
    // Stock that leaves the warehouse must say who it is for, so the issue names the test customer.
    async function move(productId,movementType,quantity,locationField){
      const reference=movementType==='ISSUE'?{referenceType:'CUSTOMER',referenceId:customer.id}:{};
      return req('/stock/movements','POST',{id:randomUUID(),productId,movementType,quantity,[locationField]:warehouse.id,...reference},[201]);
    }
    await move(inverter.id,'RECEIVE',6,'toLocationId');
    await move(empty.id,'RECEIVE',1,'toLocationId');
    await move(empty.id,'ISSUE',1,'fromLocationId');
    const quoteId=randomUUID();
    await req('/sales/quotes','POST',{id:quoteId,customerId:customer.id,currency:'ZMW',
      validUntil:new Date(Date.now()+86400000).toISOString().slice(0,10),
      lines:[{productId:inverter.id,description:'Synthetic inverter',quantity:2,unitPrice:50}]},[201]);
    await req('/sales/quotes/'+quoteId+'/status','POST',{status:'SENT'});
    await page.goto(location+'SALES');
    await page.getByRole('button',{name:'New quote',exact:true}).click();
    const field=page.getByLabel('Product',{exact:true});
    await field.selectOption(inverter.id);
    await page.getByText(/6 each on hand · 0 held · 6 available/).waitFor();
    await page.getByText('Stock is low. Confirm what’s available before promising delivery.').waitFor();
    await field.selectOption(empty.id);
    await page.getByText('Out of stock in the ledger.').waitFor();
    await field.selectOption(unknown.id);
    await page.getByText(/Stock is unknown/).waitFor();
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    await page.getByRole('button',{name:'Open',exact:true}).click();
    const holds=page.getByRole('region',{name:'Quote stock holds'});
    await holds.getByLabel('Product to hold').selectOption(inverter.id);
    await holds.getByLabel('Stock location').selectOption(warehouse.id);
    await holds.getByLabel('Quantity to hold').fill('2');
    await holds.getByRole('button',{name:'Hold stock'}).click();
    await holds.getByText(/Held until/).waitFor();
    const levels=()=>req('/stock/quote-availability?products='+inverter.id);
    assert.equal((await levels()).levels[0].available,4);
    const [hold]=(await req('/stock/quote-holds/'+quoteId)).holds;
    assert.equal(hold.quantity,2);
    await req('/stock/quote-holds/'+hold.id+'/release','POST',{reason:'CI synthetic fixture teardown'});
    assert.equal((await levels()).levels[0].available,6);
    t.diagnostic('Quote displayed actual ledger stock, shortage and unknown, then reserved and released native stock.');
  } finally {
    try { await browser?.close(); }
    finally {
      try {
        if (org) {
          const archived=await ok(admin.from('organizations').update({status:'ARCHIVED'}).eq('id',org).eq('name',label).select('id,status').single());
          assert.deepEqual(archived,{id:org,status:'ARCHIVED'});
        }
      } finally {
        await session.auth.signOut({scope:'local'});
        if(userId) await ok(admin.auth.admin.deleteUser(userId));
      }
    }
  }
});
