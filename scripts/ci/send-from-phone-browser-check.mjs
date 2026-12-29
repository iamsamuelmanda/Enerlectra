#!/usr/bin/env node
// With nothing connected, a payment reminder can still go out: the staff member's
// own WhatsApp or SMS opens with the message filled in, and "Yes, I sent it" keeps
// it in the customer's history. No provider is called.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const key = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = '440b7a3b-7ff1-4df3-a26f-cf5237811089';
const customerId = '44b86676-c53d-492e-984f-64c76628fca2';
const obligationId = '44b86676-c53d-492e-984f-64c76628fca3';
const user = { id: '6360a776-a1c4-4314-a479-96cd70dd6c58', email: 'owner@example.invalid', aud: 'authenticated' };
const session = { access_token: 'fixture-only', refresh_token: 'fixture-only', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const text = 'Hello Mwila, this is Sunrise Solar. Your payment of ZMW 350.00 for March instalment is due on 20 Dec 2026.';
const permissions = ['organization.manage','payments.manage', 'customer.read', 'customer.write', 'communication.read', 'communication.send',
  'collection.read', 'collection.write', 'payment.read', 'payment.write', 'work.read', 'work.execute','site.read','work.assign', 'financial.read', 'financial.write'];
const installId='44b86676-c53d-492e-984f-64c76628fca6';
const installRecord={id:installId,organization_id:org,customer_id:customerId,title:'Fixture installation',status:'INSTALLED',details:{},evidence:[],created_at:new Date().toISOString(),updated_at:new Date().toISOString()};
const installText='Hello Mwila, this is Sunrise Solar. Your installation work has been recorded as complete. Testing and handover are separate steps.';
const paymentId = '44b86676-c53d-492e-984f-64c76628fca4';
const caseId = '44b86676-c53d-492e-984f-64c76628fca5';
const paidText = 'Hello Chanda, this is Sunrise Solar. We have recorded your payment of ZMW 100.00. Token delivery has not been confirmed. Please reply if you need help.';
const tokenCase = { id: caseId, organization_id: org, customer_id: customerId, category: 'Token not received', priority: 'HIGH', status: 'OPEN',
  title: 'Paid ZMW 100.00, no token yet: Chanda Mulenga (KBW-014)', owner_id: '6360a776-a1c4-4314-a479-96cd70dd6c58', due_at: new Date(Date.now() + 20 * 60000).toISOString(),
  details: { source: 'PAYGO_TOKEN_WATCH', paygo_payment_id: paymentId, description: 'The customer paid ZMW 100.00 and no token has been recorded as sent.' },
  evidence: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
const natives = [['COLLECTIONS', 'Collections'], ['CUSTOMER_MANAGEMENT', 'Customers'], ['CUSTOMER_SUPPORT', 'Customer support'],['INSTALLATION','Installation']]
  .map(([k, label]) => ({ kind: 'NATIVE', key: k, label, authorized: true, enabled: true, readiness: 'AVAILABLE' }));
const obligation = { id: obligationId, organization_id: org, customer_id: customerId, description: 'March instalment', amount_due: 350,
  amount_allocated: 0, currency: 'ZMW', due_at: '2026-12-20T00:00:00Z', status: 'OPEN', customer: { id: customerId, name: 'Mwila Banda' },
  created_at: '2026-12-01T08:00:00Z', updated_at: '2026-12-01T08:00:00Z' };

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  for (const [width, height] of [[390, 844], [1280, 900]]) {
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
    const recorded = [];const businessSends=[];let statusChecks=0;let customerState='Installation is in progress.';const statusToken='s'.repeat(43);
    let optedOutOfWhatsApp = false;
    await context.addInitScript(({ key, session, org }) => {
      localStorage.setItem(key, JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId', org);
    }, { key, session, org });
    await context.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === authOrigin && url.pathname.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const base = { organizationId: org, items: [], records: [], customers: [], obligations: [], attempts: [], allocations: [], events: [], reminders: [], visits: [], replies: [], total: 0 };
      if (url.pathname === '/api/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: org, name: 'Sunrise Solar', roles: ['OWNER'] }] } });
      if (url.pathname === '/api/organization/context') return route.fulfill({ json: { organizationId: org, permissions, canManage: true,
        operatingContext: { profileName: 'Solar', capabilities: natives.map(x => x.key), profileConfiguration: {} },
        capabilityActivation: natives.map(({ key }) => ({ key, state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [], explanation: 'Fixture' })) } });
      if (url.pathname === '/api/workspace/capabilities') return route.fulfill({ json: { organizationId: org, capabilities: [], registry: { entries: natives, connections: [] } } });
      if (url.pathname === '/api/collections/obligations') return route.fulfill({ json: { obligations: [obligation] } });
      if (url.pathname === '/api/collections/obligations/' + obligationId) return route.fulfill({ json: { obligation, attempts: [], allocations: [], events: [], reminders: [] } });
      if (url.pathname === '/api/capability-operations/CUSTOMER_SUPPORT/records') return route.fulfill({ json: { actorId: user.id, records: [tokenCase], page: 1, pageSize: 50, total: 1 } });
      if(url.pathname==='/api/capability-operations/INSTALLATION/records')return route.fulfill({json:{actorId:user.id,records:[installRecord],page:1,pageSize:50,total:1}});
      if(url.pathname==='/api/customer-messages/options'&&url.searchParams.get('purpose')==='INSTALLATION_STATUS_UPDATE'){
        assert.equal(url.searchParams.get('sourceId'),installId);
        return route.fulfill({json:{purpose:'INSTALLATION_STATUS_UPDATE',sourceId:installId,version:'c'.repeat(64),organizationId:org,canShareStatus:true,hasStatusLink:false,
          customer:{id:customerId,name:'Mwila Banda',phone:'+26097••• 4567',operator:'AIRTEL'},text:installText,
          channels:[{channel:'SMS',available:false,reason:'SMS_PROVIDER_NOT_CONNECTED'},{channel:'WHATSAPP',available:true,reason:null,mode:'WHATSAPP_TEXT',recipientPhone:'+26097••• 4567'}],
          optOuts:[],withinHours:true,fromPhone:{available:false,reason:null,whatsappUrl:null,smsUrl:null}}});
      }
      if (url.pathname === '/api/customer-messages/options' && url.searchParams.get('purpose') === 'PAYGO_PAYMENT_RECEIVED') {
        assert.equal(url.searchParams.get('sourceId'), paymentId);
        const encoded = encodeURIComponent(paidText);
        return route.fulfill({ json: { purpose: 'PAYGO_PAYMENT_RECEIVED', sourceId: paymentId,version:'b'.repeat(64),organizationId:org,
          customer: { id: customerId, name: 'Chanda Mulenga', phone: '+26097••• 4567', operator: 'AIRTEL' }, text: paidText,
          channels: [{ channel: 'SMS', available: false, reason: 'SMS_PROVIDER_NOT_CONNECTED' }, { channel: 'WHATSAPP', available: false, reason: 'WHATSAPP_NOT_CONNECTED_FOR_SENDING' }],
          optOuts: [], withinHours: true, fromPhone: { available: true, reason: null, whatsappUrl: 'https://wa.me/260971234567?text=' + encoded, smsUrl: 'sms:+260971234567?body=' + encoded } } });
      }
      if (url.pathname === '/api/customer-messages/options') {
        assert.equal(url.searchParams.get('purpose'), 'COLLECTION_PAYMENT_REMINDER');
        const encoded = encodeURIComponent(text);
        return route.fulfill({ json: { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: obligationId,version:'a'.repeat(64),organizationId:org,
          customer: { id: customerId, name: 'Mwila Banda', phone: '+26097••• 4567', operator: 'AIRTEL' }, text,
          channels: [{ channel: 'SMS', available: false, reason: 'SMS_PROVIDER_NOT_CONNECTED' }, { channel: 'WHATSAPP', available: false, reason: 'WHATSAPP_NOT_CONNECTED_FOR_SENDING' }],
          optOuts: [], withinHours: true,
          fromPhone: { available: true, reason: null, whatsappUrl: optedOutOfWhatsApp ? null : 'https://wa.me/260971234567?text=' + encoded, smsUrl: 'sms:+260971234567?body=' + encoded } } });
      }
      if (url.pathname === '/api/customer-messages/sent-from-phone') {
        const body = req.postDataJSON(); recorded.push(body);
        assert.deepEqual(Object.keys(body).sort(), ['channel', 'expectedVersion', 'idempotencyKey', 'purpose', 'sourceId']);
        return route.fulfill({ status: 201, json: { message: { id: 'm1' }, sentFromPhone: true } });
      }
      if(url.pathname==='/api/customer-messages/send'){
        const body=req.postDataJSON();assert.equal(body.purpose,'INSTALLATION_STATUS_UPDATE');assert.equal(body.sourceId,installId);
        assert.equal(body.channel,'WHATSAPP');assert.equal(body.expectedVersion,'c'.repeat(64));assert.equal(body.includeStatusLink,true);assert.equal(body.idempotencyKey,'notice:'+'c'.repeat(64)+':WHATSAPP:status');
        businessSends.push(body);return route.fulfill({status:201,json:{message:{id:'business-fixture',delivery_status:'SENT'},providerAccepted:true}});
      }
      if (req.method() !== 'GET') return route.abort();
      return route.fulfill({ json: base });
    });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    // The phone apps are not opened in the test: record the link instead of navigating.
    await page.addInitScript(() => {
      window.__opened = [];
      document.addEventListener('click', (event) => {
        const link = event.target instanceof Element ? event.target.closest('a[href^="https://wa.me/"],a[href^="sms:"]') : null;
        if (link) { event.preventDefault(); window.__opened.push(link.getAttribute('href')); }
      }, true);
    });
    await page.goto(origin + '/workspace/capabilities/COLLECTIONS');
    await page.getByRole('button', { name: 'History and reminders' }).first().click();
    await page.getByRole('button', { name: 'Send a payment reminder' }).click();
    const box = page.getByRole('region', { name: 'Send a payment reminder' });
    await box.getByText(text).waitFor();
    await box.getByText('Send it from your phone', { exact: true }).waitFor();
    assert.equal(await box.getByText(/Settings › Connections/).count(), 0, 'No dead end pointing at Settings');
    await box.getByText(/Business-number sending isn’t available for this update/).waitFor();
    assert.equal(await box.getByRole('button', { name: 'Send message' }).count(), 0, 'No dead automatic send button');

    await box.getByRole('link', { name: 'Open in WhatsApp' }).click();
    assert.equal((await page.evaluate(() => window.__opened))[0], 'https://wa.me/260971234567?text=' + encodeURIComponent(text));
    await box.getByText('Did you send it from your phone?').waitFor();
    await box.getByRole('button', { name: 'Not yet' }).click();
    assert.equal(recorded.length, 0, 'Nothing is recorded until the staff member confirms');

    await box.getByRole('link', { name: 'Open in SMS' }).click();
    assert.match((await page.evaluate(() => window.__opened))[1], /^sms:\+260971234567\?body=/);
    await box.getByRole('button', { name: 'Yes, I sent it' }).click();
    await box.getByText('Recorded as sent from your phone. Delivery is not verified.').waitFor();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].channel, 'SMS');
    assert.equal(recorded[0].sourceId, obligationId);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no horizontal overflow');
    if (process.env.PHONE_SHOT_DIR) await page.screenshot({ path: process.env.PHONE_SHOT_DIR + '/send-from-phone-' + width + '.png' });

    // A customer who opted out of WhatsApp gets only the SMS link.
    optedOutOfWhatsApp = true;
    await box.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Send a payment reminder' }).click();
    await page.getByRole('region', { name: 'Send a payment reminder' }).getByRole('link', { name: 'Open in SMS' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Open in WhatsApp' }).count(), 0);

    // Paid but no token: the case the watch opened lets staff reassure the customer from their phone.
    await page.goto(origin + '/workspace/capabilities/CUSTOMER_SUPPORT');
    await page.getByText('Paid ZMW 100.00, no token yet: Chanda Mulenga (KBW-014)').first().waitFor();
    const tell = page.getByRole('button', { name: 'Tell the customer their payment is recorded' });
    if (!await tell.count()) await page.getByRole('button', { name: 'View details' }).first().click();
    await tell.click();
    const paidBox = page.getByRole('region', { name: 'Tell the customer their payment is recorded' });
    await paidBox.getByText(paidText).waitFor();
    await paidBox.getByRole('link', { name: 'Open in WhatsApp' }).click();
    await paidBox.getByRole('button', { name: 'Yes, I sent it' }).click();
    await paidBox.getByText('Recorded as sent from your phone. Delivery is not verified.').waitFor();
    assert.equal(recorded.at(-1).purpose, 'PAYGO_PAYMENT_RECEIVED');
    assert.equal(recorded.at(-1).sourceId, paymentId);
    if (process.env.PHONE_SHOT_DIR) await page.screenshot({ path: process.env.PHONE_SHOT_DIR + '/token-case-' + width + '.png' });
    await page.goto(origin+'/workspace/capabilities/INSTALLATION?recordId='+installId,{waitUntil:'domcontentloaded'});
    const update=page.getByRole('button',{name:'Tell the customer about installation'});
    await update.waitFor();await update.click();
    const updateBox=page.getByRole('region',{name:'Tell the customer about installation'});
    await updateBox.getByText(installText).waitFor();
    assert.equal(businessSends.length,0);
    await updateBox.getByRole('checkbox',{name:'Include a private link to check the latest status for 7 days.'}).check();
    assert.equal(businessSends.length,0);
    await updateBox.getByRole('button',{name:'Send message'}).click();
    await updateBox.getByText('Accepted by the WhatsApp provider.').waitFor();
    assert.equal(businessSends.length,1);
    // Customer opens only the private status page, no staff account, raw identifier
    // or quote-review token. Re-check returns the newly recorded state.
    const customerContext=await browser.newContext({viewport:{width,height},serviceWorkers:'block'});
    await customerContext.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/api/public/customer-status/resolve'){
        assert.equal(req.method(),'POST');assert.deepEqual(req.postDataJSON(),{token:statusToken});assert.equal(req.headers().authorization,undefined);
        statusChecks++;return route.fulfill({json:{title:'Installation status',status:customerState,detail:null,checkedAt:'2026-12-27T00:00:00Z',expiresAt:'2027-01-03T00:00:00Z'}});
      }
      if(url.pathname.startsWith('/api/'))return route.abort();
      return route.continue();
    });
    const customerPage=await customerContext.newPage();
    await customerPage.goto(origin+'/customer-update#'+statusToken,{waitUntil:'domcontentloaded'});
    await customerPage.getByRole('heading',{name:'Installation status'}).waitFor();
    await customerPage.getByText('Installation is in progress.').waitFor();
    assert.equal(new URL(customerPage.url()).hash,'');assert.equal(new URL(customerPage.url()).search,'');
    customerState='Installation handover is recorded as complete.';
    await customerPage.getByRole('button',{name:'Check latest status'}).click();
    await customerPage.getByText('Installation handover is recorded as complete.').waitFor();
    assert.ok(statusChecks>=2);
    await customerContext.close();

    assert.deepEqual(errors, []);
    await context.close();
  }
} finally { await browser.close(); }
console.log('Send from my phone: payment reminder and paid-but-no-token reassurance open WhatsApp or SMS with the message filled in, is saved on confirmation only, respects opt-outs, and an unauthenticated customer can reopen a private status check on phone and desktop.');
