#!/usr/bin/env node
// Supplier bills from ZRA, inside "Buying from suppliers": opened from Home, matched to the order and what arrived,
// a product's missing details filled in on the spot, accepted, another refused, and nothing shown when there are none.
// Synthetic fixtures only; neither DigiTax nor ZRA is contacted.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const user = { id: 'fixture-owner', aud: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token', org = 'bills-owner-org';
const permissions = ['stock.read', 'stock.write', 'purchasing.read', 'purchasing.write'];
const product = (id, name) => ({ id, sku: id.toUpperCase(), name, category: null, unit: 'each', tracks_serials: false, reorder_level: 0, unit_cost: 100, sale_price: 150, currency: 'ZMW', status: 'ACTIVE', onHand: 8, levels: [] });
const products = [product('panel', '550 W solar panel'), product('lamp', 'LED lamp')];
const order = { id: 'po-1', po_number: 'PO-0001', supplier_party_id: 'sup-1', supplierName: 'Sun Traders Ltd', status: 'PARTLY_RECEIVED', expected_on: null, currency: 'ZMW', notes: null, total: 1000, ordered_at: '2026-12-20T08:00:00Z', closed_reason: null, updated_at: '2026-12-28T08:00:00Z',
  lines: [{ purchase_order_id: 'po-1', line_number: 1, product_id: 'panel', quantity_ordered: 10, quantity_received: 8, unit_cost: 100 }] };
const line = (id, name, quantity, total, tax) => ({ id, name, quantity, unit: null, total, tax, classCode: '32111701', origin: null, before: null });
const bill = (id, number, supplier, lines, likelyOrders = []) => ({ id, kind: 'PURCHASE', goods: true, note: null, supplier, supplierTpin: '1000000009', number, date: '2026-12-30', currency: 'ZMW', total: lines.reduce((sum, entry) => sum + entry.total, 0), tax: null, status: 'NEW', problem: null, canRefuse: true, orderId: null, matches: [], reason: null, likelyOrders, lines });

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  await Promise.all([360, 1280].map(async width => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
    await context.addInitScript(({ key, session, org }) => { localStorage.setItem(key, JSON.stringify(session)); sessionStorage.setItem('enerlectra.activeOrganizationId', org); }, { key: storageKey, session, org });
    const bills = [bill('b1', '4471', 'Sun Traders Limited', [line('l1', 'Solar panel 550W', 10, 1160, 160), line('l2', 'Delivery', 1, 50, 0)], ['po-1']), bill('b2', '88', 'Nobody We Know', [line('l3', 'Generator', 1, 9000, 1241.38)])];
    let ready = [], off = false, reads = 0; const accepted = [], refused = [], details = [];
    const view = () => off ? { organizationId: org, available: false } : { organizationId: org, available: true, canDecide: true, test: true, readyProducts: ready, vatChoices: [{ code: 'A', label: 'Standard VAT, 16%', rate: 16 }, { code: 'C3', label: 'Zero-rated, 0%', rate: 0 }], unitChoices: [{ code: 'U', label: 'Each' }], covered: [], bills };
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname, json = (body, code = 200) => route.fulfill({ status: code, json: body });
      if (url.origin === authOrigin && p.startsWith('/auth/v1/')) return json(user);
      if (url.origin !== origin) return route.abort();
      if (!p.startsWith('/api/')) return route.continue();
      if (p === '/api/onboarding/organizations') return json({ organizations: [{ id: org, name: 'Sunrise Solar', roles: ['OWNER'] }] });
      if (p === '/api/organization/context') return json({ organizationId: org, canManage: true, permissions, capabilityActivation: [{ key: 'STOCK', state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [] }], operatingContext: { capabilities: ['STOCK'], capabilityConfiguration: {}, capabilityStatuses: { STOCK: 'ENABLED' }, policies: {}, profileConfiguration: {} }, organization: { id: org, name: 'Sunrise Solar' } });
      if (p === '/api/workspace/capabilities') return json({ organizationId: org, permissions, capabilities: [], registry: { connectionsVisible: true, connections: [], entries: [{ key: 'STOCK', label: 'Stock', kind: 'NATIVE', enabled: true, authorized: true, readiness: 'AVAILABLE', requiredPermissions: [], resourceKeys: [], userActions: [], operationalHref: '/workspace/capabilities/STOCK' }] } });
      if (p === '/api/stock/summary') return json({ products, locations: [{ id: 'store', name: 'Store', location_type: 'WAREHOUSE', site_id: null, status: 'ACTIVE' }], faulty: [], lowStock: 0, canWrite: true });
      if (p === '/api/stock/movements') return json({ movements: [] });
      if (p === '/api/stock/counts') return json({ counts: [] });
      if (p === '/api/stock/purchase-orders') return json({ orders: [order], canOrder: true, canReceive: true });
      if (p === '/api/tax-invoices/product-types') return json({ types: [{ code: '32111701', name: 'Photovoltaic cells' }] });
      if (p === '/api/tax-invoices/products/panel') { details.push(req.postDataJSON()); ready = ['panel']; return json(view()); }
      if (p === '/api/tax-invoices/bills/b1/accept') { accepted.push(req.postDataJSON()); if (accepted.length === 1) return json({ error: 'That did not work. Try again.', code: 'TAX_INVOICE_FAILED' }, 500); Object.assign(bills[0], { status: 'ACCEPTING', orderId: 'po-1', matches: accepted[1].matches }); reads = 0; return json(view(), 202); }
      if (p === '/api/tax-invoices/bills/b2/refuse') { refused.push(req.postDataJSON()); Object.assign(bills[1], { status: 'REJECTED', reason: refused[0].reason }); return json(view(), 202); }
      if (p === '/api/tax-invoices/bills') { if (bills[0].status === 'ACCEPTING' && ++reads > 1) bills[0].status = 'ACCEPTED'; return json(view()); }
      return json({});
    });
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message));
    const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no horizontal overflow');
    const open = () => page.goto(origin + '/workspace/capabilities/STOCK?supplierBill=b1', { waitUntil: 'domcontentloaded' });
    await open();
    const area = page.getByRole('region', { name: 'Supplier bills from ZRA' }), first = area.getByRole('article', { name: 'Bill 4471' }), second = area.getByRole('article', { name: 'Bill 88' }), accept = first.getByRole('button', { name: 'Accept for ZRA' });
    // Opened from Home: already on the bill, with the supplier's own order chosen. Nothing about the goods is guessed.
    await accept.waitFor(); assert.equal(await first.getByLabel('Your order').inputValue(), 'po-1'); assert.equal(await accept.isDisabled(), true);
    const goods = first.getByRole('group', { name: 'Solar panel 550W' }), delivery = first.getByRole('group', { name: 'Delivery' });
    await goods.getByLabel('Your product *').selectOption('panel'); assert.equal(await goods.getByLabel('How many arrived *').inputValue(), '8', 'what arrived, not what was billed');
    await goods.getByText('You were billed for 2 more than arrived.').waitFor(); await delivery.getByLabel('Your product *').selectOption('NOT_STOCK'); assert.equal(await delivery.getByLabel('How many arrived *').count(), 0);
    // The product was never described to ZRA: asked here, once.
    assert.equal(await accept.isDisabled(), true); await first.getByRole('button', { name: 'Add details' }).click(); await first.getByRole('button', { name: 'Photovoltaic cells' }).click();
    assert.equal(await first.getByLabel(/^VAT/).inputValue(), 'A', 'taken from the bill'); await first.getByLabel('Sold by').selectOption('U'); await first.getByLabel('Made in').selectOption('CN'); await fits();
    if (process.env.SHOT_DIR) await first.screenshot({ path: process.env.SHOT_DIR + '/bill-' + width + '.png' });
    await first.getByRole('button', { name: 'Save details' }).click(); await page.waitForFunction(() => !document.querySelector('.tax-line')); assert.deepEqual(details, [{ classCode: '32111701', vat: 'A', unit: 'U', origin: 'CN' }]);
    // A failure keeps what was entered.
    await accept.click(); await first.getByRole('alert').filter({ hasText: 'did not work' }).waitFor(); assert.equal(await goods.getByLabel('Your product *').inputValue(), 'panel'); await accept.click();
    await first.getByText('Telling ZRA it is yours').waitFor(); assert.deepEqual(accepted[1], { orderId: 'po-1', matches: [{ lineId: 'l1', productId: 'panel', quantity: 8 }] }); await first.getByText(/^Accepted/).waitFor({ timeout: 15000 }); await first.getByText('For PO-0001').waitFor();
    // Not ours.
    await second.getByRole('button', { name: 'Check this bill' }).click(); await second.getByRole('button', { name: 'Not ours' }).click(); const refuse = second.getByRole('button', { name: 'Tell ZRA it is not ours' }); assert.equal(await refuse.isDisabled(), true);
    await second.getByLabel(/Why is it not yours/).fill('We never ordered this'); await refuse.click(); await second.getByText(/^Refused/).waitFor(); assert.deepEqual(refused, [{ reason: 'We never ordered this' }]); await fits();
    if (process.env.SHOT_DIR) await area.screenshot({ path: process.env.SHOT_DIR + '/bills-' + width + '.png' });
    // Switched off, or nothing connected: buying looks as it always did.
    off = true; await open(); await page.getByText('Buying from suppliers').waitFor(); await page.getByText('PO-0001').first().waitFor(); assert.equal(await area.count(), 0);
    assert.deepEqual(errors, []); await context.close();
  }));
} finally { await browser.close(); }
console.log('Supplier bills: matched to the order, accepted for what arrived, refused with a reason, hidden when there are none — phone and desktop.');
