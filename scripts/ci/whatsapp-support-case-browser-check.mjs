#!/usr/bin/env node
// A customer's WhatsApp fault, from chat to case to reply, and their sent pin on the Sites form.
// Staff open a case from the chat, reply on WhatsApp from the case (sent and not sent are shown),
// and coming back to the chat takes them to the same case. On Sites, the customer's sent pin
// only fills the form, and the landmark search stays. Synthetic fixtures only; nothing leaves the page.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4191';
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = 'f659a22b-08c1-4ab5-927a-4ac56568786a';
const customerId = 'a3799ff0-49ee-4d0c-884f-0877a4d2bbc5';
const contactId = 'aaaaaaaa-0000-4000-8000-000000000003';
const faultId = 'aaaaaaaa-0000-4000-8000-0000000000f1';
const caseId = '7a44cf17-9b42-4369-9b29-554e984d49c7';
const siteId = '23fa2c4b-826e-45f5-b137-7bfc07bcd3e8';
const user = { id: '79386309-8b53-4718-a16d-56159c57d568', aud: 'authenticated', role: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user };
const permissions = ['organization.read', 'organization.manage','payments.manage', 'communication.read', 'communication.send', 'customer.read', 'customer.write', 'site.read', 'site.write', 'work.read', 'work.execute', 'work.assign', 'situation.read', 'asset.read', 'relationship.read','sales.read','sales.write','stock.read','stock.write','purchasing.read','purchasing.write','observation.read','observation.write'];
const keys = ['CUSTOMER_SUPPORT', 'SITE_MANAGEMENT', 'CUSTOMER_MANAGEMENT', 'FIELD_SERVICE', 'PAYMENT_RECONCILIATION', 'COLLECTIONS','STOCK','SALES'];
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });

try {
  for (const width of [390, 1280]) {
    const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const thread = [
      { id: 'w-loc', channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'location', text_body: null, content: { latitude: -14.4469, longitude: 28.4464, name: 'Kabwe clinic', address: 'Freedom Way' }, delivery_status: 'RECEIVED', occurred_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() },
      { id: faultId, channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'text', text_body: 'The inverter keeps beeping and the lights are off', delivery_status: 'RECEIVED', occurred_at: recent },
    ];
    let caseOpened = false, caseCreates = 0, siteWrites = 0;
    const sends = [], recorded = [], payments = [];
    let shared = '', applications=0, imports=0, reversals=0;
    const productId='aaaaaaaa-0000-4000-8000-000000000090', emptyId='aaaaaaaa-0000-4000-8000-000000000091',unknownId='aaaaaaaa-0000-4000-8000-000000000092';
    const quoteId='aaaaaaaa-0000-4000-8000-000000000093', locationId='aaaaaaaa-0000-4000-8000-000000000094';
    const products=[[productId,'Fixture inverter','INV'],[emptyId,'Fixture batteries','BAT'],[unknownId,'Fixture cable','CBL']].map(([id,name,sku])=>({id,name,sku,unit:'each',status:'ACTIVE',sale_price:200,onHand:id===productId?6:0,low:id===productId,levels:id===productId?[{locationId,quantity:6}]:[]}));
    const quote={id:quoteId,status:'SENT',quote_number:'QT-FIXTURE',customer_id:customerId,total:200,subtotal:200,tax_total:0,currency:'ZMW',updated_at:recent};
    const lines=[{line_number:1,product_id:productId,description:'Fixture inverter',quantity:4,unit_price:200,tax_rate:0,line_subtotal:800,line_tax:0}];
    const holds=[];
    const supplierId='aaaaaaaa-0000-4000-8000-000000000095', purchaseOrders=[];
    const offerId='aaaaaaaa-0000-4000-8000-000000000096';let marketOrder=null;
    const fundingOrderId='aaaaaaaa-0000-4000-8000-000000000098';
    const fundingPack={organizationId:org,checkedAt:recent,quote:{id:quoteId,reference:'QT-FIXTURE',status:'SENT',currency:'ZMW',total:200,acceptedAt:null,acceptanceReference:null},invoices:[],contract:null,terms:[],purchases:[],collections:[],installation:null,commissioning:[],missing:['Quote not accepted; this is planning evidence only.'],canLink:true,candidates:{contracts:[],purchaseOrders:[{id:fundingOrderId,po_number:'PO-FUNDING',status:'DRAFT',currency:'ZMW',total:140}]},linkControls:[]};

    const obligationId='aaaaaaaa-0000-4000-8000-000000000088';
    const balance=()=>100-(applications-reversals)*25.5;
    const caseRecord = () => ({ id: caseId, title: 'The inverter keeps beeping and the lights are off', status: 'OPEN', category: 'Fault', created_at: recent, updated_at: recent, customer_id: customerId, site_id: siteId,
      details: { source: 'WHATSAPP', source_message_id: faultId, reported_text: thread[1].text_body, reported_at: recent, responses: recorded } });
    const caseThread = () => ({ organizationId: org, caseId, available: true, sourceMessageId: faultId, contact: { id: contactId, name: 'Mwila Banda' },
      windowEndsAt: new Date(Date.parse(recent) + 24 * 60 * 60 * 1000).toISOString(), canReply: true,
      messages: thread.filter((m) => m.id !== 'w-loc').map((m) => ({ id: m.id, direction: m.direction, text: m.text_body, location: null, status: m.delivery_status, at: m.occurred_at, original: m.id === faultId })) });
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(({ key, session, org }) => {
      localStorage.setItem(key, JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId', org);
      Object.defineProperty(navigator,'share',{value:async data=>{window.sampleAcknowledgement=data.text;}});
    }, { key: storageKey, session, org });
    await context.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname;
      if (url.origin === authOrigin && p.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.origin !== origin) return route.abort();
      if (!p.startsWith('/api/')) return route.continue();
      if (p === '/api/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: org, name: 'Sunrise Solar', roles: ['OWNER'] }] } });
      if (p === '/api/organization/context') return route.fulfill({ json: { organizationId: org, canManage: true, permissions,
        capabilityActivation: keys.map((key) => ({ key, state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [], explanation: 'Fixture' })),
        operatingContext: { profileName: 'Service', capabilities: keys, capabilityConfiguration: {}, capabilityStatuses: Object.fromEntries(keys.map((key) => [key, 'ENABLED'])), policies: {} } } });
      if (p === '/api/workspace/capabilities') return route.fulfill({ json: { organizationId: org, capabilities: [], registry: { entries: keys.map((key) => ({ key, label: key, kind: 'NATIVE', enabled: true, authorized: true, readiness: 'AVAILABLE' })), connectionsVisible: true, connections: [] } } });
      if(p==='/api/sales/summary')return route.fulfill({json:{quotes:[quote],invoices:[],outstanding:0,canWrite:true, vat: { standard: 16, products: {}, choices: [{ code: 'A', label: 'Standard VAT, 16%', rate: 16 }, { code: 'C3', label: 'Zero-rated, 0%', rate: 0 }, { code: 'D', label: 'Exempt, no VAT', rate: 0 }] }}});
      if(p==='/api/sales/quotes/'+quoteId)return route.fulfill({json:{quote,lines}});
      if(p==='/api/sales/quotes/'+quoteId+'/funding-evidence')return route.fulfill({json:fundingPack});
      if(p==='/api/sales/quotes/'+quoteId+'/funding-evidence/links'){
        const body=req.postDataJSON();assert.equal(body.kind,'PURCHASE_ORDER');assert.equal(body.targetId,fundingOrderId);assert.equal(body.confirmed,true);
        if(body.removeReason){assert.equal(body.id,fundingPack.linkControls[0].id);fundingPack.purchases=[];fundingPack.linkControls=[];fundingPack.candidates.purchaseOrders=[{id:fundingOrderId,po_number:'PO-FUNDING',status:'DRAFT',currency:'ZMW',total:140}];}
        else{fundingPack.purchases=[{id:fundingOrderId,reference:'PO-FUNDING',status:'DRAFT',currency:'ZMW',orderedTotal:140,expectedDeliveryOn:null,receiptRecords:[],actualLandedCost:null,linkId:body.id}];fundingPack.linkControls=[{id:body.id,kind:'PURCHASE_ORDER',targetId:fundingOrderId}];fundingPack.candidates.purchaseOrders=[];}
        return route.fulfill({json:{organizationId:org,linkId:body.id}});
      }

      if(p==='/api/stock/summary')return route.fulfill({json:{products,locations:[{id:locationId,name:'Fixture warehouse',status:'ACTIVE'}],faulty:[],canWrite:true}});
      if(p==='/api/stock/movements')return route.fulfill({json:{movements:[]}});
      if(p==='/api/stock/counts')return route.fulfill({json:{counts:[]}});
      if(p==='/api/resources/parties')return route.fulfill({json:{organizationId:org,parties:[{id:supplierId,display_name:'Fixture supplier',email:'supplier@example.test',party_kind:'ORGANIZATION'}]}});
      if(p==='/api/stock/market-offers/'+offerId&&req.method()==='GET')return route.fulfill({json:{organizationId:org,offer:{version:'a'.repeat(32),offerId,requestId:quoteId,supplierName:'Fixture supplier',supplierEmail:'supplier@example.test',requestedModel:'Fixture inverter',alternatives:[],quantity:2,deliveredTotal:500,unitCost:250,currency:'ZMW',deliveryDate:'2027-01-10',validUntil:'2027-01-04',destination:'Kabwe, Zambia',quotedAt:recent,existingOrderId:marketOrder?.id??null,quantityEvidence:'Two in stock',priceEvidence:'Delivered total K500',deliveryEvidence:'Delivery by 10 Jan 2027'}}});
      if(p==='/api/stock/market-offers/'+offerId+'/purchase-order'){
        const body=req.postDataJSON();assert.equal(marketOrder,null);assert.equal(body.supplierId,supplierId);assert.equal(body.productId,productId);assert.equal(body.confirmed,true);assert.equal(body.expectedVersion,'a'.repeat(32));
        assert.deepEqual(Object.keys(body).sort(),['confirmed','expectedVersion','id','productId','supplierId']);
        marketOrder={id:body.id,po_number:'PO-MARKET',supplier_party_id:supplierId,supplierName:'Fixture supplier',status:'DRAFT',currency:'ZMW',expected_on:'2027-01-10',notes:'Prepared from Market supplier offer '+offerId,total:500,lines:[{line_number:1,product_id:productId,quantity_ordered:2,quantity_received:0,unit_cost:250}]};
        purchaseOrders.push(marketOrder);return route.fulfill({json:{result:marketOrder}});
      }
      if(p==='/api/evidence/documents')return route.fulfill({json:{organizationId:org,documents:[{id:quoteId,original_filename:'Actual freight and supplier invoice.pdf',status:'STORED',uploaded_at:recent,sha256:'a'.repeat(64)}]}});
      if(marketOrder&&p==='/api/stock/purchase-orders/'+marketOrder.id+'/market-cost'){
        const body=req.postDataJSON();assert.equal(body.documentId,quoteId);assert.equal(body.actualTotal,470);assert.equal(body.currency,'ZMW');assert.equal(body.confirmed,true);assert.equal(body.reference,'INV-42');
        marketOrder.marketOutcome.actualCost={id:body.id,total:470,currency:'ZMW',recordedAt:recent,reference:body.reference,evidenceDocumentId:quoteId,variance:-30,basis:'STAFF_RECORDED_DOCUMENT_EVIDENCE'};
        return route.fulfill({json:{result:{id:body.id}}});
      }
      if(p==='/api/stock/purchase-orders'){
        if(req.method()==='GET')return route.fulfill({json:{orders:purchaseOrders}});
        const body=req.postDataJSON();
        assert.equal(purchaseOrders.length,0);
        assert.equal(body.supplierId,supplierId);
        assert.equal(body.expectedOn,'2027-01-10');
        assert.ok(body.notes.includes('QT-FIXTURE ('+quoteId+')'));
        assert.ok(body.notes.includes('SUP-42'));
        assert.deepEqual(body.lines,[{productId,quantity:2,unitCost:110},{productId:emptyId,quantity:2,unitCost:95}]);
        const order={id:body.id,po_number:'PO-FIXTURE',supplier_party_id:supplierId,supplierName:'Fixture supplier',status:'DRAFT',currency:'ZMW',expected_on:body.expectedOn,notes:body.notes,total:410,lines:body.lines.map((line,index)=>({line_number:index+1,product_id:line.productId,quantity_ordered:line.quantity,quantity_received:0,unit_cost:line.unitCost}))};
        purchaseOrders.push(order);return route.fulfill({json:{result:order}});
      }
      if(p==='/api/stock/quote-availability'){
        const held=holds.filter(hold=>!hold.released_at).reduce((sum,hold)=>sum+hold.quantity,0);
        return route.fulfill({json:{levels:[
          {product_id:productId,location_id:locationId,on_hand:6,reserved:held,available:6-held,checked_at:new Date().toISOString()},
          {product_id:emptyId,location_id:locationId,on_hand:0,reserved:0,available:0,checked_at:new Date().toISOString()}
        ]}});
      }
      if(p==='/api/stock/quote-holds/'+quoteId)return route.fulfill({json:{holds,canReserve:true}});
      if(p==='/api/stock/quote-holds'){
        const body=req.postDataJSON();
        assert.deepEqual([body.quoteId,body.productId,body.locationId,body.quantity],[quoteId,productId,locationId,2]);
        assert.equal(holds.length,0);
        const hold={id:body.id,product_id:productId,location_id:locationId,quantity:2,expires_at:new Date(Date.now()+86400000).toISOString(),released_at:null};
        holds.push(hold);return route.fulfill({json:{hold}});
      }
      if(p==='/api/stock/quote-holds/'+holds[0]?.id+'/release'){
        assert.equal(req.postDataJSON().reason,'Equipment no longer needed');holds[0].released_at=recent;return route.fulfill({json:{hold:holds[0]}});
      }
      if (p === '/api/communications/conversations') {
        const last = thread.at(-1);
        return route.fulfill({ json: { smsMode: 'CONNECTED', syncWarnings: [], newContacts: [], conversations: [{ key: 'customer:' + customerId + ':WHATSAPP', kind: 'CUSTOMER', name: 'Mwila Banda', phone: '+260971234567',
          customerId, contactId, channels: ['WHATSAPP'], replyContacts: { WHATSAPP: contactId }, last: { text: last.text_body, direction: last.direction, channel: 'WHATSAPP', status: last.delivery_status, at: last.occurred_at }, needsReply: last.direction === 'INBOUND' }] } });
      }
      if (p === '/api/communications/messages') {
        assert.equal(url.searchParams.get('customerId'), customerId);
        assert.equal(url.searchParams.get('channel'), 'WHATSAPP');
        return route.fulfill({ json: { messages: [...thread].reverse(), nextBefore: null } });
      }
      if (p === '/api/communications/messages/' + faultId + '/support-case') {
        if (req.method() === 'POST') {
          caseCreates++;
          assert.equal(caseOpened, false, 'A message opens one case only');
          caseOpened = true;
          return route.fulfill({ status: 201, json: { caseId, existing: false, case: { id: caseId, title: caseRecord().title, status: 'OPEN' } } });
        }
        return route.fulfill({ json: { case: caseOpened ? { id: caseId, title: caseRecord().title, status: 'OPEN' } : null } });
      }
      if (p === '/api/capability-operations/customer-support/records/' + caseId + '/payments') {
        if(req.method()==='POST'){
          const body=req.postDataJSON();
          assert.equal(body.amount,25.5);assert.equal(body.merchantReference,'test-till');assert.equal(body.obligationId,obligationId);
          if(!payments.some(item=>item.id===body.requestId))payments.push({id:body.requestId,amount:body.amount,currency:body.currency,reference:body.paymentReference,paidAt:body.paidAt,recordedByStaff:true,paymentStatus:null,reconciliationStatus:'OPEN',tokenStatus:'NOT_TRACKED',applied:false,balance:null});
          return route.fulfill({json:{record:payments[0]}});
        }
        return route.fulfill({json:{enabled:true,businessName:'Sunrise Solar',receiptContact:{id:contactId,name:'Mwila Banda',windowEndsAt:new Date(Date.now()+3600000).toISOString()},canRecord:true,canMarkTokenPending:true,obligations:[{id:obligationId,title:'Fixture amount owed',currency:'ZMW',remaining:balance(),paid:100-balance()}],
          records:payments.map(item=>({...item,receipts:item.receipts??[],corrected:reversals>0,balance:{title:'Fixture amount owed',currency:'ZMW',remaining:balance(),paid:100-balance()}}))}});
      }
      if(p==='/api/capability-operations/customer-support/records/'+caseId+'/payments/'+payments[0]?.id+'/receipts'){
        const body=req.postDataJSON(),payment=payments[0];payment.receipts??=[];
        if(body.messageId){
          const sent=thread.find(m=>m.id===body.messageId);
          assert.ok(sent&&sent.direction==='OUTBOUND','Only a sent business message is linked as a receipt');
          assert.match(sent.text_body,/ZMW 25\.50/);assert.match(sent.text_body,/TEST-TX/);
          payment.receipts.push({channel:'WHATSAPP_BUSINESS',at:recent,status:sent.delivery_status});
        }else{assert.equal(body.channel,'STAFF_SHARE');payment.receipts.push({channel:'STAFF_SHARE',at:recent,status:null});}
        return route.fulfill({status:201,json:{receipt:{channel:body.messageId?'WHATSAPP_BUSINESS':'STAFF_SHARE'}}});
      }
      if(p==='/api/capability-operations/customer-support/records/'+caseId+'/payments/'+payments[0]?.id+'/token-pending'){
        assert.equal(req.postDataJSON().expectedStatus,'NOT_TRACKED');
        assert.equal(payments[0].tokenStatus,'NOT_TRACKED');
        payments[0].tokenStatus='PENDING';
        return route.fulfill({json:{idempotent:false,status:'PENDING'}});
      }
      if (p === '/api/collections/obligations') return route.fulfill({json:{obligations:[
        {id:obligationId,customer_id:customerId,description:'Fixture amount owed',currency:'ZMW',amount_due:100,amount_allocated:100-balance(),status:balance()===100?'OPEN':'PARTIALLY_PAID'}
      ]}});
      if (p === '/api/capability-operations/payment-reconciliation/imports') return route.fulfill({json:{imports:[]}});
      if (p === '/api/capability-operations/payment-reconciliation/import') {
        const body=req.postDataJSON(), row=body.rows[0],payment=payments[0];
        assert.equal(row.transactionAmount,25.5);
        imports++;
        let result={imported:0,skipped:0,failed:0,verified:0,reversed:0,review:0,rows:[]};
        if(row.providerTransactionReference!==payment.reference)result.review++;
        else if(row.transactionStatus===payment.paymentStatus)result.skipped++;
        else if(row.transactionStatus==='CONFIRMED'){payment.paymentStatus='CONFIRMED';payment.reconciliationStatus='MATCHED';result.verified++;}
        else if(row.transactionStatus==='REVERSED'){payment.paymentStatus='REVERSED';payment.reconciliationStatus='DISPUTED';result.reversed++;}
        return route.fulfill({json:{...result,batchId:body.batchId}});
      }
      if (p === '/api/capability-operations/PAYMENT_RECONCILIATION/records') {
        const item=payments[0];
        return route.fulfill({json:{records:!item?[]:[{id:item.id,title:'Payment recorded by staff',provider_transaction_reference:item.reference,transaction_amount:item.amount,
         currency:item.currency,status:item.reconciliationStatus,created_at:recent,updated_at:recent,customer_id:customerId,collection_obligation_id:obligationId,
         collection_allocation_id:applications?'record-allocated':null,support_case_id:caseId,service_delivery_status:item.tokenStatus,
         details:{statementEvidence:{status:item.paymentStatus},...(reversals?{balanceCorrection:{at:recent}}:{})}}],total:payments.length}});
      }
      if (p === '/api/capability-operations/payment-reconciliation/records/'+payments[0]?.id+'/apply'){
        assert.equal(payments[0].paymentStatus,'CONFIRMED');
        assert.equal(applications,0);applications++;payments[0].applied=true;
        return route.fulfill({json:{allocation:{allocationId:'record-allocated',idempotent:false,outstanding:balance(),amountApplied:25.5,status:'PARTIALLY_PAID'}}});
      }
      if (p === '/api/capability-operations/payment-reconciliation/records/'+payments[0]?.id+'/reverse-allocation'){
        assert.equal(payments[0].paymentStatus,'REVERSED');assert.equal(applications,1);assert.equal(reversals,0);
        assert.equal(req.postDataJSON().note,'Statement confirms reversal');reversals++;
        return route.fulfill({json:{correction:{idempotent:false,outstanding:balance()}}});
      }
      if (p === '/api/communications/support-cases/' + caseId + '/whatsapp') return route.fulfill({ json: caseThread() });
      if (p === '/api/communications/whatsapp/send') {
        const body = req.postDataJSON(); sends.push(body);
        assert.equal(body.contactId, contactId);
        assert.match(body.idempotencyKey, new RegExp('^(case:' + caseId + '|receipt:' + (payments[0]?.id ?? 'none') + '):'));
        if (/fail/i.test(body.textBody)) return route.fulfill({ status: 422, json: { error: 'WhatsApp did not accept this message.', confirmedNotSent: true } });
        const message = { id: 'w-out-' + sends.length, channel: 'WHATSAPP', direction: 'OUTBOUND', message_type: 'text', text_body: body.textBody, delivery_status: 'SENT', occurred_at: new Date().toISOString() };
        thread.push(message);
        return route.fulfill({ json: { message: { id: message.id, delivery_status: 'SENT' } } });
      }
      if (p === '/api/communications/support-cases/' + caseId + '/whatsapp-replies') {
        const body = req.postDataJSON();
        const sent = thread.find((m) => m.id === body.messageId);
        assert.ok(sent && sent.direction === 'OUTBOUND', 'Only a sent reply is recorded on the case');
        recorded.push({ channel: 'WHATSAPP', summary: sent.text_body, sentAt: sent.occurred_at, messageId: sent.id, source: 'SENT_FROM_CASE' });
        return route.fulfill({ status: 201, json: { recorded: true } });
      }
      if (p === '/api/capability-operations/CUSTOMER_SUPPORT/records') {
        assert.equal(req.method(), 'GET', 'The case is opened from the chat, not the case form');
        const records = caseOpened ? [caseRecord()] : [];
        return route.fulfill({ json: { actorId: user.id, records, total: records.length } });
      }
      if (p === '/api/capability-operations/service-cases/CUSTOMER_SUPPORT/' + caseId + '/visits') return route.fulfill({ json: { organizationId: org, available: true, canCreate: true, visits: [], total: 0 } });
      if (p === '/api/resources/customers') return route.fulfill({ json: { customers: [{ id: customerId, name: 'Mwila Banda', phone: '0971234567' }], organizationId: org, canWrite: true, page: 1, pageSize: 20, total: 1, totalPages: 1 } });
      if (p.startsWith('/api/resources/sites')) {
        if (req.method() !== 'GET') siteWrites++;
        return route.fulfill({ json: { sites: [{ id: siteId, name: 'Mwila home', status: 'ACTIVE', customer_id: customerId, latitude: -14.45, longitude: 28.45 }], total: 1, pages: 1 } });
      }
      return route.fulfill({ json: { organizationId: org, items: [], records: [], customers: [], sites: [], assets: [], parties: [], members: [], imports: [], visits: [], total: 0 } });
    });
    const page = await context.newPage();
    page.on('pageerror',error=>console.error('Browser error:',error.message));
    const errors = []; page.on('pageerror', (error) => errors.push(error.message));

    // 1. Open a case from the WhatsApp chat.
    await page.goto(origin + '/workspace/messages', { waitUntil: 'domcontentloaded' });
    await page.getByRole('region', { name: 'Conversations' }).getByRole('button').filter({ hasText: 'Mwila Banda' }).first().click();
    const convo = page.getByRole('region', { name: 'Conversation with Mwila Banda' });
    await convo.getByText('The inverter keeps beeping and the lights are off').waitFor();
    await convo.getByText(/Sent a location: Kabwe clinic/).waitFor();
    const openCase = page.getByRole('button', { name: 'Open a case', exact: true });
    await openCase.waitFor();
    await openCase.click();
    await page.waitForURL((u) => u.pathname === '/workspace/capabilities/CUSTOMER_SUPPORT' && u.searchParams.get('recordId') === caseId);
    assert.equal(caseCreates, 1);

    // 2. The case shows the message that opened it and replies on WhatsApp.
    const panel = page.getByLabel('WhatsApp messages for this case');
    await panel.getByText('Message that opened this case').waitFor();
    await panel.getByText('The inverter keeps beeping and the lights are off').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Log a reply' }).count(), 0, 'The old summary-only reply is gone');
    const reply = panel.getByLabel('Reply on WhatsApp');
    await reply.fill('A technician is coming tomorrow at 9');
    await panel.getByRole('button', { name: 'Send on WhatsApp' }).click();
    await panel.getByText('Sent from your WhatsApp number. It’s kept in this case.').waitFor();
    await panel.getByText('A technician is coming tomorrow at 9').waitFor();
    await panel.getByText(/· Sent$/).first().waitFor();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].summary, 'A technician is coming tomorrow at 9');
    await reply.fill('Please fail this one');
    await panel.getByRole('button', { name: 'Send on WhatsApp' }).click();
    await panel.getByRole('alert').filter({ hasText: /^Not sent\./ }).waitFor();
    assert.equal(recorded.length, 1, 'A failed send is not recorded as a reply');
    assert.equal(await reply.inputValue(), 'Please fail this one', 'A failed reply stays in the box');

    const paymentPanel=page.getByRole('region',{name:'Payment and token evidence'});
    await paymentPanel.getByRole('button',{name:'Tell finance about a payment',exact:true}).click();
    await paymentPanel.getByLabel('Pays towards').selectOption(obligationId);
    await paymentPanel.getByLabel('Amount',{exact:true}).fill('25.50');
    await paymentPanel.getByLabel('Date and time paid').fill('2026-11-28T09:00');
    await paymentPanel.getByLabel('Provider',{exact:true}).fill('MTN');
    await paymentPanel.getByLabel('Merchant account reference').fill('test-till');
    await paymentPanel.getByLabel('Payment reference',{exact:true}).fill('TEST-TX');
    await paymentPanel.getByRole('button',{name:'Save for finance to check'}).click();
    await paymentPanel.getByText('ZMW 25.50',{exact:true}).waitFor();
    await paymentPanel.getByText('Token or credit: Not recorded').waitFor();
    await paymentPanel.getByRole('button',{name:'Mark token as pending'}).click();
    await paymentPanel.getByText('Token or credit: Pending').waitFor();
    // The receipt goes from the business number first; its delivery shows on the payment.
    await paymentPanel.getByRole('button',{name:'Prepare payment acknowledgement'}).click();
    await paymentPanel.getByRole('button',{name:'Send from business WhatsApp to Mwila Banda'}).click();
    await paymentPanel.getByText('Sent from your business WhatsApp. Its delivery shows on the payment.').waitFor();
    await paymentPanel.getByText(/Receipt sent from your business WhatsApp · Sent/).waitFor();
    assert.match(sends.at(-1).textBody,/ZMW 25\.50/);
    // A share from a staff phone stays a fallback and is never shown as delivered.
    await paymentPanel.getByRole('button',{name:'Prepare payment acknowledgement'}).click();
    await paymentPanel.getByRole('button',{name:'Share from this phone instead (not tracked)'}).click();
    await paymentPanel.getByText(/Receipt shared from a staff phone · Enerlectra can’t confirm it arrived/).waitFor();
    shared=await page.evaluate(()=>window.sampleAcknowledgement);
    assert.match(shared,/Sunrise Solar/);assert.match(shared,/Recorded by staff/);assert.match(shared,/Not a tax invoice/);
    assert.equal(payments.length,1);

    const reconUrl=origin+'/workspace/capabilities/PAYMENT_RECONCILIATION';
    const focusPayment=reconUrl+'?recordId='+payments[0].id;
    const upload=async(status,reference,expected)=>{
      await page.goto(reconUrl,{waitUntil:'domcontentloaded'});
      await page.getByText('Import a settlement statement',{exact:true}).first().click();
      const csv=['provider_transaction_reference,transaction_amount,currency,provider_key,merchant_reference,transaction_status',
        [reference,25.5,'ZMW','MTN','test-till',status].join(',')].join('\n');
      await page.getByLabel('Statement (Excel or CSV)').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
      await page.getByRole('button',{name:'Import statement',exact:true}).click();
      await page.getByText(expected,{exact:false}).first().waitFor();
    };
    await upload('CONFIRMED','TEST-TX','1 matched to payments you already have');
    await upload('CONFIRMED','TEST-TX','1 duplicate row skipped');
    await upload('CONFIRMED','UNKNOWN-TX','1 row needs attention');
    await page.goto(focusPayment,{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Apply payment to amount owed'}).click();
    await page.getByText(/74.50 still owed/).first().waitFor();
    assert.equal(applications,1);assert.equal(payments.length,1);
    assert.equal(payments[0].tokenStatus,'PENDING');
    await upload('REVERSED','TEST-TX','1 reversal');
    await page.goto(focusPayment,{waitUntil:'domcontentloaded'});
    await page.getByLabel('Reason for correcting the balance').fill('Statement confirms reversal');
    await page.getByRole('button',{name:'Apply reversal to balance'}).click();
    await page.getByText(/100.00 still owed/).first().waitFor();
    assert.equal(applications,1);assert.equal(reversals,1);assert.equal(imports,4);
    await page.goto(origin+'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+caseId,{waitUntil:'domcontentloaded'});
    await page.getByRole('region',{name:'Payment and token evidence'}).getByText(/Reversal reported/).waitFor();
    await page.getByRole('region',{name:'Payment and token evidence'}).getByText('Token or credit: Pending').waitFor();
    assert.equal(sends.length,3,'Payment screens sent only the one business-number receipt');

    await page.goto(origin+'/workspace/capabilities/SALES',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'New quote',exact:true}).click();
    const productField=page.getByLabel('Product',{exact:true});
    await productField.selectOption(productId);
    await page.getByText(/6 each on hand · 0 held · 6 available/).waitFor();
    await page.getByText('Stock is low. Confirm what’s available before promising delivery.').waitFor();
    await productField.selectOption(emptyId);
    await page.getByText('Out of stock in the ledger.').waitFor();
    await productField.selectOption(unknownId);
    await page.getByText(/Stock is unknown/).waitFor();
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    await page.getByRole('button',{name:'Open',exact:true}).click();
    const funding=page.getByRole('region',{name:'Project funding evidence'});
    await funding.getByRole('button',{name:'Prepare project evidence'}).click();
    await funding.getByText('Still needed or requires review').waitFor();
    await funding.getByLabel('Choose a contract or purchase order').selectOption('PURCHASE_ORDER:'+fundingOrderId);
    assert.ok(await funding.getByRole('button',{name:'Link project record'}).isDisabled());
    await funding.getByRole('checkbox').check();
    await funding.getByRole('button',{name:'Link project record'}).click();
    await funding.getByText(/PO-FUNDING · DRAFT · order amount/).waitFor();
    const dl=page.waitForEvent('download');await funding.getByRole('button',{name:'Download private project evidence'}).click();assert.equal((await dl).suggestedFilename(),'enerlectra-project-funding-evidence.txt');
    await funding.getByText('Correct a project link',{exact:true}).click();
    await funding.getByLabel('Review link to remove').selectOption(fundingPack.linkControls[0].id);
    await funding.getByLabel('Reason for unlinking').fill('Not for this project');
    await funding.getByRole('button',{name:'Unlink record'}).click();
    await funding.getByRole('button',{name:'Link project record'}).waitFor();
    assert.equal(fundingPack.linkControls.length,0);
    const stockPanel=page.getByRole('region',{name:'Quote stock holds'});
    await stockPanel.getByLabel('Product to hold').selectOption(productId);
    await stockPanel.getByLabel('Stock location').selectOption(locationId);
    await stockPanel.getByLabel('Quantity to hold').fill('2');
    await stockPanel.getByRole('button',{name:'Hold stock'}).click();
    await stockPanel.getByText(/Held until/).waitFor();
    await page.getByRole('button',{name:'New quote',exact:true}).click();
    await page.getByLabel('Product',{exact:true}).selectOption(productId);
    await page.getByText(/6 each on hand · 2 held · 4 available/).waitFor();
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    await page.getByRole('button',{name:'Open',exact:true}).click();
    await stockPanel.getByRole('button',{name:'Release stock'}).click();
    await stockPanel.getByLabel('Reason for release').fill('Equipment no longer needed');
    await stockPanel.getByRole('button',{name:'Confirm release'}).click();
    await stockPanel.getByText(/No longer held/).waitFor();

    assert.equal(holds.length,1);

    // Re-use the established purchase order, with shortages derived from the saved draft quote.
    // Duplicate product lines are grouped; unknown cable stock is not turned into an order.
    quote.status='DRAFT';
    lines.push({...lines[0],line_number:2},{...lines[0],line_number:3,product_id:emptyId,description:'Fixture batteries',quantity:2},{...lines[0],line_number:4,product_id:unknownId,description:'Fixture cable',quantity:3});
    await page.goto(origin+'/workspace/capabilities/SALES',{waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Open',exact:true}).click();
    await page.getByRole('link',{name:'Review shortages for purchase'}).click();
    await page.waitForURL(u=>u.pathname.endsWith('/STOCK') && u.searchParams.get('fromQuote')===quoteId);
    await page.getByText(/Items with missing or stale stock were not added/).waitFor().catch(async error => {console.error('Stock handoff page:',(await page.locator('body').innerText()).slice(0,2500));throw error;});
    const orderForm=page.locator('[data-stock-operations] details').filter({has:page.locator('summary').filter({hasText:/^New purchase order$/})});
    await orderForm.waitFor();
    const orderProducts=orderForm.getByRole('combobox',{name:/Product/});
    const orderQuantities=orderForm.getByRole('spinbutton',{name:/Quantity/});
    await orderProducts.first().waitFor().catch(async error=>{console.error('PO form:',await orderForm.innerText());throw error;});
    assert.equal(await orderProducts.count(),2);
    assert.deepEqual(await orderProducts.evaluateAll(els=>els.map(el=>el.value)),[productId,emptyId]);
    assert.deepEqual(await orderQuantities.evaluateAll(els=>els.map(el=>el.value)),['2','2']);
    assert.equal(purchaseOrders.length,0,'Reviewing a quote must not order anything.');
    await orderForm.getByRole('combobox',{name:/Supplier/}).selectOption(supplierId);
    await orderForm.getByLabel('Expected delivery').fill('2027-01-10');
    const costs=orderForm.getByLabel('Unit cost',{exact:true});
    assert.deepEqual(await costs.evaluateAll(els=>els.map(el=>el.value)),['','']);
    await costs.nth(0).fill('110');await costs.nth(1).fill('95');
    await orderForm.getByLabel('Supplier quotation or order reference').fill('SUP-42');
    await orderForm.getByRole('button',{name:'Save draft order'}).click();
    await page.getByText('PO-FIXTURE · Fixture supplier',{exact:true}).waitFor();
    assert.equal(purchaseOrders.length,1);assert.equal(purchaseOrders[0].status,'DRAFT');
    assert.equal(holds.length,1,'Preparing a purchase does not reserve or remove stock.');

    // A verified Market offer opens the same purchasing area, not a separate store.
    await page.goto(origin+'/workspace/capabilities/STOCK?marketOffer='+offerId,{waitUntil:'domcontentloaded'});
    const market=page.getByRole('region',{name:'Market supplier offer'});
    await market.getByText('ZMW 500',{exact:true}).waitFor();
    await market.getByText(/delivered to Kabwe, Zambia by 2027-01-10/).waitFor();
    const saveMarket=market.getByRole('button',{name:'Save purchase draft'});
    assert.ok(await saveMarket.isDisabled());assert.equal(purchaseOrders.length,1);
    await market.getByLabel('Matching supplier *').selectOption(supplierId);
    await market.getByLabel('Matching stock product *').selectOption(productId);
    assert.ok(await saveMarket.isDisabled());assert.equal(marketOrder,null);
    await market.getByRole('checkbox').check();await saveMarket.click();
    await page.getByText('PO-MARKET · Fixture supplier',{exact:true}).waitFor();
    assert.equal(purchaseOrders.length,2);assert.equal(marketOrder.status,'DRAFT');assert.equal(holds.length,1);
    await page.goto(origin+'/workspace/capabilities/STOCK?marketOffer='+offerId,{waitUntil:'domcontentloaded'});
    await page.getByText('This offer already has a purchase order. Review it in the orders list above.').waitFor();
    assert.equal(await page.getByRole('button',{name:'Save purchase draft'}).count(),0);
    assert.equal(purchaseOrders.length,2);

    // Stock receipt is complete; only now can an authorized buyer record documentary actual cost.
    marketOrder.status='RECEIVED';marketOrder.lines[0].quantity_received=2;
    marketOrder.marketOutcome={arrivalStatus:'RECEIPT_RECORDED_LATE',expectedDeliveryOn:'2027-01-10',recordedReceiptOn:'2027-01-11',quotedDeliveredTotal:500,currency:'ZMW',canReadCost:true,canRecordCost:true,actualCost:null};
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Record actual landed cost',exact:true}).click();
    const costForm=page.locator('form').filter({has:page.getByRole('heading',{name:'Record actual landed cost for PO-MARKET'})});
    await costForm.getByLabel('Actual total (ZMW) *').fill('470');
    await costForm.getByLabel('Source document *').selectOption(quoteId);
    await costForm.getByLabel('Invoice, shipment or ledger reference *').fill('INV-42');
    assert.ok(await costForm.getByRole('button',{name:'Save actual cost evidence'}).isDisabled());
    await costForm.getByRole('checkbox').check();
    await costForm.getByRole('button',{name:'Save actual cost evidence'}).click();
    await page.getByText(/Actual landed total recorded by staff: ZMW 470/).waitFor();
    assert.equal(marketOrder.total,500,'The original quote is not overwritten by actual cost.');
    assert.equal(marketOrder.lines[0].quantity_received,2,'Recording cost does not move stock.');
    assert.equal(purchaseOrders.length,2);

    // 3. Back in the chat, the same message now leads to the case.
    await page.goto(origin + '/workspace/messages', { waitUntil: 'domcontentloaded' });
    await page.getByRole('region', { name: 'Conversations' }).getByRole('button').filter({ hasText: 'Mwila Banda' }).first().click();
    const goToCase = page.getByRole('button', { name: 'Go to the case', exact: true });
    await goToCase.waitFor();
    assert.equal(await page.getByRole('button', { name: 'Open a case', exact: true }).count(), 0);
    await goToCase.click();
    await page.waitForURL((u) => u.searchParams.get('recordId') === caseId);
    assert.equal(caseCreates, 1, 'Going back does not open a second case');

    // 4. Sites: the customer's sent pin fills the form only; landmark search stays.
    await page.goto(origin + '/workspace/capabilities/SITE_MANAGEMENT', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Saved sites', exact: true, level: 2 }).waitFor();
    const savedActions = page.getByLabel('Map actions for Mwila home');
    await savedActions.getByRole('button',{name:'Directions',exact:true}).click();
    const explorer = page.getByRole('region',{name:'Find any location'});
    const directions = explorer.getByRole('link',{name:'Open directions in Google Maps'});
    await directions.waitFor();
    assert.equal(new URL(await directions.getAttribute('href')).searchParams.get('destination'),'-14.45,28.45');
    await savedActions.getByRole('button',{name:'View satellite',exact:true}).click();
    const satellite = explorer.getByRole('link',{name:'View satellite in Google Maps'});
    assert.equal(new URL(await satellite.getAttribute('href')).searchParams.get('basemap'),'satellite');
    await page.getByRole('button',{name:'Add a site',exact:true}).click();
    await page.getByRole('textbox', { name: 'Place name and town' }).first().waitFor();
    await page.getByRole('combobox', { name: 'Customer (optional)', exact: true }).first().selectOption(customerId);
    const sent = page.getByRole('region', { name: 'Locations the customer sent' }).first();
    await sent.getByText(/Kabwe clinic, Freedom Way/).waitFor();
    const preview = sent.getByRole('link', { name: 'Preview the pin' });
    assert.match(await preview.getAttribute('href'), /^https:\/\/www\.google\.com\/maps\//);
    await sent.getByRole('button', { name: 'Use this location' }).click();
    await sent.getByRole('button', { name: 'Using this location' }).waitFor();
    const form = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Site name' }) }).first();
    assert.equal(await form.getByRole('textbox', { name: 'Latitude' }).inputValue(), '-14.446900');
    assert.equal(await form.getByRole('textbox', { name: 'Longitude' }).inputValue(), '28.446400');
    assert.equal(siteWrites, 0, 'Using a sent location saves nothing by itself');
    assert.equal(await page.getByText(/openstreetmap/i).count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('WhatsApp support case browser check passed');
} finally {
  await browser.close();
}
