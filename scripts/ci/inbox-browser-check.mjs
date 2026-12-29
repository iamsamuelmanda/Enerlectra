#!/usr/bin/env node
// One inbox: Messages lists every customer conversation, SMS and WhatsApp together,
// newest first. Staff open one, read the thread and reply by SMS or WhatsApp in place.
// Someone new is marked New; inside their chat staff say who it is: in the records (link),
// new and interested (a prospect, made a customer later with one tap) or not business.
// Chats can be tagged with what they are about and the list filtered by tag.
// Synthetic fixtures only; nothing leaves the page.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const user = { id: 'fixture-owner', aud: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = 'inbox-owner-org';



const MWILA = '4f7c2d0e-1b2a-4c3d-8e9f-0a1b2c3d4e5f', NEW_ID = 'aaaaaaaa-0000-4000-8000-000000000004', WA_ID = 'aaaaaaaa-0000-4000-8000-000000000003';
const now = new Date().toISOString();
// The reply box clears once the reply is accepted.
const expectEmpty = async (locator) => { for (let i = 0; i < 50 && (await locator.inputValue()) !== ''; i++) await new Promise((r) => setTimeout(r, 100)); assert.equal(await locator.inputValue(), ''); };
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  for (const width of [360, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(({ key, session, org }) => {
      localStorage.setItem(key, JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId', org);
      // The phone's SMS app can't open in a test browser; remember where it would have gone.
      window.addEventListener('click', (event) => { const link = event.target instanceof Element && event.target.closest('a[href^="sms:"]'); if (link) { window.__smsHref = link.getAttribute('href'); event.preventDefault(); } }, true);
    }, { key: storageKey, session, org });
    // Phone: nothing connected, SMS goes from the staff member's own phone. Desktop: a business phone is connected.
    const smsMode = width === 360 ? 'PHONE' : 'CONNECTED';
    const BWALYA = 'bbbbbbbb-0000-4000-8000-00000000000b';
    const bwalyaThread = [], phoneSaved = [], suggestions = [];
    const thread = [
      { id: 'm1', channel: 'SMS', direction: 'OUTBOUND', text_body: 'Your payment is due on 20 Dec.', delivery_status: 'DELIVERED', occurred_at: '2026-12-15T08:00:00Z' },
      { id: 'm2', channel: 'WHATSAPP', direction: 'INBOUND', text_body: 'I paid this morning', delivery_status: 'RECEIVED', occurred_at: '2026-12-15T09:00:00Z' },
      { id: 'm3', channel: 'SMS', direction: 'INBOUND', text_body: 'Token please', delivery_status: 'RECEIVED', occurred_at: now },
    ];
    let newContactOpen = true, otherOpen = true;
    let prospect = null, topics = [], becameCustomer = false;
    const NEW_CUSTOMER = 'bbbbbbbb-0000-4000-8000-000000000009', OTHER_ID = 'aaaaaaaa-0000-4000-8000-000000000005';
    const prospects = [], made = [], topicSaves = [];
    const strangerThread = [{ id: 's1', channel: 'WHATSAPP', direction: 'INBOUND', text_body: 'Do you install in Kitwe?', delivery_status: 'RECEIVED', occurred_at: now }];
    const whatsapp = [];
    const sms = [], links = [], ignores = [];
    await context.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === authOrigin && url.pathname.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const p = url.pathname;
      if (p === '/api/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: org, name: 'Sunrise Solar', roles: ['OWNER'] }] } });
      if (p === '/api/organization/context') return route.fulfill({ json: { organizationId: org, canManage: true,
        permissions: ['organization.manage','payments.manage', 'communication.read', 'communication.send', 'customer.read', 'customer.write', 'relationship.write'],
        operatingContext: { capabilities: ['COLLECTIONS'] }, capabilityActivation: [] } });
      if (p === '/api/workspace/capabilities') return route.fulfill({ json: { organizationId: org, capabilities: [], registry: { entries: [], connections: [] } } });
      if (p === '/api/communications/conversations') return route.fulfill({ json: {
        smsMode, syncWarnings: width === 360 ? [{ connectionId: 'phone-1', kind: 'SMS_PHONE_SILENT', since: '2026-12-16T08:40:00Z' }] : [],
        // One chat per channel: Mwila's SMS chat and Mwila's WhatsApp chat.
        conversations: ['SMS', 'WHATSAPP'].map((channel) => { const own = thread.filter((m) => m.channel === channel); const last = own.at(-1);
          return { key: 'customer:' + MWILA + ':' + channel, kind: 'CUSTOMER', name: 'Mwila Banda', phone: '+260971234567', customerId: MWILA, contactId: channel === 'SMS' ? 'c-sms' : WA_ID,
            channels: [channel], replyContacts: { [channel]: channel === 'SMS' ? 'c-sms' : WA_ID }, last: { text: last.text_body, direction: last.direction, channel, status: last.delivery_status, at: last.occurred_at },
            needsReply: last.direction === 'INBOUND' };
        }).concat(prospect || becameCustomer ? [{ key: (becameCustomer ? 'customer:' + NEW_CUSTOMER : 'prospect:party-1') + ':WHATSAPP', kind: becameCustomer ? 'CUSTOMER' : 'PROSPECT',
          name: prospect, phone: '+260955000111', customerId: becameCustomer ? NEW_CUSTOMER : null, contactId: NEW_ID, topics, channels: ['WHATSAPP'], replyContacts: { WHATSAPP: NEW_ID },
          last: { text: strangerThread.at(-1).text_body, direction: strangerThread.at(-1).direction, channel: 'WHATSAPP', status: 'SENT', at: now }, needsReply: false }] : []),
        newContacts: [
          ...(newContactOpen ? [{ key: 'contact:' + NEW_ID, kind: 'NEW_CONTACT', name: 'Chanda M', phone: '+260955000111', customerId: null, contactId: NEW_ID, topics: [],
            channels: ['WHATSAPP'], replyContacts: { WHATSAPP: NEW_ID }, last: { text: strangerThread.at(-1).text_body, direction: strangerThread.at(-1).direction, channel: 'WHATSAPP', status: 'RECEIVED', at: now }, needsReply: true }] : []),
          ...(otherOpen ? [{ key: 'contact:' + OTHER_ID, kind: 'NEW_CONTACT', name: 'New contact', phone: '+260966000222', customerId: null, contactId: OTHER_ID, topics: [],
            channels: ['SMS'], replyContacts: { SMS: OTHER_ID }, last: { text: 'You have won a prize!', direction: 'INBOUND', channel: 'SMS', status: 'RECEIVED', at: '2026-12-14T09:00:00Z' }, needsReply: true }] : []),
        ] } });
      if (p === '/api/communications/messages' && url.searchParams.get('contactId') === OTHER_ID) {
        return route.fulfill({ json: { messages: [{ id: 'o1', channel: 'SMS', direction: 'INBOUND', text_body: 'You have won a prize!', delivery_status: 'RECEIVED', occurred_at: '2026-12-14T09:00:00Z' }], nextBefore: null } });
      }
      if (p === '/api/communications/messages' && (url.searchParams.get('contactId') === NEW_ID || url.searchParams.get('customerId') === NEW_CUSTOMER)) {
        return route.fulfill({ json: { messages: [...strangerThread].reverse(), nextBefore: null } });
      }
      if (p === '/api/communications/whatsapp/send') {
        const body = req.postDataJSON(); whatsapp.push(body);
        strangerThread.push({ id: 's' + (strangerThread.length + 1), channel: 'WHATSAPP', direction: 'OUTBOUND', text_body: body.textBody, delivery_status: 'SENT', occurred_at: new Date().toISOString() });
        return route.fulfill({ json: { message: { delivery_status: 'SENT' } } });
      }
      if (p === '/api/communications/messages' && url.searchParams.get('customerId') === BWALYA) {
        return route.fulfill({ json: { messages: [...bwalyaThread].reverse(), nextBefore: null } });
      }
      if (p === '/api/customer-messages/customers/' + MWILA + '/sms/suggest') {
        suggestions.push(req.postDataJSON());
        return route.fulfill({ json: { text: 'Hi Mwila, here is your token: 1234 5678 9012.' } });
      }
      if (p === '/api/customer-messages/customers/' + MWILA + '/sms/sent-from-phone') {
        assert.equal(smsMode, 'PHONE');
        const body = req.postDataJSON(); phoneSaved.push(body);
        thread.push({ id: 'm-phone', channel: 'SMS', direction: 'OUTBOUND', text_body: body.text, delivery_status: 'SENT', occurred_at: new Date().toISOString() });
        return route.fulfill({ status: 201, json: { message: thread.at(-1) } });
      }
      if (p === '/api/customer-messages/customers/' + BWALYA + '/sms') {
        const body = req.postDataJSON(); sms.push(body);
        bwalyaThread.push({ id: 'b1', channel: 'SMS', direction: 'OUTBOUND', text_body: body.text, delivery_status: 'SENT', occurred_at: new Date().toISOString() });
        return route.fulfill({ status: 201, json: { message: bwalyaThread.at(-1) } });
      }
      if (p === '/api/communications/messages') {
        assert.equal(url.searchParams.get('customerId'), MWILA);
        const channel = url.searchParams.get('channel');
        assert.ok(['SMS', 'WHATSAPP'].includes(channel), 'Each chat reads only its own channel');
        return route.fulfill({ json: { messages: thread.filter((m) => m.channel === channel).reverse(), nextBefore: null } });
      }
      if (p === '/api/customer-messages/customers/' + MWILA + '/sms') {
        const body = req.postDataJSON();
        await new Promise((resolve) => setTimeout(resolve, 800)); // a slow network, like CI
        sms.push(body);
        thread.push({ id: 'm' + (thread.length + 1), channel: 'SMS', direction: 'OUTBOUND', text_body: body.text, delivery_status: 'SENT', occurred_at: new Date().toISOString() });
        return route.fulfill({ status: 201, json: { message: thread.at(-1) } });
      }
      if (p === '/api/resources/customers') {
        const bwalya = { id: BWALYA, name: 'Bwalya Mumba', phone: '0966 123 456' };
        const customers = url.searchParams.get('recordId') === BWALYA || /bwalya/i.test(url.searchParams.get('search') ?? '') ? [bwalya] : [{ id: MWILA, name: 'Mwila Banda', phone: '0971234567' }];
        return route.fulfill({ json: { customers, organizationId: org, canWrite: true, page: 1, pageSize: 5, total: customers.length, totalPages: 1 } });
      }
      if (p === '/api/communications/contacts/' + NEW_ID + '/link') { links.push(req.postDataJSON()); newContactOpen = false; return route.fulfill({ json: { contact: { id: NEW_ID } } }); }
      if (p === '/api/communications/contacts/' + OTHER_ID + '/ignore') { ignores.push(1); otherOpen = false; return route.fulfill({ json: { contact: { id: OTHER_ID } } }); }
      if (p === '/api/communications/contacts/' + NEW_ID + '/prospect') { prospects.push(req.postDataJSON()); prospect = req.postDataJSON().name; newContactOpen = false; return route.fulfill({ status: 201, json: { partyId: 'party-1' } }); }
      if (p === '/api/communications/contacts/' + NEW_ID + '/topics') { topicSaves.push(req.postDataJSON()); topics = req.postDataJSON().topics; return route.fulfill({ json: { contactId: NEW_ID, topics } }); }
      if (p === '/api/communications/contacts/' + NEW_ID + '/make-customer') { made.push(1); becameCustomer = true; return route.fulfill({ status: 201, json: { customerId: NEW_CUSTOMER } }); }
      return route.fulfill({ json: {} });
    });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(origin + '/workspace/messages', { waitUntil: 'domcontentloaded' });
    const list = page.getByRole('region', { name: 'Conversations' });
    await list.getByText('4 waiting for a reply').waitFor();
    if (width === 360) await page.getByRole('alert').filter({ hasText: 'Your business phone has stopped syncing since 16 Dec' }).waitFor();
    else assert.equal(await page.getByText('has stopped syncing').count(), 0, 'No warning while everything syncs');
    // One list, like WhatsApp: customers and new people together, newest first; nothing separate.
    const rows = list.getByRole('button');
    const mwilaSms = rows.filter({ hasText: 'Mwila Banda' }).filter({ hasText: 'Token please' });
    const mwilaWhatsApp = rows.filter({ hasText: 'Mwila Banda' }).filter({ hasText: 'I paid this morning' });
    await mwilaSms.getByText('SMS', { exact: true }).waitFor();
    await mwilaWhatsApp.getByText('WhatsApp', { exact: true }).waitFor();
    await rows.filter({ hasText: '+260955000111' }).getByText('New', { exact: true }).waitFor();
    assert.equal(await page.getByRole('region', { name: 'New contacts' }).count(), 0, 'No separate New contacts section');
    assert.equal(await page.getByText('Recorded relationship interactions').count(), 0);
    assert.equal(await page.getByRole('button', { name: /Check for new messages/ }).count(), 0, 'No refresh button');
    if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/inbox-' + width + '.png', fullPage: true });

    // Mwila's SMS chat: only SMS, and the reply goes by SMS. No channel picker.
    await mwilaSms.click();
    const convo = page.getByRole('region', { name: 'Conversation with Mwila Banda' });
    await convo.getByText('Token please').waitFor();
    await convo.getByText(/SMS · .* · Delivered/).first().waitFor();
    assert.equal(await convo.getByText('I paid this morning').count(), 0, 'WhatsApp messages stay in the WhatsApp chat');
    assert.equal(await convo.getByLabel('Reply by').count(), 0, 'No channel picker');
    if (width === 360) assert.equal(await list.isVisible(), false, 'On a phone the chat fills the screen');
    const box = convo.getByLabel('Message by SMS');
    // Ellie suggests; staff read and change it before anything goes out.
    await convo.getByRole('button', { name: 'Suggest with Ellie' }).click();
    await convo.getByText('Suggested by Ellie', { exact: false }).waitFor();
    assert.equal(await box.inputValue(), 'Hi Mwila, here is your token: 1234 5678 9012.');
    assert.deepEqual(suggestions, [{ note: '' }]);
    await box.fill('Your token is 1234 5678 9012. Thank you!');
    if (smsMode === 'PHONE') {
      // Nothing connected: it opens this phone's SMS app with the text, free, and is kept once they say it went out.
      assert.equal(await convo.getByRole('button', { name: 'Send' }).count(), 0, 'Nothing sends through a provider');
      await convo.getByRole('link', { name: 'Open in SMS' }).click();
      assert.equal(await page.evaluate(() => window.__smsHref), 'sms:+260971234567?body=' + encodeURIComponent('Your token is 1234 5678 9012. Thank you!'));
      await convo.getByRole('button', { name: 'Not sent' }).click();
      assert.equal(phoneSaved.length, 0, 'Kept only when they say it went out');
      await convo.getByRole('link', { name: 'Open in SMS' }).click();
      if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/inbox-sms-phone-' + width + '.png', fullPage: true });
      await convo.getByRole('button', { name: 'Yes, I sent it' }).click();
      await convo.locator('.inbox-messages').getByText('Your token is 1234 5678 9012. Thank you!').waitFor();
      await expectEmpty(box);
      assert.equal(phoneSaved.length, 1);
      assert.match(phoneSaved[0].requestId, /^[0-9a-f-]{36}$/);
      assert.equal(sms.length, 0);
    } else {
      await convo.getByRole('button', { name: 'Send' }).click();
      await convo.locator('.inbox-messages').getByText('Your token is 1234 5678 9012. Thank you!').waitFor();
      await expectEmpty(box);
      assert.equal(sms.length, 1);
      assert.match(sms[0].requestId, /^[0-9a-f-]{36}$/);
    }
    // A new message shows up on its own, with nothing pressed.
    thread.push({ id: 'm-live', channel: 'SMS', direction: 'INBOUND', text_body: 'Received, thank you!', delivery_status: 'RECEIVED', occurred_at: new Date().toISOString() });
    await convo.getByText('Received, thank you!').waitFor({ timeout: 15000 });
    if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/inbox-thread-' + width + '.png', fullPage: true });
    if (width === 360) await convo.getByRole('button', { name: 'Back to conversations' }).click();

    // Someone new: answered first, then "Who is this?" inside their chat.
    await rows.filter({ hasText: '+260955000111' }).click();
    const stranger = page.getByRole('region', { name: 'Conversation with +260955000111' });
    await stranger.getByText('Who is this?').waitFor();
    await stranger.getByLabel('Message by WhatsApp').fill('Yes, we install in Kitwe. When suits you?');
    await stranger.getByLabel('Message by WhatsApp').press('Enter');
    await stranger.locator('.inbox-messages').getByText('Yes, we install in Kitwe. When suits you?').waitFor();
    assert.equal(whatsapp.length, 1);
    assert.equal(whatsapp[0].contactId, NEW_ID);
    assert.match(whatsapp[0].idempotencyKey, /^inbox:/);
    assert.equal(await stranger.getByRole('group', { name: 'What this conversation is about' }).count(), 0, 'Say who they are before tagging');
    if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/inbox-who-' + width + '.png', fullPage: true });
    if (width === 360) {
      // Already in the records: find and link.
      await stranger.getByRole('button', { name: 'In your records' }).click();
      await stranger.getByLabel('Find them in your customers').fill('Mwila');
      await stranger.getByRole('button', { name: 'Search' }).click();
      await stranger.getByRole('button', { name: 'This is Mwila Banda' }).click();
      await page.getByRole('region', { name: 'Conversation with +260955000111' }).waitFor({ state: 'detached' });
      assert.deepEqual(links, [{ customerId: MWILA }]);
      await page.getByRole('region', { name: 'Conversations' }).waitFor();
      // Not business: ignored, gone from the list.
      await rows.filter({ hasText: '+260966000222' }).click();
      const spam = page.getByRole('region', { name: 'Conversation with +260966000222' });
      await spam.getByText('Say who this is to reply by SMS.').waitFor();
      await spam.getByRole('button', { name: 'Not business' }).click();
      await spam.waitFor({ state: 'detached' });
      assert.equal(ignores.length, 1);
      await page.getByRole('region', { name: 'Conversations' }).waitFor();
      // The list refreshes after the change is saved; wait for the row to leave rather than count once.
      await rows.filter({ hasText: '+260966000222' }).first().waitFor({ state: 'detached', timeout: 10000 });
      assert.equal(await rows.filter({ hasText: '+260966000222' }).count(), 0, 'Ignored, they leave the list');
    } else {
      // New and interested: saved as a prospect, name taken from their WhatsApp name.
      await stranger.getByRole('button', { name: 'New and interested' }).click();
      assert.equal(await stranger.getByLabel('Their name').inputValue(), 'Chanda M');
      await stranger.getByLabel('Their name').fill('Chanda Mulenga');
      await stranger.getByRole('button', { name: 'Save prospect' }).click();
      const pros = page.getByRole('region', { name: 'Conversation with Chanda Mulenga' });
      await pros.getByLabel('Prospect').getByRole('button', { name: 'Make customer' }).waitFor();
      assert.deepEqual(prospects, [{ name: 'Chanda Mulenga' }]);
      await list.getByRole('button').filter({ hasText: 'Chanda Mulenga' }).getByText('Prospect', { exact: true }).waitFor();
      // What it's about: tag the chat, then filter the list by it.
      const tags = pros.getByRole('group', { name: 'What this conversation is about' });
      await tags.getByRole('button', { name: 'Quote' }).click();
      await tags.getByRole('button', { name: 'Quote', pressed: true }).waitFor();
      for (let i = 0; i < 50 && !topicSaves.length; i++) await new Promise((r) => setTimeout(r, 100));
      assert.deepEqual(topicSaves, [{ topics: ['QUOTE'] }]);
      const filter = list.getByRole('group', { name: 'Show conversations about' });
      await filter.getByRole('button', { name: 'Quote' }).click();
      await list.getByRole('button').filter({ hasText: 'Chanda Mulenga' }).waitFor();
      assert.equal(await list.getByRole('button').filter({ hasText: 'Mwila Banda' }).count(), 0, 'The filter shows only Quote chats');
      if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/inbox-prospect-' + width + '.png', fullPage: true });
      await filter.getByRole('button', { name: 'All' }).click();
      await list.getByRole('button').filter({ hasText: 'Mwila Banda' }).first().waitFor();
      // They buy: one tap makes them a customer, and the chat stays open.
      await pros.getByRole('button', { name: 'Make customer' }).click();
      await pros.getByLabel('Prospect').waitFor({ state: 'detached' });
      assert.equal(made.length, 1);
      await pros.getByText('Yes, we install in Kitwe. When suits you?').waitFor();
      assert.equal(await list.getByRole('button').filter({ hasText: 'Chanda Mulenga' }).getByText('Prospect', { exact: true }).count(), 0);
    }
    await page.getByRole('region', { name: 'Conversations' }).waitFor();
    assert.equal(await rows.filter({ hasText: '+260955000111' }).count(), 0, 'Once they are known, they are no longer New');
    // A customer with no chat yet: "Message by SMS" on their record opens their chat here.
    if (width === 360) {
      await page.goto(origin + '/workspace/messages?sms=' + BWALYA, { waitUntil: 'domcontentloaded' });
      const bwalya = page.getByRole('region', { name: 'Conversation with Bwalya Mumba' });
      await bwalya.getByRole('button', { name: 'Open in SMS' }).waitFor();
      assert.equal(await bwalya.getByRole('button', { name: 'Open in SMS' }).isDisabled(), true, 'Nothing to open until there is a message');
      await bwalya.getByLabel('Message by SMS').fill('Hello Bwalya');
      await bwalya.getByRole('link', { name: 'Open in SMS' }).click();
      assert.equal(await page.evaluate(() => window.__smsHref), 'sms:+260966123456?body=Hello%20Bwalya');
      assert.equal(new URL(page.url()).searchParams.get('sms'), null, 'The link is used once');
      // A customer who already talks to the business: "Messages" on their record opens that conversation, on its own channels.
      await page.goto(origin + '/workspace/messages?customer=' + MWILA, { waitUntil: 'domcontentloaded' });
      await page.getByRole('region', { name: 'Conversation with Mwila Banda' }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('customer'), null, 'The link is used once');
    } else {
      assert.equal(await page.getByRole('button', { name: /New SMS|Check for new|Refresh/ }).count(), 0, 'New chats appear by themselves: no button to start or refresh');
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no horizontal overflow');
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally { await browser.close(); }
console.log('Conversations like WhatsApp: one list with new people marked New, reply inside each chat, say who someone new is inside the chat (records, prospect, not business), make a prospect a customer, tag and filter chats, respond by SMS from your own phone when nothing is connected (Ellie can suggest, you edit), open a customer’s SMS chat from their record, new messages appear on their own, a silent phone is flagged — phone and desktop.');
