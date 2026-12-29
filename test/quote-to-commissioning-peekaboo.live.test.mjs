import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID,randomBytes,createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';
import { openNativeSupportBrowser } from './helpers/native-support-browser.mjs';

import { canRunProtectedPaymentCandidate } from './helpers/protected-payment-ci.mjs';

const protectedCandidate = canRunProtectedPaymentCandidate(process.env);

// One job on a phone-sized screen: the customer approves the quote from its private link, staff raise the
// invoice from that approval and hand the quote to an installation, the installer records what went in by
// ticking serial numbers, and commissioning starts the warranty. Nothing is typed twice.
test('signed-in Peekaboo: customer approval to invoice, installation, commissioning and warranty without retyping', {
  skip: !protectedCandidate, timeout: 600_000,
}, async t => {
  const origin = 'https://nbtsjtemfvnrnohmbzie.supabase.co';
  const local = 'http://127.0.0.1:4173';
  const url = process.env.SUPABASE_TEST_URL, anon = process.env.SUPABASE_TEST_ANON_KEY;
  assert.equal(url, origin);
  if (process.env.SUPABASE_TEST_PROJECT_REF) assert.equal(process.env.SUPABASE_TEST_PROJECT_REF, 'nbtsjtemfvnrnohmbzie');
  assert.equal(process.env.ONBOARDING_TEST_API_URL, local);
  const admin = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const run = randomUUID(), label = 'CI Synthetic Quote To Commissioning ' + run;
  const people = ['owner', 'reviewer'].map(role => ({
    role, email: 'enerlectra-quote-ci-' + role + '-' + run + '@example.invalid', password: 'CI!SyntheticAa9-' + role + '-' + run,
    session: createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } }),
  }));
  const [owner, reviewer] = people;
  let org, browser;
  const marketIds={request:randomUUID(),approval:randomUUID(),enquiry:randomUUID(),inbound:randomUUID(),offer:randomUUID()};
  let marketFixtureStarted=false;
  const ok = async q => { const r = await q; assert.ifError(r.error); return r.data; };
  async function req(path, method = 'GET', data, statuses = [200], who = owner) {
    const response = await fetch(local + '/api' + path, { method, headers: {
      Authorization: 'Bearer ' + who.token, 'Content-Type': 'application/json', ...(org ? { 'X-Organization-ID': org } : {}),
    }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const body = await response.json();
    assert.ok(statuses.includes(response.status), method + ' ' + path + ': HTTP ' + response.status + ' ' + (body.code ?? ''));
    return body;
  }
  try {
    for (const [table, columns] of [['quote_customer_review_links', 'id'], ['native_quote_installation_handoffs', 'quote_id'], ['quote_installation_deliveries', 'delivery_id']])
      await ok(admin.from(table).select(columns).limit(0));
    for (const person of people) {
      const { user } = await ok(admin.auth.admin.createUser({ email: person.email, password: person.password, email_confirm: true }));
      person.userId = user.id;
      person.token = (await ok(person.session.auth.signInWithPassword({ email: person.email, password: person.password }))).session.access_token;
    }
    org = (await req('/onboarding/organizations', 'POST', { name: label, intent: 'OWNER' }, [201])).organization.id;
    const enabled = new Set(['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'SALES', 'STOCK', 'COLLECTIONS', 'INSTALLATION', 'COMMISSIONING', 'WARRANTY']);
    await req('/organization/context', 'PUT', { profileName: 'CI synthetic quote job', profileConfiguration: {},
      capabilities: ORGANIZATION_CAPABILITY_KEYS.map(key => ({ key, status: enabled.has(key) ? 'ENABLED' : 'DISABLED', configuration: {} })) });
    const { customer } = await req('/resources/customers', 'POST', { name: 'Synthetic quote customer' }, [201]);
    const { site } = await req('/resources/sites', 'POST', { name: 'Synthetic customer site', customerId: customer.id }, [201]);
    const { location: store } = await req('/stock/locations', 'POST', { name: 'CI store' }, [201]);
    const { location: van } = await req('/stock/locations', 'POST', { name: 'CI van', locationType: 'VEHICLE' }, [201]);
    const inverter = (await req('/stock/products', 'POST', { sku: 'CI-INV-' + run.slice(0, 8), name: 'CI 5 kW inverter', category: 'INVERTER', tracksSerials: true, salePrice: 9000 }, [201])).product;
    const cable = (await req('/stock/products', 'POST', { sku: 'CI-CBL-' + run.slice(0, 8), name: 'CI 6 mm cable', unit: 'm', salePrice: 25 }, [201])).product;
    const serials = ['CI-A-' + run.slice(0, 8), 'CI-B-' + run.slice(0, 8)];
    await req('/stock/movements', 'POST', { id: randomUUID(), productId: inverter.id, movementType: 'RECEIVE', quantity: 2, toLocationId: store.id, serialNumbers: serials, referenceType: 'SUPPLIER', referenceText: 'CI supplier' }, [201]);
    await req('/stock/movements', 'POST', { id: randomUUID(), productId: cable.id, movementType: 'RECEIVE', quantity: 50, toLocationId: store.id, referenceType: 'SUPPLIER', referenceText: 'CI supplier' }, [201]);

    // The quote, sent and with its equipment held.
    const quoteId = randomUUID();
    await req('/sales/quotes', 'POST', { id: quoteId, customerId: customer.id, siteId: site.id, currency: 'ZMW',
      validUntil: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      lines: [{ productId: inverter.id, description: 'CI 5 kW inverter', quantity: 1, unitPrice: 9000 },
        { productId: cable.id, description: 'CI 6 mm cable', quantity: 20, unitPrice: 25 },
        { description: 'Installation labour', quantity: 1, unitPrice: 1500 }] }, [201]);
    await req('/sales/quotes/' + quoteId + '/status', 'POST', { status: 'SENT' });
    for (const [productId, quantity] of [[inverter.id, 1], [cable.id, 20]])
      await req('/stock/quote-holds', 'POST', { id: randomUUID(), quoteId, productId, locationId: store.id, quantity });
    // The three untaxed lines sum to ZMW 11,000; assert the persisted total before the UI check.
    const sent = (await req('/sales/quotes/' + quoteId)).quote;
    assert.equal(Number(sent.total), 11000, 'Quote total matches the three untaxed fixture lines');
    const { review, token } = await req('/sales/quotes/' + quoteId + '/customer-review', 'POST', { expectedVersion: sent.updated_at }, [201]);

    // The customer opens the private link on a phone and approves, without signing in.
    browser = await openNativeSupportBrowser({ backend: local, organizationId: org, caseId: randomUUID(), url, anon });
    const page = await browser.openWorkspace(owner);
    const appOrigin = new URL(page.url()).origin;
    const customerPage = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
      .then(context => context.newPage());
    await customerPage.goto(appOrigin + '/quote-review#' + token);
    await customerPage.getByText(/Total ZMW 11,000\.00/).waitFor();
    await customerPage.getByRole('button', { name: 'Approve this quote' }).click();
    await customerPage.getByLabel('Your name').fill('Synthetic Customer');
    await customerPage.getByRole('button', { name: 'Confirm approval' }).click();
    await customerPage.getByRole('heading', { name: 'Approval recorded' }).waitFor();
    assert.equal(new URL(customerPage.url()).hash, '', 'The private link leaves the address bar once opened');
    await customerPage.context().close();

    // Staff raise the invoice from the customer's approval: no names or amounts retyped.
    const { invoice } = await req('/sales/quotes/' + quoteId + '/customer-review/' + review.id + '/finalize', 'POST', {});
    assert.equal(Number(invoice.total), 11000);
    const accepted = (await req('/sales/quotes/' + quoteId)).quote;
    assert.equal(accepted.status, 'ACCEPTED'); assert.equal(accepted.accepted_by_name, 'Synthetic Customer');
    const handoff = await req('/sales/quotes/' + quoteId + '/installation-handoff', 'POST',
      { expectedVersion: accepted.updated_at, siteId: site.id, installationId: null, lineNumbers: [1, 2] }, [201]);
    const installationId = handoff.installationId;

    const stockOf = async productId => (await ok(admin.from('stock_levels').select('location_id,quantity').eq('organization_id', org).eq('product_id', productId)))
      .reduce((sum, level) => sum + Number(level.quantity), 0);
    assert.equal(await stockOf(inverter.id), 2); assert.equal(await stockOf(cable.id), 50);

    // The installer records what went in on the installation: picks the store, ticks one serial number.
    await page.goto(appOrigin + '/workspace/capabilities/INSTALLATION?recordId=' + installationId);
    const panel = page.getByRole('region', { name: 'Equipment from the quote' });
    await panel.getByText('1 × CI 5 kW inverter').waitFor();
    await panel.getByText('20 × CI 6 mm cable').waitFor();
    await panel.getByLabel('Taken from').selectOption(store.id);
    await panel.getByLabel(serials[0]).check();
    await panel.getByLabel('This equipment is installed at the customer’s site').check();
    await panel.getByRole('button', { name: 'Record installed equipment' }).click();
    await panel.getByText(/Installed\. 1 piece is now site equipment and can be commissioned\./).waitFor();
    await panel.getByText(/1 piece of site equipment recorded/).waitFor();

    // Stock left once, the ticked serial is the one at the customer's site, and the invoice lines are delivered.
    assert.equal(await stockOf(inverter.id), 1); assert.equal(await stockOf(cable.id), 30);
    const units = await ok(admin.from('stock_units').select('serial_number,status,asset_id').eq('organization_id', org).eq('product_id', inverter.id).order('serial_number'));
    assert.deepEqual(units.map(unit => [unit.serial_number, unit.status]), [[serials[0], 'INSTALLED'], [serials[1], 'IN_STOCK']]);
    const [asset] = await ok(admin.from('assets').select('id,serial_number,site_id,customer_id,status,metadata').eq('organization_id', org).eq('serial_number', serials[0]));
    assert.equal(asset.site_id, site.id); assert.equal(asset.customer_id, customer.id); assert.equal(asset.status, 'ACTIVE');
    assert.equal(asset.metadata.installationOrderId, installationId); assert.equal(asset.metadata.quoteId, quoteId);
    assert.equal(units[0].asset_id, asset.id);
    const lines = await ok(admin.from('sales_document_lines').select('line_number,quantity,quantity_delivered').eq('organization_id', org).eq('document_kind', 'INVOICE').eq('document_id', invoice.id).order('line_number'));
    assert.deepEqual(lines.map(line => [line.line_number, Number(line.quantity_delivered)]), [[1, 1], [2, 20], [3, 0]]);
    const holds = await ok(admin.from('quote_stock_holds').select('released_at').eq('organization_id', org).eq('quote_id', quoteId));
    assert.ok(holds.length === 2 && holds.every(hold => hold.released_at), 'The quote’s own holds are released by the install');
    const issues = async () => await ok(admin.from('stock_movements').select('id').eq('organization_id', org).eq('movement_type', 'ISSUE'));
    assert.equal((await issues()).length, 2);

    // Replays never deliver twice: the same request returns what was recorded; another store is refused.
    const path = '/stock/installations/' + installationId + '/quote-equipment';
    const replay = await req(path, 'POST', { locationId: store.id, serials: { 1: [serials[0]] } });
    assert.equal(replay.duplicate, true); assert.deepEqual(replay.assetIds, [asset.id]);
    const elsewhere = await req(path, 'POST', { locationId: van.id, serials: { 1: [serials[1]] } }, [409]);
    assert.equal(elsewhere.code, 'QUOTE_INSTALL_ALREADY_RECORDED');
    assert.equal((await issues()).length, 2); assert.equal(await stockOf(inverter.id), 1); assert.equal(await stockOf(cable.id), 30);
    // Someone outside this business sees nothing of it.
    const outsider = await fetch(local + '/api' + path, { headers: { Authorization: 'Bearer ' + reviewer.token, 'X-Organization-ID': org } });
    assert.ok([403, 404].includes(outsider.status), 'Outsider got HTTP ' + outsider.status);

    // Commissioning picks up the installed equipment; an independent second owner accepts; warranty starts.
    const evidence = [{ type: 'SERVICE_RECORD', reference: 'CI installation check' }];
    const commissioning = (await req('/capability-operations/COMMISSIONING/records', 'POST',
      { title: 'CI commissioning', siteId: site.id, installationOrderId: installationId }, [201])).record;
    await req('/capability-operations/COMMISSIONING/records/' + commissioning.id + '/outcome', 'PATCH', { status: 'IN_PROGRESS', outcome: 'CI checks started', evidence });
    const passed = await req('/capability-operations/commissioning/' + commissioning.id + '/tests', 'POST',
      { testCode: 'INSULATION', testName: 'Insulation resistance', isRequired: true, result: 'PASS', evidence, finalize: true }, [201]);
    assert.equal(passed.runStatus, 'PASSED');
    // Staff can preview customer-safe status from the persisted native records.
    // No provider is called and no actual customer receives a message.
    const installUpdate=await req('/customer-messages/options?purpose=INSTALLATION_STATUS_UPDATE&sourceId='+installationId);
    assert.equal(installUpdate.customer.id,customer.id);assert.match(installUpdate.text,/quoted equipment has been recorded as installed/);assert.match(installUpdate.text,/handover is not yet recorded/);
    const beforeAcceptance=await req('/customer-messages/options?purpose=COMMISSIONING_STATUS_UPDATE&sourceId='+commissioning.id);
    assert.equal(beforeAcceptance.customer.id,customer.id);assert.match(beforeAcceptance.text,/Acceptance is still pending/);
    // A synthetic queued notice proves the real scoped, expiring public status
    // projection without using any business number, provider credential or send.
    const statusActor=await ok(admin.from('actors').select('id').eq('auth_user_id',owner.userId).single());
    const statusConnection=await ok(admin.from('integration_connections').insert({organization_id:org,provider_key:'WHATSAPP_BUSINESS',
      connector_key:'ci-status-'+run,display_name:'Synthetic status check',auth_method:'API_KEY',credential_digest:createHash('sha256').update(randomUUID()).digest('hex'),
      credential_ciphertext:'CI-NOT-A-PROVIDER-CREDENTIAL',configuration:{synthetic:true,granted_provider_scopes:['whatsapp_business_messaging']},status:'ACTIVE',
      access_scopes:{read:true,proposed_write:false,execute:false}}).select('id').single());
    const statusContact=await ok(admin.from('communication_contacts').insert({organization_id:org,connection_id:statusConnection.id,channel:'WHATSAPP',
      external_contact_id:'wa:260000000000',customer_id:customer.id,verification_status:'VERIFIED',verified_by_actor_id:statusActor.id,verified_at:new Date().toISOString()}).select('id').single());
    const statusMessage=await ok(admin.from('communication_messages').insert({organization_id:org,connection_id:statusConnection.id,contact_id:statusContact.id,channel:'WHATSAPP',
      direction:'OUTBOUND',message_type:'text',text_body:'Synthetic status check only; never sent',delivery_status:'QUEUED',occurred_at:new Date().toISOString(),
      provenance:{source:'ENERLECTRA_CUSTOMER_NOTICE',actor_id:statusActor.id,notice_purpose:'COMMISSIONING_STATUS_UPDATE',notice_source_id:commissioning.id,customer_id:customer.id,include_status_link:true}}).select('id').single());
    const statusToken=randomBytes(32).toString('base64url');
    await ok(admin.rpc('issue_customer_status_check',{p_org:org,p_actor:statusActor.id,p_message:statusMessage.id,p_hash:createHash('sha256').update(statusToken).digest('hex')}));
    const checkStatus=()=>fetch(local+'/api/public/customer-status/resolve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:statusToken})});
    const currentStatus=await checkStatus();assert.equal(currentStatus.status,200);const publicStatus=await currentStatus.json();
    assert.match(publicStatus.status,/acceptance is still pending/);assert.deepEqual(Object.keys(publicStatus).sort(),['checkedAt','detail','expiresAt','status','title']);


    // Signing into Supabase does not create an application actor. Seed the independent
    // synthetic second owner explicitly; the authenticated acceptance below still uses the real API.
    const actor = await ok(admin.from('actors').insert({ auth_user_id: reviewer.userId, actor_type: 'HUMAN', email: reviewer.email, status: 'ACTIVE' }).select('id').single());
    const ownerRole = await ok(admin.from('memberships').select('role_id').eq('organization_id', org).single());
    const member = await ok(admin.from('memberships').insert({ organization_id: org, actor_id: actor.id, role_id: ownerRole.role_id, status: 'ACTIVE' }).select('id').single());
    await ok(admin.from('membership_roles').upsert({ membership_id: member.id, role_id: ownerRole.role_id }, { onConflict: 'membership_id,role_id' }));
    await req('/capability-operations/commissioning/' + commissioning.id + '/acceptance', 'POST',
      { acceptanceStatement: 'Independently reviewed the checks', evidence }, [200, 201], reviewer);
    const afterAcceptance=await req('/customer-messages/options?purpose=COMMISSIONING_STATUS_UPDATE&sourceId='+commissioning.id);
    assert.match(afterAcceptance.text,/reviewed and accepted/);assert.notEqual(afterAcceptance.version,beforeAcceptance.version);
    const acceptedStatus=await checkStatus();assert.equal(acceptedStatus.status,200);assert.match((await acceptedStatus.json()).status,/reviewed and accepted/);
    await req('/customer-messages/status-links/revoke','POST',{purpose:'COMMISSIONING_STATUS_UPDATE',sourceId:commissioning.id});
    assert.equal((await checkStatus()).status,404);
    await ok(admin.from('communication_messages').update({delivery_status:'FAILED'}).eq('organization_id',org).eq('id',statusMessage.id));


    const equipment = await req('/capability-operations/commissioning/' + commissioning.id + '/equipment', 'POST',
      { assetId: asset.id, warranty: { policyReference: 'CI-MFR-5Y', coverageType: 'Manufacturer warranty', months: 60, evidenceReference: 'CI warranty card' } }, [201]);
    assert.ok(equipment.record);
    const coverage = await ok(admin.from('asset_warranty_coverages').select('coverage_type,starts_on,ends_on,status').eq('organization_id', org).eq('asset_id', asset.id));
    assert.equal(coverage.length, 1); assert.equal(coverage[0].status, 'ACTIVE'); assert.equal(coverage[0].coverage_type, 'Manufacturer warranty');
    // The next enquiry is not a customer. Use the existing inbox prospect step,
    // quote it, decline once, then accept a new quote: no premature conversion.
    // Connected activity requires a same-organization connection for every provider message.
    // Reuse the synthetic, non-executable WhatsApp connection, not a real provider credential.
    const contact=await ok(admin.from('communication_contacts').insert({organization_id:org,connection_id:statusConnection.id,channel:'WHATSAPP',external_contact_id:'wa:260000000001',verification_status:'UNMATCHED'}).select('id').single());
    const initialMessage=await ok(admin.from('communication_messages').insert({organization_id:org,connection_id:statusConnection.id,contact_id:contact.id,channel:'WHATSAPP',direction:'INBOUND',message_type:'text',text_body:'Synthetic enquiry for a controller',occurred_at:new Date().toISOString()}).select('id').single());
    const {partyId}=await req('/communications/contacts/'+contact.id+'/prospect','POST',{name:'CI prospective customer'},[201]);
    const inbox=(await req('/communications/conversations')).conversations.find(c=>c.contactId===contact.id);
    assert.equal(inbox.kind,'PROSPECT');assert.equal(inbox.prospectPartyId,partyId);assert.equal(inbox.customerId,null);
    const source=await req('/sales/quote-enquiry/'+initialMessage.id+'?prospectId='+partyId);
    assert.equal(source.enquiry.id,initialMessage.id);assert.equal(source.enquiry.text,'Synthetic enquiry for a controller');
    const quoteLines=[{description:'CI controller',quantity:1,unitPrice:100}];
    const matchingCustomers=()=>ok(admin.from('customers').select('id,party_id').eq('organization_id',org).eq('party_id',partyId));
    async function presentProspectQuote(decision){
      const id=randomUUID();const saved=await req('/sales/quotes','POST',{id,prospectPartyId:partyId,sourceEnquiryMessageId:initialMessage.id,lines:quoteLines},[201]);
      assert.equal(saved.quote.customer_id,null);assert.equal(saved.quote.prospect_party_id,partyId);assert.equal((await matchingCustomers()).length,0);
      await req('/sales/quotes/'+id+'/status','POST',{status:'SENT'});
      const detail=await req('/sales/quotes/'+id);
      assert.equal(detail.enquiry.id,initialMessage.id);assert.equal(detail.enquiry.text,'Synthetic enquiry for a controller');
      assert.ok(!JSON.stringify(detail.quote).includes('Synthetic enquiry for a controller'));
      const current=detail.quote;
      const issued=await req('/sales/quotes/'+id+'/customer-review','POST',{expectedVersion:current.updated_at},[201]);
      const decisionResponse=await fetch(local+'/api/public/quote-review/decide',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:issued.token,decision,name:'CI prospective customer'})});
      assert.equal(decisionResponse.status,200);assert.equal((await decisionResponse.json()).decision,decision);
      assert.equal((await matchingCustomers()).length,0,'A customer is not created just because a review link has been sent or answered');
      return {id,linkId:issued.review.id};
    }
    const declined=await presentProspectQuote('DECLINED');
    await req('/sales/quotes/'+declined.id+'/customer-review/'+declined.linkId+'/finalize','POST',{},[409]);
    assert.equal((await matchingCustomers()).length,0,'Decline does not convert the prospect');
    const acceptedProspect=await presentProspectQuote('APPROVED');
    const finalized=await req('/sales/quotes/'+acceptedProspect.id+'/customer-review/'+acceptedProspect.linkId+'/finalize','POST',{});
    const canonicalCustomers=await matchingCustomers();assert.equal(canonicalCustomers.length,1);
    assert.equal(finalized.invoice.customer_id,canonicalCustomers[0].id);
    const acceptedDetail=await req('/sales/quotes/'+acceptedProspect.id);
    assert.equal(acceptedDetail.enquiry.id,initialMessage.id);
    const acceptedQuote=acceptedDetail.quote;
    assert.equal(acceptedQuote.status,'ACCEPTED');assert.equal(acceptedQuote.customer_id,canonicalCustomers[0].id);assert.equal(acceptedQuote.prospect_party_id,partyId);
    const rebound=(await req('/communications/conversations')).conversations.find(c=>c.contactId===contact.id);
    assert.equal(rebound.customerId,canonicalCustomers[0].id);assert.equal(rebound.kind,'CUSTOMER');
    const preserved=await ok(admin.from('communication_messages').select('id,contact_id').eq('organization_id',org).eq('id',initialMessage.id).single());
    assert.equal(preserved.contact_id,contact.id);
    const replayQuote=await req('/sales/quotes/'+acceptedProspect.id+'/customer-review/'+acceptedProspect.linkId+'/finalize','POST',{});
    assert.equal(replayQuote.invoice.id,finalized.invoice.id);assert.equal((await matchingCustomers()).length,1);
    await ok(admin.from('integration_connections').update({status:'REVOKED'}).eq('organization_id',org).eq('id',statusConnection.id));
    // Synthetic, matched supplier evidence only, never a provider send. Market
    // stays optional; the owner authorizes carrying one offer into this business.
    marketFixtureStarted=true;
    const marketSupplierEmail='market-supplier-'+run+'@example.invalid';
    const marketSupplier=(await req('/resources/parties','POST',{partyKind:'ORGANIZATION',displayName:'CI Market supplier',email:marketSupplierEmail},[201])).party;
    const future=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
    await ok(admin.from('market_sourcing_requests').insert({id:marketIds.request,buyer_email:owner.email,summary:'CI synthetic offer '+run,status:'OPEN',
      item_model:'CI 6 mm cable',quantity:10,destination_city:'Kabwe',destination_country:'Zambia',need_by:future(10),email_verified_at:new Date().toISOString()}));
    await ok(admin.from('market_sourcing_approvals').insert({id:marketIds.approval,request_id:marketIds.request,approved_by_email:owner.email,
      follow_up_max:0,follow_up_after_days:2,valid_until:new Date(Date.now()+10*86400000).toISOString()}));
    await ok(admin.from('market_sourcing_enquiries').insert({id:marketIds.enquiry,request_id:marketIds.request,supplier_name:'CI Market supplier',
      supplier_email:marketSupplierEmail,reply_token:run.replaceAll('-','').replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16))),
      status:'SENT',approval_id:marketIds.approval,sent_at:new Date().toISOString()}));
    await ok(admin.from('market_sourcing_inbound_emails').insert({id:marketIds.inbound,resend_email_id:randomUUID(),webhook_message_id:'ci-market-'+run,
      match_status:'MATCHED',request_id:marketIds.request,enquiry_id:marketIds.enquiry,from_address:marketSupplierEmail}));
    await ok(admin.from('market_sourcing_quotes').insert({id:marketIds.offer,request_id:marketIds.request,enquiry_id:marketIds.enquiry,inbound_email_id:marketIds.inbound,
      status:'SUPPLIER_STATED',facts:{quantityAvailable:{value:10,source:'email',words:'10 in stock'},deliveredTotal:{value:{amount:200,currency:'ZMW'},source:'email',words:'Delivered total K200'},
        deliveryDate:{value:future(5),source:'email',words:'Delivery by '+future(5)},validUntil:{value:future(2),source:'email',words:'Valid until '+future(2)},declined:false,optOut:false}}));
    const sourced=await req('/stock/market-offers/'+marketIds.offer);
    assert.equal(sourced.offer.deliveredTotal,200);assert.equal(sourced.offer.quantity,10);
    await req('/stock/market-offers/'+marketIds.offer,'GET',undefined,[404],reviewer);
    const purchaseId=randomUUID(),receiptId=randomUUID(),beforeMarketStock=await stockOf(cable.id);
    const purchasePayload={id:purchaseId,supplierId:marketSupplier.id,productId:cable.id,confirmed:true,expectedVersion:sourced.offer.version};
    const purchase=(await req('/stock/market-offers/'+marketIds.offer+'/purchase-order','POST',purchasePayload,[201])).result;
    assert.equal(purchase.status,'DRAFT');assert.equal(Number(purchase.total),200);assert.equal(await stockOf(cable.id),beforeMarketStock);
    assert.equal((await req('/stock/market-offers/'+marketIds.offer+'/purchase-order','POST',purchasePayload,[201])).result.id,purchaseId);
    const origin=await ok(admin.from('market_offer_purchase_origins').select('source_quote_id').eq('organization_id',org).eq('purchase_order_id',purchaseId).single());
    assert.equal(origin.source_quote_id,marketIds.offer);
    const receiptPayload={id:receiptId,locationId:store.id,lines:[{lineNumber:1,quantity:10}],supplierReference:'CI synthetic delivery'};
    await req('/stock/purchase-orders/'+purchaseId+'/receipts','POST',receiptPayload,[409]);
    await req('/stock/purchase-orders/'+purchaseId+'/status','POST',{status:'ORDERED'},[201]);
    assert.equal((await req('/stock/purchase-orders/'+purchaseId+'/receipts','POST',receiptPayload,[201])).result.status,'RECEIVED');
    await req('/stock/purchase-orders/'+purchaseId+'/receipts','POST',receiptPayload,[201]);
    assert.equal(await stockOf(cable.id),beforeMarketStock+10);
    // The funding pack reads the exact existing business records. Linking a whole order
    // is an attributed review, not a loan approval or another stock/payment movement.
    const fundingPath='/sales/quotes/'+quoteId+'/funding-evidence';
    const fundingBefore=await req(fundingPath);
    assert.equal(fundingBefore.organizationId,org);assert.equal(fundingBefore.quote.id,quoteId);
    assert.equal(fundingBefore.basis,'PRIVATE_PROJECT_RECORDS_NOT_LOAN_APPROVAL');
    assert.ok(fundingBefore.invoices.some(item=>item.id===invoice.id&&item.status==='ISSUED'));
    assert.equal(fundingBefore.installation.id,installationId);
    assert.ok(fundingBefore.commissioning.some(item=>item.id===commissioning.id&&item.acceptedAt));
    assert.equal(fundingBefore.purchases.length,0);assert.ok(fundingBefore.candidates.purchaseOrders.some(item=>item.id===purchaseId));
    await req('/sales/quotes/'+randomUUID()+'/funding-evidence','GET',undefined,[404]);
    const stockAtReview=await stockOf(cable.id);
    const linkId=randomUUID(),link={id:linkId,kind:'PURCHASE_ORDER',targetId:purchaseId,confirmed:true};
    await req(fundingPath+'/links','POST',{...link,confirmed:false},[422]);
    await req(fundingPath+'/links','POST',link);
    await req(fundingPath+'/links','POST',link);
    const fundingAfter=await req(fundingPath);
    assert.equal(fundingAfter.purchases.length,1);assert.equal(fundingAfter.purchases[0].id,purchaseId);
    assert.equal(fundingAfter.purchases[0].orderedTotal,200);assert.ok(fundingAfter.purchases[0].receiptRecords.some(item=>item.id===receiptId));
    assert.equal(fundingAfter.purchases[0].relationship,'STAFF_CONFIRMED_WHOLE_ORDER');
    assert.equal(fundingAfter.purchases[0].actualLandedCost,null,'Supplier quote is not actual cost evidence');
    await req('/sales/quotes/'+acceptedProspect.id+'/funding-evidence/links','POST',{...link,id:randomUUID()},[409]);
    await req(fundingPath+'/links','POST',{...link,removeReason:'CI reviewed correction'});
    assert.equal((await req(fundingPath)).purchases.length,0);
    const audit=await ok(admin.from('quote_project_finance_links').select('id,removed_at,removal_reason').eq('organization_id',org).eq('id',linkId).single());
    assert.ok(audit.removed_at);assert.equal(audit.removal_reason,'CI reviewed correction');assert.equal(await stockOf(cable.id),stockAtReview);
    t.diagnostic('Funding evidence: real accepted invoice, installation and independent commissioning, confirmed whole-order link/replay/conflict/correction, no extra money or stock movement.');
    t.diagnostic('Market offer: verified buyer only, exact delivered total, one native draft and receipt, no stock changes until receiving.');
    t.diagnostic('Prospect quoted without conversion; decline preserved the prospect; acceptance created exactly one customer, one invoice and retained the original chat.');
    t.diagnostic('Customer approved on a phone, invoice raised from the approval, one serial installed by ticking it, stock out once, replay safe, commissioned with a 5-year warranty.');
  } finally {
    try { await browser?.close(); }
    finally {
      try {
        if(marketFixtureStarted){
          // Remove only the synthetic Market fixture; the scoped purchase evidence
          // remains in the archived test organization, with no live market activity.
          for(const [table,key] of [['market_sourcing_quotes','offer'],['market_sourcing_inbound_emails','inbound'],['market_sourcing_enquiries','enquiry'],['market_sourcing_approvals','approval'],['market_sourcing_requests','request']])
            await ok(admin.from(table).delete().eq('id',marketIds[key]));
        }
        if (org) {
          const archived = await ok(admin.from('organizations').update({ status: 'ARCHIVED' }).eq('id', org).eq('name', label).select('id,status').single());
          assert.deepEqual(archived, { id: org, status: 'ARCHIVED' });
        }
      } finally {
        for (const person of people) {
          await person.session.auth.signOut({ scope: 'local' });
          if (person.userId) await ok(admin.auth.admin.deleteUser(person.userId));
        }
      }
    }
  }
});
