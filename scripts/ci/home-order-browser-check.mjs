#!/usr/bin/env node
// Home orders its work areas by what the business opens most. Synthetic API fixtures only.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4186';
const screenshotDir = process.env.OUT_DIR || '/tmp/home-order-browser';
const supabase = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(supabase).hostname.split('.')[0] + '-auth-token';
const organizationId = 'b3d2c3f1-4f0e-4d0a-9d55-1f1a2b3c4d5e';
const user = { id: '0d0f4a52-6c1e-4b8e-a2c4-6f0e2b9d1a11', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.com', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
const session = { access_token: 'qa-fixture-token', token_type: 'bearer', expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'qa-fixture-refresh', user };
const permissions = ['organization.read', 'organization.manage','payments.manage', 'site.read', 'customer.read', 'customer.write', 'situation.read', 'work.read', 'work.execute', 'paygo.read', 'sales.read'];
const areas = ['CUSTOMER_MANAGEMENT', 'CUSTOMER_SUPPORT', 'SALES', 'PAYMENT_RECONCILIATION', 'COLLECTIONS', 'PAYGO', 'SITE_MANAGEMENT', 'STOCK', 'INSTALLATION', 'FIELD_SERVICE', 'MAINTENANCE'];

const cases = [
  { name: 'pay-as-you-go', models: ['PAYGO_PROVIDER'], groups: ['Payments', 'Customers', 'Service and repairs'], firstJob: 'Pay-as-you-go accounts', firstAction: 'Check a payment' },
  { name: 'installer', models: ['SOLAR_INSTALLER'], groups: ['Installations', 'Service and repairs', 'Payments'], firstJob: 'Quotes and invoices', firstAction: 'Book a service or repair job' },
  { name: 'shop', models: ['DISTRIBUTOR'], groups: ['Payments', 'Sites', 'Customers'], firstJob: 'Quotes and invoices', firstAction: 'Bring customers in' },
  { name: 'not said', models: [], groups: ['Customers', 'Payments', 'Sites'], firstJob: 'Quotes and invoices', firstAction: 'Check a payment' },
];

await mkdir(screenshotDir, { recursive: true });
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  for (const business of cases) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
    await context.addInitScript(({ key, value, orgId }) => { localStorage.setItem(key, JSON.stringify(value)); sessionStorage.setItem('enerlectra.activeOrganizationId', orgId); }, { key: storageKey, value: session, orgId: organizationId });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const path = url.pathname.slice(4);
      if (path === '/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: organizationId, name: 'Fixture Energy', roles: ['OWNER'] }] } });
      if (path === '/organization/context') return route.fulfill({ json: { organizationId, permissions, canManage: true, canReadNotifications: false,
        capabilityActivation: areas.map(key => ({ key, state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [], explanation: 'Fixture' })),
        operatingContext: { profileName: 'Operations', profileConfiguration: { business_models: business.models }, capabilities: areas, capabilityConfiguration: {}, capabilityStatuses: Object.fromEntries(areas.map(key => [key, 'ENABLED'])), policies: {} } } });
      if (path === '/workspace/capabilities') return route.fulfill({ json: { organizationId, capabilities: [], registry: { entries: areas.map(key => ({ key, label: key, requiredPermission: 'organization.read', kind: 'NATIVE', enabled: true, authorized: true, readiness: 'AVAILABLE' })), connectionsVisible: true, connections: [] } } });
      return route.fulfill({ json: { organizationId, items: [], records: [], customers: [], approvals: [], more: [] } });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    // The next locator proves the app is rendered; a whole-document load event
    // is unrelated to ordering and can wait on nonessential assets.
    const response = await page.goto(origin + '/workspace', { waitUntil: 'commit' });
    assert.ok(response?.ok(), 'workspace document returned successful HTTP');
    const workAreas = page.locator('.home-facelift').getByRole('region', { name: 'Work areas' });
    await workAreas.locator('.home-work-group h3').first().waitFor();
    const groups = await workAreas.locator('.home-work-group h3').allTextContents();
    assert.deepEqual(groups.slice(0, 3), business.groups, business.name + ': work areas follow what this business opens most');
    const payments = workAreas.getByRole('region', { name: 'Payments' });
    assert.equal((await payments.getByRole('button').first().textContent()).trim(), business.firstJob, business.name + ': first payment job');
    const start = page.locator('.home-facelift').getByRole('region', { name: 'Start work' });
    assert.equal((await start.locator('strong').first().textContent()).trim(), business.firstAction, business.name + ': first way to start work');
    // One action per work area, and these businesses do after-sales work, so a support case is second.
    const actions = (await start.locator('strong').allTextContents()).map(text => text.trim());
    assert.equal(actions[1], 'Open a support case', business.name + ': support case right after the main job');
    assert.ok(!(actions.includes('Add a customer') && actions.includes('Bring customers in')), business.name + ': one customer action');
    assert.equal(groups.length, new Set(groups).size, 'no group shows twice');
    assert.deepEqual(errors, []);
    await page.screenshot({ path: `${screenshotDir}/home-${business.name.replaceAll(' ', '-')}.png`, fullPage: true });
    await context.close();
  }
  console.log('Home order browser check passed');
} finally {
  await browser.close();
}
