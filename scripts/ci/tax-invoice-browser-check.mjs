#!/usr/bin/env node
// Tax invoices: an owner connects DigiTax in Settings, then sends one from the sale. Covers a refused key, missing
// details, waiting, a refusal by ZRA, a real registration that locks the invoice, and a business that has it switched off.
// Synthetic fixtures only; neither DigiTax nor ZRA is contacted.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const user = { id: 'fixture-owner', aud: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token', org = 'tax-owner-org';
const permissions = ['organization.manage', 'sales.read', 'sales.write', 'customer.read', 'customer.write'];
const areas = ['SALES', 'CUSTOMER_MANAGEMENT'];
const vatChoices = [{ code: 'A', label: 'Standard VAT, 16%', rate: 16 }, { code: 'D', label: 'Exempt, no VAT', rate: 0 }], unitChoices = [{ code: 'U', label: 'Each' }, { code: 'MTR', label: 'Metre' }];
const invoice = { id: 'inv-1', invoice_number: 'INV-0001', customer_id: 'cust-1', customerName: 'Chisomo Farms', site_id: null, quote_id: null, status: 'ISSUED', issue_date: '2026-12-30', due_date: '2027-01-13', currency: 'ZMW',
  notes: null, subtotal: 100, tax_total: 16, total: 116, paid: 0, credited: 0, outstanding: 116, paymentStatus: 'UNPAID', collection_obligation_id: null, void_reason: null, created_at: '2026-12-30T08:00:00Z', updated_at: '2026-12-30T08:00:00Z' };
const line = { line_number: 1, product_id: null, description: 'Installation labour', quantity: 1, unit_price: 100, tax_rate: 16, line_subtotal: 100, line_tax: 16 };

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  await Promise.all([360, 1280].map(async width => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(({ key, session, org }) => { localStorage.setItem(key, JSON.stringify(session)); sessionStorage.setItem('enerlectra.activeOrganizationId', org); }, { key: storageKey, session, org });
    let connection = null, off = false, status = 'NOT_SENT', reads = 0, end = 'NEEDS_ATTENTION', live = false, details = null, tpin = null;
    const keys = [], sent = [];
    const view = () => off ? { organizationId: org, available: false } : { organizationId: org, available: true, locked: live && ['SENDING', 'REGISTERED'].includes(status), connection, canConnect: true, canSend: true, status, waitingSince: null,
      problem: status === 'NEEDS_ATTENTION' ? 'ZRA did not accept this tax invoice and gave no reason. Check the details below, then send again.' : null, blocked: null, needsExchangeRate: null, exchangeRate: null,
      registered: status === 'REGISTERED' ? { receiptNumber: '15257', signature: 'SIGNATURE1', internalData: 'INTERNAL1', receiptUrl: 'https://sandboxportal.zra.org.zm/indexInvoiceData?Data=1', reference: 'INV-0001-AB12', registeredAt: '2026-12-31T08:00:00Z', taxable: 100, tax: 16, test: !live, customerTpin: tpin, taxDiffers: false } : null,
      customer: { name: 'Chisomo Farms', tpin, canEdit: true }, vatChoices, unitChoices,
      lines: [{ lineNumber: 1, description: line.description, goods: false, ready: Boolean(details), problem: null, fixable: true, classCode: details?.classCode ?? null, className: details ? 'Electric power system construction service' : null, vat: details?.vat ?? 'A', unit: null, origin: null }] };
    const made = []; let standard = 16;
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname, json = (body, code = 200) => route.fulfill({ status: code, json: body });
      if (url.origin === authOrigin && p.startsWith('/auth/v1/')) return json(user);
      if (url.origin !== origin) return route.abort();
      if (!p.startsWith('/api/')) return route.continue();
      if (p === '/api/onboarding/organizations') return json({ organizations: [{ id: org, name: 'Sunrise Solar', roles: ['OWNER'] }] });
      if (p === '/api/organization/context') return json({ organizationId: org, canManage: true, permissions, capabilityActivation: areas.map(key => ({ key, state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [] })),
        operatingContext: { capabilities: areas, capabilityConfiguration: {}, capabilityStatuses: Object.fromEntries(areas.map(key => [key, 'ENABLED'])), policies: {}, profileConfiguration: {} }, organization: { id: org, name: 'Sunrise Solar' } });
      if (p === '/api/workspace/capabilities') return json({ organizationId: org, permissions, capabilities: [], registry: { connectionsVisible: true, connections: [], entries: areas.map(key => ({ key, label: key === 'SALES' ? 'Quotes & invoices' : 'Customers', kind: 'NATIVE', enabled: true, authorized: true, readiness: 'AVAILABLE', requiredPermissions: [], resourceKeys: [], userActions: [], operationalHref: '/workspace/capabilities/' + key })) } });
      if (p === '/api/integrations/connections/jobs') return json({ organizationId: org, jobs: [{ key: 'TAX_INVOICES', title: 'Smart Invoices for business customers', example: '', workAreas: ['SALES'], freeWay: null,
        tools: [{ key: 'digitax', providerKey: 'DIGITAX', name: 'DigiTax', adds: 'Send an invoice to ZRA from the sale.', setup: 'WITH_HELP', steps: ['Copy your key.'], whoPays: 'Your business pays DigiTax.', status: 'AVAILABLE', state: connection ? 'TESTING' : 'NOT_CONNECTED', connectionId: connection?.id ?? null, lastWorkedAt: null, alsoFor: [] }] }] });
      if (p === '/api/integrations/connections/catalogue') return json({ categories: [], integrations: [{ providerKey: 'DIGITAX', name: 'DigiTax', category: 'ACCOUNTING_ERP', connectionMethod: 'API_KEY', availability: 'AVAILABLE', description: '', existingAccountRequired: true, accountCreationByEnerlectra: false, authorizationModel: '', regions: [], capabilities: [], workAreas: [], productBoundary: '' }] });
      if (p === '/api/integrations/connections/tax-1/status') { connection = null; return json({ connection: {}, organizationId: org }); }
      if (p === '/api/integrations/connections') return json({ connections: [], organizationId: org });
      if (p === '/api/tax-invoices/connection' && req.method() === 'POST') {
        keys.push(req.postDataJSON()); if (keys.length === 1) return json({ error: 'DigiTax did not accept this key. Copy it again and try once more.', code: 'TAX_KEY_REFUSED' }, 400);
        connection = { id: 'tax-1', taxPin: '2002720806', test: true, needsKey: false, problem: null }; return json({ connected: true, connectionId: 'tax-1', test: true, organizationId: org });
      }
      if (p === '/api/tax-invoices/connection') return json({ organizationId: org, connection });
      if (p === '/api/tax-invoices/product-types') return json({ types: /zzz/.test(url.searchParams.get('q')) ? [] : [{ code: '72151502', name: 'Electric power system construction service' }, { code: '72151524', name: 'Industrial electrical service' }] });
      if (p === '/api/tax-invoices/invoices/inv-1/lines/1') { details = req.postDataJSON(); return json(view()); }
      if (p === '/api/tax-invoices/invoices/inv-1/send') { sent.push(req.postDataJSON()); tpin = req.postDataJSON().tpin ?? tpin; status = 'WAITING'; reads = 0; return json(view(), 202); }
      if (p === '/api/tax-invoices/invoices/inv-1') { if (['WAITING', 'SENDING'].includes(status) && ++reads > 1) status = end; return json(view()); }
      if (p === '/api/sales/summary') return json({ organizationId: org, quotes: [], invoices: [invoice], outstanding: 116, canWrite: true, refundsDue: [], vat: { standard, products: {}, choices: [{ code: 'A', label: 'Standard VAT, ' + standard + '%', rate: standard }, { code: 'C3', label: 'Zero-rated, 0%', rate: 0 }, { code: 'D', label: 'Exempt, no VAT', rate: 0 }] } });
      if (p === '/api/sales/invoices' && req.method() === 'POST') { made.push(req.postDataJSON()); if (made.length === 1) { standard = 16.5; return json({ error: 'The standard VAT rate has changed. The new rate is filled in now: check the total, then save again.', code: 'SALES_VAT_RATE_CHANGED' }, 409); } return json({ invoice }, 201); }
      if (p === '/api/sales/invoices/inv-1') return json({ invoice, lines: [line], creditNotes: [], organizationId: org });
      if (p === '/api/resources/customers') return json({ customers: [{ id: 'cust-1', organization_id: org, name: 'Chisomo Farms', status: 'ACTIVE' }], organizationId: org, canWrite: true, page: 1, pageSize: 25, total: 1, totalPages: 1 });
      return json({});
    });
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message));
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no horizontal overflow');

    // Settings: the one place it is connected.
    await page.goto(origin + '/workspace/settings/connections', { waitUntil: 'domcontentloaded' });
    await page.getByRole('region', { name: 'Connections', exact: true }).getByRole('button', { name: 'Start setup DigiTax' }).click();
    const setup = page.getByRole('region', { name: 'Connect DigiTax' }), key = setup.getByLabel('Your DigiTax key'), connect = setup.getByRole('button', { name: 'Connect DigiTax' });
    assert.equal(await connect.isDisabled(), true); assert.equal(await key.getAttribute('type'), 'password');
    await key.fill('made-up-key-for-this-check'); await connect.click(); await setup.getByRole('alert').filter({ hasText: 'did not accept this key' }).waitFor();
    await connect.click(); await setup.getByText('Connected for TPIN 2002720806.').waitFor(); await setup.getByText('are for practice').waitFor();
    assert.equal(await key.count(), 0, 'the key is not shown again'); assert.deepEqual(keys, [{ apiKey: 'made-up-key-for-this-check' }, { apiKey: 'made-up-key-for-this-check' }]); await fits();

    // The sale: opened from Home, straight onto its tax invoice.
    const open = async () => { await page.goto(origin + '/workspace/capabilities/SALES?invoiceId=inv-1&tax=1', { waitUntil: 'domcontentloaded' }); await page.getByText('INVOICE INV-0001').waitFor(); };
    const tax = page.getByRole('region', { name: 'Tax invoice', exact: true }), send = tax.getByRole('button', { name: /^Send (to ZRA|again)$/ });
    await open(); await send.waitFor(); assert.equal(await send.isDisabled(), true, 'not until the line has its details');
    await tax.getByRole('button', { name: 'Add details' }).click(); await tax.getByRole('searchbox').fill('zzz'); await tax.getByText('Nothing matches.').waitFor(); await tax.getByRole('searchbox').fill('labour');
    await tax.getByRole('button', { name: 'Electric power system construction service' }).click(); await fits(); await tax.getByRole('button', { name: 'Save details' }).click();
    await tax.getByText('Electric power system construction service · Standard VAT, 16%').waitFor(); assert.deepEqual(details, { classCode: '72151502', vat: 'A' });
    await tax.getByLabel(/TPIN/).fill('10000'); await send.click(); assert.equal(sent.length, 0, 'a short TPIN is never sent');
    await tax.getByLabel(/TPIN/).fill('1000 000 001'); await send.click(); // pasted with spaces
    await tax.getByText('Sent. Waiting for ZRA’s receipt.').waitFor(); assert.equal(await tax.getByText(/Registered with ZRA|Accepted by/).count(), 0, 'waiting is never shown as done');
    // ZRA refuses it. The reason is plain and the person can send it again.
    await tax.getByRole('alert').filter({ hasText: 'ZRA did not accept' }).waitFor({ timeout: 15000 });
    end = 'REGISTERED'; live = true; await send.click(); await tax.getByText('Registered with ZRA.').waitFor({ timeout: 15000 });
    assert.deepEqual(sent, [{ tpin: '1000000001' }, { tpin: '1000000001' }]);
    // Registered for real: nothing offers to change it, and the customer's copy carries ZRA's receipt.
    assert.equal(await page.getByText('Void this invoice').count(), 0); assert.equal(await page.getByText('Customer return or credit').count(), 0); await tax.getByText('can’t be changed, credited or voided').waitFor();
    await page.getByRole('button', { name: /Preview or share/ }).last().click();
    const receipt = page.getByRole('region', { name: 'ZRA tax invoice' }); for (const text of ['15257', 'SIGNATURE1', 'INTERNAL1', 'INV-0001-AB12', '1000000001', '2002720806']) await receipt.getByText(text, { exact: true }).waitFor();
    await receipt.getByRole('img', { name: 'Code to check this tax invoice with ZRA' }).waitFor(); await page.getByText('TAX INVOICE PREVIEW').waitFor(); assert.equal(await receipt.getByText('Practice only').count(), 0); await fits();

    // VAT comes from the records, never from the screen. Midnight on the day it changes falls while this is open.
    await page.goto(origin + '/workspace/capabilities/SALES', { waitUntil: 'domcontentloaded' }); await page.getByRole('button', { name: 'New invoice' }).click();
    const editor = page.locator('form').filter({ has: page.getByRole('button', { name: 'Raise invoice' }) }), vat = editor.getByLabel('VAT', { exact: true }), total = editor.locator('p').filter({ hasText: /^Total/ });
    await editor.getByRole('combobox').first().selectOption('cust-1');
    const fill = async (at, name, price) => { await editor.getByLabel('Description *').nth(at).fill(name); await editor.getByLabel('Unit price *').nth(at).fill(price); };
    await fill(0, 'Inverter', '1000'); assert.equal(await vat.first().inputValue(), 'A'); assert.match(await total.innerText(), /1,160\.00/);
    for (const [at, name, type] of [[1, 'Panel', 'C3'], [2, 'Training', 'D']]) { await editor.getByRole('button', { name: 'Add a line' }).click(); await fill(at, name, '100'); await vat.nth(at).selectOption(type); }
    assert.match(await total.innerText(), /1,360\.00/); await fits();
    await editor.getByRole('button', { name: 'Raise invoice' }).click(); await page.getByText('The standard VAT rate has changed.').first().waitFor();
    await total.filter({ hasText: '1,365.00' }).waitFor(); assert.equal(made.length, 1, 'the new total is shown before anything is saved');
    await editor.getByRole('button', { name: 'Raise invoice' }).click(); await page.getByText('INVOICE INV-0001 ·').waitFor();
    assert.deepEqual(made[1].lines.map(entry => [entry.vatCategory, entry.taxRate]), [['A', 16.5], ['C3', 0], ['D', 0]], 'zero-rated and exempt are told apart');

    // Switched off: the invoice page is as it always was.
    off = true; await open(); await page.getByText('Void this invoice').waitFor(); await page.getByText('Customer return or credit').waitFor(); assert.equal(await tax.count(), 0);
    assert.deepEqual(errors, []); await context.close();
  }));
} finally { await browser.close(); }
console.log('Tax invoices: connected once in Settings, sent from the sale, refused, sent again and registered — phone and desktop.');
