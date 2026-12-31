#!/usr/bin/env node
// Start with a tool or start with a job: open Gmail from Tools, turn an enquiry into a quote, and answer
// the customer from that quote. Synthetic intercepted records; nothing is sent anywhere.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const base = process.env.BASE_URL || 'http://127.0.0.1:4191'; assert.equal(new URL(base).hostname, '127.0.0.1');
const auth = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(auth).hostname.split('.')[0] + '-auth-token';
const id = n => 'bbbbbbbb-0000-4000-8000-' + String(n).padStart(12, '0');
const [org, connection, newContact, party, enquiryId, knownContact, customer, knownMessage, whatsapp] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);
const user = { id: id(10), aud: 'authenticated', role: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user };
const owner = ['organization.read', 'organization.manage','payments.manage', 'sales.read', 'sales.write', 'customer.read', 'customer.write', 'site.read', 'site.write', 'communication.read', 'communication.send', 'relationship.read', 'relationship.write', 'recommendation.read'];
const keys = ['SALES', 'CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT'];
const at = new Date().toISOString();
const pawapayAccount = id(70);
const shot = async (page, name) => { if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/tools-ws-' + name + '.png', fullPage: true }); };
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });

async function open(width, permissions, { broken = false, mixed = false, pawapay = false, allTools = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
  const state = { prospects: [], links: [], quotes: [], sent: [], quote: null, lines: [], party: null };
  const canManage = permissions.includes('organization.manage');
  const gmail = { key: 'google.gmail', label: 'Gmail inbox', providerKey: 'GOOGLE_WORKSPACE', connectionId: connection, connectionName: 'Office', rendererKey: 'connected-records',
    resourceKeys: ['gmail_messages'], access: 'READ', canReply: true, requiredPermission: 'communication.read', lastSyncAt: at };
  const wa = { key: 'whatsapp.inbox', label: 'WhatsApp inbox', providerKey: 'WHATSAPP_BUSINESS', connectionId: whatsapp, connectionName: 'Office WhatsApp', rendererKey: 'connected-records', resourceKeys: ['whatsapp_messages'], access: 'READ', canReply: true, requiredPermission: 'communication.read', lastSyncAt: at };
  const messageTools = mixed || allTools ? [gmail, wa] : [gmail];
  if (allTools) messageTools.push(
    ...[
      ['google.sheets', 'Google Sheets', 'GOOGLE_WORKSPACE', 'google_sheets'],
      ['google.calendar', 'Google Calendar', 'GOOGLE_WORKSPACE', 'google_calendar'],
      ['pawapay.collection', 'pawaPay', 'PAWAPAY_MOBILE_MONEY', 'payment_requests'],
      ['sms.send', 'Africa’s Talking SMS', 'AFRICAS_TALKING_SMS', 'sms_messages'],
      ['victron.monitoring', 'Victron', 'VICTRON_VRM', 'equipment_monitoring'],
      ['deye.monitoring', 'Deye', 'DEYE_CLOUD', 'equipment_monitoring'],
    ].map(([key, label, providerKey, resource], i) => ({ ...gmail, key, label, providerKey, connectionId: id(20 + i), connectionName: '', resourceKeys: [resource], requiredPermission: 'organization.read' }))
  );
  await context.addInitScript(({ storageKey, session, org }) => { localStorage.setItem(storageKey, JSON.stringify(session)); sessionStorage.setItem('enerlectra.activeOrganizationId', org); }, { storageKey, session, org });
  await context.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname, json = data => route.fulfill({ json: data });
    if (u.origin === auth && p.startsWith('/auth/v1/')) return json(user);
    if (u.origin !== base) return route.abort();
    if (!p.startsWith('/api/')) return route.continue();
    if (pawapay && p === '/api/integrations/connections/jobs') return json({ organizationId: org, jobs: [{ key: 'GET_PAID', title: 'Your customers pay you', example: 'A customer pays by mobile money.', workAreas: ['COLLECTIONS'],
      freeWay: { title: 'Record payments', how: 'Upload your statement.', status: 'AVAILABLE' }, tools: [{ key: 'pawapay', providerKey: 'PAWAPAY_MOBILE_MONEY', name: 'Mobile money collection (pawaPay)',
        adds: 'Collects payments.', setup: 'WITH_HELP', steps: [], whoPays: 'Your business pays its own pawaPay account.', status: 'AVAILABLE', state: 'CONNECTED', connectionId: pawapayAccount }] }] });
    if (pawapay && p === '/api/integrations/connections/catalogue') return json({ categories: [{ key: 'MOBILE_MONEY', label: 'Payments', description: '' }],
      integrations: [{ providerKey: 'PAWAPAY_MOBILE_MONEY', name: 'pawaPay', category: 'MOBILE_MONEY', connectionMethod: 'fixture', availability: 'SETUP_REQUIRED', capabilities: [], description: '' }] });
    if (pawapay && p === '/api/integrations/connections') return json({ organizationId: org, connections: [{ id: pawapayAccount, organization_id: org, connector_key: 'pawapay', provider_key: 'PAWAPAY_MOBILE_MONEY',
      display_name: 'pawaPay', status: 'ACTIVE', sync_status: 'HEALTHY', data_categories: ['payments'], access_scopes: { read: true, proposed_write: state.canAsk === true, execute: false },
      configuration: { environment: 'sandbox', account_verified: true, enabled_operators: ['airtel', 'mtn', 'zamtel'] } }] });
    if (pawapay && p === '/api/integrations/connections/' + pawapayAccount + '/scopes') {
      assert.deepEqual([req.method(), req.postDataJSON()], ['PUT', { accessScopes: { read: true, proposed_write: true } }]);
      state.canAsk = true; return json({ connection: { id: pawapayAccount } });
    }
    if (pawapay && p === '/api/integrations/connections/' + pawapayAccount + '/pawapay/collections') return json({ collections: [] });
    if (p === '/api/onboarding/organizations') return json({ organizations: [{ id: org, name: 'Fixture Solar', roles: [canManage ? 'OWNER' : 'MEMBER'] }] });
    if (p === '/api/organization/context') return json({ organizationId: org, canManage, permissions, capabilityActivation: keys.map(key => ({ key, state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [], explanation: 'Fixture' })), operatingContext: { profileName: 'Installer', capabilities: keys, capabilityConfiguration: {}, capabilityStatuses: Object.fromEntries(keys.map(key => [key, 'ENABLED'])), policies: {} } });
    if (p === '/api/workspace/capabilities') return json({ organizationId: org, capabilities: messageTools, registry: { connectionsVisible: true,
      entries: [...keys.map(key => ({ key, label: key, kind: 'NATIVE', enabled: true, authorized: true, readiness: 'AVAILABLE' })), ...messageTools.map(item => ({ ...item, kind: 'CONNECTED', enabled: true, authorized: true, readiness: 'AVAILABLE' }))],
      connections: broken ? [{ connectionId: whatsapp, providerKey: 'WHATSAPP_BUSINESS', displayName: 'WhatsApp Business', status: 'ERROR', readiness: 'NOT_AVAILABLE', grantedRead: true, availableCapabilityKeys: [], missingRequirements: [] }] : [] } });
    if (allTools && p === '/api/integrations/connected-apps') return json({canManage: true, apps: [{id:id(27), name:'Fixture MCP', status:'ACTIVE', tools:[{name:'search',title:'Search',enabled:true,readsOnly:true}]}]});
    if (mixed && p === '/api/communications/conversations') {
      const chat = (channel, name, body, contactId) => ({
        key: 'contact:' + contactId + ':' + channel, kind: 'NEW_CONTACT', name, phone: null,
        customerId: null, contactId, channels: [channel], replyContacts: { [channel]: contactId },
        last: { text: body, direction: 'INBOUND', channel, status: 'RECEIVED', at }, needsReply: true,
      });
      return json({ conversations: [], newContacts: [chat('WHATSAPP', 'WhatsApp fixture', 'WhatsApp fixture message', id(11)), chat('SMS', 'SMS fixture', 'SMS fixture message', id(12))],
        syncWarnings: [{connectionId: id(13), kind: 'SMS_PHONE_SILENT', since: null}], smsMode: 'CONNECTED' });
    }
    if (p === '/api/communications/messages') {
      if (mixed && u.searchParams.get('channel') === 'WHATSAPP') return json({ messages: [{ id: id(14), channel: 'WHATSAPP', direction: 'INBOUND', text_body: 'WhatsApp fixture message', delivery_status:'RECEIVED', occurred_at: at }] });

      assert.equal(u.searchParams.get('channel'), 'EMAIL');
      const contact = { id: newContact, channel: 'EMAIL', external_contact_id: 'email:mwila99@example.test', display_name: null, verification_status: 'UNMATCHED', customer_id: null, prospect_party_id: state.party };
      const enquiry = { id: enquiryId, connection_id: connection, contact_id: newContact, contact, channel: 'EMAIL', direction: 'INBOUND', message_type: 'email', occurred_at: at, delivery_status: 'RECEIVED', text_body: 'Please quote a 5 kVA system for my shop.', content: { subject: 'Solar for my shop', from: 'Mwila Phiri <mwila99@example.test>', to: 'office@example.test' } };
      const known = { ...enquiry, id: knownMessage, contact_id: knownContact, text_body: 'Two more panels please.', content: { ...enquiry.content, subject: 'More panels', from: 'Kabwe Farms <farm@example.test>' }, contact: { ...contact, id: knownContact, verification_status: 'VERIFIED', customer_id: customer, prospect_party_id: undefined, customer: { id: customer, name: 'Kabwe Farms' } } };
      if (u.searchParams.get('contactId')) {
        assert.equal(u.searchParams.get('contactId'), newContact, 'The quote shows only its own customer’s emails');
        return json({ nextBefore: null, messages: [...state.sent.map((mail, i) => ({ ...enquiry, id: id(50 + i), direction: 'OUTBOUND', text_body: mail.body, delivery_status: 'SENT' })), enquiry] });
      }
      return json({ nextBefore: null, messages: [enquiry, known] });
    }
    if (p === '/api/communications/contacts/' + newContact + '/prospect') { state.prospects.push(req.postDataJSON()); state.party = party; return json({ partyId: party }); }
    if (p === '/api/communications/contacts/' + newContact + '/link') { state.links.push(req.postDataJSON()); return json({ contact: { id: newContact } }); }
    if (p === '/api/resources/parties/' + party) return json({ party: { id: party, display_name: 'Mwila Phiri', party_kind: 'PERSON' }, organizationId: org, relationships: [], associations: [] });
    if (p === '/api/resources/customers') return json({ customers: [{ id: customer, name: 'Kabwe Farms', status: 'ACTIVE' }], organizationId: org, total: 1 });
    if (p.startsWith('/api/sales/quote-enquiry/')) {
      const forKnown = p.endsWith(knownMessage);
      assert.equal(u.searchParams.get(forKnown ? 'customerId' : 'prospectId') ?? u.searchParams.get('customerId'), forKnown ? customer : state.links.length ? customer : party);
      return json({ organizationId: org, enquiry: { id: p.split('/').pop(), channel: 'EMAIL', text: 'Please quote a 5 kVA system for my shop.', at, connectionId: connection, contactId: newContact } });
    }
    if (p === '/api/sales/summary') return json({ quotes: state.quote ? [state.quote] : [], invoices: [], outstanding: 0, canWrite: true, vat: { standard: 16, products: {}, choices: [{ code: 'A', label: 'Standard VAT, 16%', rate: 16 }, { code: 'C3', label: 'Zero-rated, 0%', rate: 0 }, { code: 'D', label: 'Exempt, no VAT', rate: 0 }] } });
    if (p === '/api/sales/quotes' && req.method() === 'POST') {
      const b = req.postDataJSON(); state.quotes.push(b);
      state.quote = { id: b.id, quote_number: 'Q-0001', customer_id: null, prospect_party_id: party, prospectName: 'Mwila Phiri', site_id: null, status: 'DRAFT', currency: 'ZMW', total: 40000, subtotal: 40000, tax_total: 0, updated_at: at };
      state.lines = [{ line_number: 1, description: '5 kVA system', quantity: 1, unit_price: 40000, tax_rate: 0, line_subtotal: 40000, line_tax: 0 }];
      return json({ quote: state.quote });
    }
    if (state.quote && p === '/api/sales/quotes/' + state.quote.id) return json({ quote: state.quote, lines: state.lines, enquiry: { id: enquiryId, channel: 'EMAIL', text: 'Please quote a 5 kVA system for my shop.', at, connectionId: connection, contactId: newContact } });
    if (p.endsWith('/customer-review')) return json({ reviews: [] });
    if (p === '/api/communications/gmail/' + connection + '/reply/' + enquiryId) return json({ to: 'mwila99@example.test', subject: 'Re: Solar for my shop' });
    if (p === '/api/communications/gmail/' + connection + '/send') { state.sent.push(req.postDataJSON()); return json({ message: { id: id(60), delivery_status: 'SENT' } }); }
    if (p.includes('/send')) assert.fail('Unexpected message ' + p);
    return json({ organizationId: org, items: [], records: [], customers: [], sites: [], assets: [], parties: [], members: [], links: [], contacts: [], cues: [], apps: [], total: 0 });
  });
  const page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(12000);
  return { page, context, state, errors };
}
const noOverflow = async page => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No sideways scrolling');

try {
  // Setup lives in Settings. Home only opens tools that are already allowed, and never shows a setup form.
  await Promise.all([390, 1280].map(async width => {
    const { page, context, errors } = await open(width, owner, { pawapay: true });
    await page.goto(base + '/workspace', { waitUntil: 'domcontentloaded' });
    const home = page.getByRole('region', { name: 'Tools', exact: true });
    await home.getByRole('button', { name: 'Gmail' }).waitFor();
    assert.equal(await home.getByText(/Connect a tool|Fix it|API token/).count(), 0, 'No setup on Home');
    await page.goto(base + '/workspace/settings/connections?tool=pawapay', { waitUntil: 'domcontentloaded' });
    const tools = page.locator('#workspace-content');
    // An account connected without payment requests says so, and the owner turns them on there.
    await tools.getByText('This workspace can’t ask customers to pay through pawaPay yet.').waitFor();
    await noOverflow(page); await shot(page, 'pawapay-off-' + width);
    await tools.getByRole('button', { name: 'Turn on payment requests' }).click();
    // Asking a customer to pay is work, so Settings only points to where it happens.
    await tools.getByRole('link', { name: 'Payment follow-ups' }).waitFor();
    assert.equal(await tools.getByLabel(/Amount|Customer/).count(), 0);
    assert.equal(await tools.getByRole('button', { name: 'Turn on payment requests' }).count(), 0);
    const address = await tools.locator('code').first().evaluate(node => { const card = node.closest('.panel').getBoundingClientRect(); return node.getBoundingClientRect().right <= card.right; });
    assert.ok(address, 'The callback address stays inside its card');
    assert.deepEqual(errors, []); await context.close();
  }));
  await Promise.all([390, 1280].map(async width => {
    const { page, context, state, errors } = await open(width, owner, { broken: true });
    await page.goto(base + '/workspace', { waitUntil: 'domcontentloaded' });
    const menu = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button');
    await menu.nth(2).waitFor();
    assert.deepEqual((await menu.allInnerTexts()).map(text => text.trim()), ['Home', 'Ellie', 'More'], 'Ellie stays in the middle');
    const tools = page.getByRole('region', { name: 'Tools', exact: true });
    await tools.getByText('WhatsApp Business').waitFor();
    assert.equal(await tools.getByRole('link', { name: 'Open in Settings' }).getAttribute('href'), '/workspace/settings/connections?tool=whatsapp', 'A tool is fixed in Settings');
    assert.equal(await tools.getByText(/coming soon/i).count(), 0);
    await noOverflow(page); await shot(page, 'list-' + width);
    await tools.getByRole('button', { name: 'Gmail', exact: true }).click();
    await page.getByText('Solar for my shop').click();
    await page.getByRole('button', { name: 'Prepare quote' }).first().click();
    const who = page.getByRole('group', { name: 'Who is this quote for?' });
    assert.equal(await who.getByLabel('Someone new').inputValue(), 'Mwila Phiri');
    assert.equal(state.prospects.length, 0, 'Nothing is saved until staff say who it is');
    await noOverflow(page); await shot(page, 'email-' + width);
    await who.getByRole('button', { name: 'Save and prepare quote' }).click();
    await page.getByRole('heading', { name: 'Write a quote' }).waitFor();
    await page.getByRole('complementary', { name: 'Original enquiry' }).getByText('Please quote a 5 kVA system').waitFor();
    assert.deepEqual(state.prospects, [{ name: 'Mwila Phiri' }]);
    await page.getByLabel(/^Description/).first().fill('5 kVA system');
    await page.getByLabel(/^Unit price/).first().fill('40000');
    await page.getByRole('button', { name: 'Save quote' }).click();
    if (!await page.getByText(/QUOTE Q-0001/).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Open', exact: true }).first().click();
    assert.equal(state.quotes[0].prospectPartyId, party); assert.equal(state.quotes[0].sourceEnquiryMessageId, enquiryId);
    await page.getByRole('button', { name: 'Continue on email' }).click();
    const talk = page.getByRole('region', { name: 'Customer conversation' });
    await talk.getByText('Please quote a 5 kVA system').waitFor();
    await talk.getByRole('button', { name: 'Reply with this quote' }).click();
    assert.equal(await talk.getByLabel('To (email address)').inputValue(), 'mwila99@example.test');
    assert.match(await talk.getByLabel('Message').inputValue(), /Q-0001[\s\S]*5 kVA system/);
    assert.equal(state.sent.length, 0, 'Nothing is sent until staff press Send');
    await noOverflow(page); await shot(page, 'quote-' + width);
    await talk.getByRole('button', { name: /Send email/ }).click();
    await talk.getByText('Email sent.').waitFor();
    assert.equal(state.sent.length, 1); assert.equal(state.sent[0].replyToId, enquiryId);
    assert.ok(page.url().includes('/capabilities/SALES'), 'The whole reply happens inside the quote');
    assert.deepEqual(errors, []); await context.close();
  }).concat([(async () => {
    // Someone already in the records is linked, not saved twice; a known customer goes straight to the quote.
    const { page, context, state, errors } = await open(1280, owner);
    await page.goto(base + '/workspace/messages/google.gmail?connection=' + connection, { waitUntil: 'domcontentloaded' });
    await page.getByText('Solar for my shop').click();
    await page.getByRole('button', { name: 'Prepare quote' }).first().click();
    const who = page.getByRole('group', { name: 'Who is this quote for?' });
    await who.getByRole('button', { name: /Find/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Kabwe Farms/ }).first().click();
    await who.getByRole('button', { name: 'Use this customer' }).click();
    await page.getByRole('heading', { name: 'Write a quote' }).waitFor();
    assert.deepEqual(state.links, [{ customerId: customer }]); assert.equal(state.prospects.length, 0);
    await page.goto(base + '/workspace/messages/google.gmail?connection=' + connection, { waitUntil: 'domcontentloaded' });
    await page.getByText('More panels', { exact: true }).click();
    await page.locator('details[open]').getByRole('button', { name: 'Prepare quote' }).click();
    await page.getByRole('heading', { name: 'Write a quote' }).waitFor();
    assert.equal(state.prospects.length, 0); assert.deepEqual(errors, []); await context.close();
  })(), (async () => {
    // Staff who can only read messages get the tool, but no quote button and nothing about connecting.
    const { page, context, errors } = await open(390, ['organization.read', 'communication.read'], { broken: true });
    await page.goto(base + '/workspace', { waitUntil: 'domcontentloaded' });
    const tools = page.getByRole('region', { name: 'Tools', exact: true });
    await tools.getByRole('button', { name: 'Gmail', exact: true }).waitFor();
    assert.equal(await tools.getByRole('link').count(), 0);
    await tools.getByRole('button', { name: 'Gmail', exact: true }).click();
    await page.getByText('Solar for my shop').click();
    await page.getByText('Please quote a 5 kVA system for my shop.').last().waitFor();
    assert.equal(await page.getByRole('button', { name: 'Prepare quote' }).count(), 0);
    assert.deepEqual(errors, []); await context.close();
  })()]));
  await Promise.all([390, 768, 1280].map(async width => {
    const { page, context, errors } = await open(width, owner, { mixed: true });
    const home = async () => {
      await page.goto(base + '/workspace', { waitUntil: 'domcontentloaded' });
      return page.getByRole('region', { name: 'Tools', exact: true });
    };
    let tools = await home();
    await tools.getByRole('button', { name: 'Gmail', exact: true }).click();
    await page.getByRole('heading', { name: 'Gmail', exact: true }).waitFor();
    await page.getByText('Solar for my shop').waitFor();
    assert.equal(await page.getByRole('navigation', { name: 'Message sources' }).count(), 0);
    assert.equal(await page.getByRole('link', { name: /WhatsApp|Call and meeting notes/ }).count(), 0);
    await noOverflow(page); await shot(page, 'gmail-only-' + width);
    tools = await home();
    await tools.getByRole('button', { name: 'WhatsApp Business', exact: true }).click();
    await page.getByRole('heading', { name: 'WhatsApp Business', exact: true }).waitFor();
    await page.getByRole('button', { name: /WhatsApp fixture message/ }).click();
    await page.getByLabel('Message by WhatsApp').waitFor();
    assert.equal(await page.getByRole('navigation', { name: 'Message sources' }).count(), 0);
    assert.equal(await page.getByText('SMS fixture message', { exact: true }).count(), 0);
    assert.equal(await page.getByText(/Your business phone has stopped syncing/).count(), 0);
    assert.equal(await page.getByRole('link', { name: /Gmail|Call and meeting notes/ }).count(), 0);
    await noOverflow(page); await shot(page, 'whatsapp-only-' + width);
    tools = await home();
    await tools.getByRole('button', { name: 'Messages', exact: true }).click();
    await page.getByRole('heading', { name: 'Messages', exact: true }).waitFor();
    const sources = page.getByRole('navigation', { name: 'Message sources' });
    await sources.getByRole('link', { name: /WhatsApp Business/ }).waitFor();
    await sources.getByRole('link', { name: /Gmail/ }).waitFor();
    await page.getByText('SMS fixture message', { exact: true }).waitFor();
    await page.getByText('WhatsApp fixture message', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Call and meeting notes' }).waitFor();
    await noOverflow(page); assert.deepEqual(errors, []);
    await context.close();
  }));
  for (const width of [390, 768, 1280]) {
    const { page, context, errors } = await open(width, owner, { allTools: true });
    await page.goto(base + '/workspace', { waitUntil: 'domcontentloaded' });
    const tools = page.getByRole('region', { name: 'Tools', exact: true });
    const names = ['Gmail', 'Google Sheets', 'Google Calendar', 'WhatsApp Business', 'pawaPay', 'Africa’s Talking SMS', 'Victron', 'Deye', 'Fixture MCP · Search'];
    await tools.getByRole('button', { name: names.at(-1), exact: true }).waitFor();
    if (process.env.JOBS_SHOT_DIR) await tools.screenshot({path:process.env.JOBS_SHOT_DIR + '/tools-ws-logo-comparison-' + width + '.png'});
    for (const name of names) {
      const icon = tools.getByRole('button', { name, exact: true }).locator('img');
      await icon.waitFor();
      const size = await icon.evaluate(img => {
        const {width,height}=img.getBoundingClientRect();
        const canvas=document.createElement('canvas'); canvas.width=200; canvas.height=200;
        const ctx=canvas.getContext('2d'), scale=Math.min(200/img.naturalWidth,200/img.naturalHeight);
        ctx.drawImage(img,(200-img.naturalWidth*scale)/2,(200-img.naturalHeight*scale)/2,img.naturalWidth*scale,img.naturalHeight*scale);
        const pixels=ctx.getImageData(0,0,200,200).data;
        let left=200,right=-1,top=200,bottom=-1;
        for(let y=0;y<200;y++) for(let x=0;x<200;x++) if(pixels[(y*200+x)*4+3]>32){
          left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
        }
        return {width,height,fit:getComputedStyle(img).objectFit,loaded:img.complete&&img.naturalWidth>0,painted:Math.max((right-left+1)*width/200,(bottom-top+1)*height/200)};
      });
      assert.ok(size.loaded, name + ' original artwork loaded');
      assert.ok(size.width >= 17 && size.width <= 20 && size.height >= 17 && size.height <= 20, name + ': icon artwork frame must be the same compact size as Gmail; ' + JSON.stringify(size));
      assert.equal(size.fit, 'contain', name + ' artwork must retain its proportions');
      assert.ok(size.painted >= 15 && size.painted <= 20, name + ': original visible artwork extent ' + size.painted);
    }
    await noOverflow(page); assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('Nine Home tool logos remain optically matched at phone, tablet and desktop widths.');
  console.log('Direct Gmail and WhatsApp stay separate at phone, tablet and desktop widths; shared Messages retains both sources.');
  console.log('Tools: Gmail opens on its own, becomes a quote, and the reply goes out from the quote.');
} finally { await browser.close(); }
