#!/usr/bin/env node
// Equipment makers: from Connections, an owner signs in to Victron or Deye on the same screen, sees the
// systems it found, and matches one to its equipment record. Synthetic fixtures only; no maker is contacted.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const user = { id: 'fixture-owner', aud: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = 'equipment-owner-org';
const makers = {
  VICTRON_VRM: { name: 'Victron', maker: 'Victron Energy', key: 'victron-vrm', fields: [{ key: 'token', label: 'Access token', secret: true, help: 'In VRM, open Preferences.' }],
    fill: { 'Access token': 'made-up-token-for-this-check' }, sent: { token: 'made-up-token-for-this-check' } },
  DEYE_CLOUD: { name: 'Deye', maker: 'Deye', key: 'deye-cloud', fields: [
    { key: 'region', label: 'Where your DeyeCloud account was opened', secret: false, options: [{ value: 'eu1', label: 'Africa, Europe, Middle East or Asia' }, { value: 'us1', label: 'The Americas' }] },
    { key: 'appId', label: 'App ID', secret: false }, { key: 'appSecret', label: 'App secret', secret: true }, { key: 'account', label: 'DeyeCloud email or username', secret: false },
    { key: 'password', label: 'DeyeCloud password', secret: true, help: 'Used once to sign in. Enerlectra does not keep it.' }, { key: 'company', label: 'Company name in DeyeCloud', secret: false, optional: true }],
    fill: { 'App ID': '201911067156002', 'App secret': 'made-up-secret', 'DeyeCloud email or username': 'office@example.test', 'DeyeCloud password': 'made-up-password' },
    sent: { region: 'eu1', appId: '201911067156002', appSecret: 'made-up-secret', account: 'office@example.test', password: 'made-up-password' } },
  SOLARMAN: { name: 'SOLARMAN', maker: 'SOLARMAN', key: 'solarman', fields: [
    { key: 'appId', label: 'App ID', secret: false }, { key: 'appSecret', label: 'App secret', secret: true }, { key: 'account', label: 'SOLARMAN email or username', secret: false },
    { key: 'password', label: 'SOLARMAN password', secret: true }, { key: 'company', label: 'Company name in SOLARMAN', secret: false, optional: true }],
    fill: { 'App ID': '201911067156002', 'App secret': 'made-up-secret', 'SOLARMAN email or username': 'office@example.test', 'SOLARMAN password': 'made-up-password' },
    sent: { appId: '201911067156002', appSecret: 'made-up-secret', account: 'office@example.test', password: 'made-up-password' } },
};
const asset = { id: 'asset-1', organization_id: org, site_id: 'site-1', customer_id: null, asset_type: 'Inverter', manufacturer: 'Victron Energy', model: 'MultiPlus-II', serial_number: 'HQ1', status: 'ACTIVE', installed_at: null, metadata: {} };
const site = { id: 'site-1', organization_id: org, name: 'Chilenje clinic', address: 'Lusaka', status: 'ACTIVE', customer_id: null };

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  await Promise.all([[360, 'VICTRON_VRM'], [1280, 'DEYE_CLOUD'], [390, 'SOLARMAN']].map(async ([width, providerKey]) => {
    const maker = makers[providerKey];
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(({ key, session, org }) => {
      localStorage.setItem(key, JSON.stringify(session)); sessionStorage.setItem('enerlectra.activeOrganizationId', org);
    }, { key: storageKey, session, org });
    let connection = null, reads = 0, refuse = true, failLink = true;
    let empty = false;
    const signIns = [], links = [], created = [], statuses = [];
    const devices = [{ id: 'dev-1', kind: 'INVERTER', model: 'MultiPlus-II', serialNumber: null }, { id: 'dev-2', kind: 'BATTERY', model: 'Battery 5.1', serialNumber: 'BAT-9' }, { id: 'dev-3', kind: 'GATEWAY', model: 'Gateway', serialNumber: null }]
      .map(d => ({ siteName: 'Chilenje clinic', manufacturer: maker.maker, online: true, lastReportedAt: '2026-12-29T07:00:00Z', equipment: null, ...d }));
    await context.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url()), p = url.pathname;
      if (url.origin === authOrigin && p.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.origin !== origin) return route.abort();
      if (!p.startsWith('/api/')) return route.continue();
      if (p === '/api/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: org, name: 'Sunrise Solar', roles: ['OWNER'] }] } });
      if (p === '/api/organization/context') return route.fulfill({ json: { organizationId: org, canManage: true, permissions: ['organization.manage', 'asset.read', 'asset.write', 'site.read', 'site.write'], operatingContext: { capabilities: ['MONITORING'] }, capabilityActivation: [] } });
      if (p === '/api/workspace/capabilities') return route.fulfill({ json: { organizationId: org, capabilities: [], registry: { entries: [], connections: [] } } });
      if (p === '/api/integrations/connections/jobs') return route.fulfill({ json: { organizationId: org, jobs: [{ key: 'EQUIPMENT_ALERTS', title: 'Know when equipment has a problem', example: '', workAreas: ['MONITORING'], freeWay: null,
        tools: Object.entries(makers).map(([key, m]) => ({ key: m.key, providerKey: key, name: m.name, adds: 'Faults arrive on the equipment record.', setup: 'WITH_HELP', steps: ['Sign in.'], whoPays: 'Free.', status: 'AVAILABLE', state: 'NOT_CONNECTED', connectionId: null })) }] } });
      if (p === '/api/integrations/connections/catalogue') return route.fulfill({ json: { categories: [], integrations: Object.entries(makers).map(([key, m]) => ({ providerKey: key, name: m.name, category: 'ASSET_MONITORING', connectionMethod: 'API_KEY', availability: 'SETUP_REQUIRED', capabilities: [], description: '' })) } });
      if (p === '/api/integrations/connections/conn-1/status') { statuses.push(req.postDataJSON()); connection = null; return route.fulfill({ json: { connection: {}, organizationId: org } }); }
      if (p === '/api/integrations/connections') return route.fulfill({ json: { connections: connection ? [{ id: 'conn-1', connector_key: 'x', provider_key: providerKey, status: 'ACTIVE', display_name: maker.maker, configuration: {}, access_scopes: {}, sync_status: 'CONNECTED', data_categories: [], field_mappings: {}, last_sync_at: null, last_event_at: null, last_error_code: null }] : [], organizationId: org } });
      if (p === '/api/integrations/equipment/' + providerKey + '/sign-in') {
        signIns.push(req.postDataJSON());
        if (refuse) { refuse = false; return route.fulfill({ status: 400, json: { error: maker.maker + ' did not accept these details. Copy them again and try once more.', code: 'EQUIPMENT_SIGN_IN_REFUSED' } }); }
        connection = { id: 'conn-1', account: 'Sunrise Solar', lastCheckedAt: null, signInEndsAt: null, needsSignIn: false, problem: null }; reads = 0;
        return route.fulfill({ json: { connected: true, connectionId: 'conn-1', account: 'Sunrise Solar', organizationId: org } });
      }
      if (p === '/api/integrations/equipment/' + providerKey) {
        if (connection && ++reads > 1) connection.lastCheckedAt = '2026-12-29T07:01:00Z';
        const shown = connection?.lastCheckedAt && !empty ? devices : [];
        return route.fulfill({ json: { organizationId: org, providerKey, maker: maker.maker, fields: maker.fields, connection, deviceCount: shown.length, devices: shown } });
      }
      const link = /^\/api\/integrations\/equipment\/devices\/([^/]+)\/equipment$/.exec(p);
      if (link) {
        const body = req.postDataJSON(); links.push([link[1], body.assetId]);
        if (link[1] === 'dev-2' && failLink) { failLink = false; return route.fulfill({ status: 409, json: { error: 'That equipment is from a different maker.', code: 'EQUIPMENT_LINK_MAKER_MISMATCH' } }); }
        devices.find(d => d.id === link[1]).equipment = body.assetId ? { id: body.assetId, assetType: 'Inverter', manufacturer: maker.maker, model: 'MultiPlus-II', serialNumber: null } : null;
        return route.fulfill({ json: { deviceId: link[1], assetId: body.assetId, faultsLinked: body.assetId === 'asset-1' ? 1 : 0, organizationId: org } });
      }
      if (p === '/api/resources/assets' && req.method() === 'POST') { created.push(req.postDataJSON()); return route.fulfill({ status: 201, json: { success: true, asset: { ...asset, id: 'asset-new' }, organizationId: org } }); }
      if (p === '/api/resources/assets') return route.fulfill({ json: { assets: [asset], organizationId: org, canWrite: true, page: 1, pageSize: 25, total: 1, totalPages: 1 } });
      if (p === '/api/resources/sites') return route.fulfill({ json: { sites: [site], organizationId: org, canWrite: true, page: 1, pageSize: 25, total: 1, totalPages: 1 } });
      return route.fulfill({ json: {} });
    });
    const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(e.message));
    const shot = name => process.env.JOBS_SHOT_DIR ? page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/equipment-' + name + '-' + width + '.png', fullPage: true }) : null;
    await page.goto(origin + '/workspace/settings/connections', { waitUntil: 'domcontentloaded' });
    const list = page.getByRole('region', { name: 'Connections', exact: true });
    for (const m of Object.values(makers)) await list.getByRole('article', { name: m.name, exact: true }).waitFor();
    await list.getByRole('button', { name: 'Start setup ' + maker.name }).click();

    const setup = page.getByRole('region', { name: 'Connect ' + maker.maker });
    const signIn = setup.getByRole('button', { name: 'Sign in to ' + maker.maker });
    assert.equal(await signIn.isDisabled(), true, 'nothing to send yet');
    for (const [label, text] of Object.entries(maker.fill)) await setup.getByLabel(label).fill(text);
    for (const field of maker.fields.filter(f => f.secret)) assert.equal(await setup.getByLabel(field.label).getAttribute('type'), 'password');
    await shot('sign-in');
    await signIn.click();
    await setup.getByRole('alert').filter({ hasText: 'did not accept these details' }).waitFor();
    await signIn.click();
    await setup.getByText('Fetching your systems…').waitFor();
    assert.deepEqual(signIns, [maker.sent, maker.sent]);
    const found = page.getByRole('region', { name: 'Equipment found' });
    await found.waitFor({ timeout: 15000 });
    await setup.getByText(/Last checked/).waitFor();
    for (const field of maker.fields) assert.equal(await setup.getByLabel(field.label).count(), 0, 'the details are not shown again');
    const rows = found.getByRole('list', { name: 'Not matched yet' }).getByRole('listitem');
    assert.equal(await rows.count(), 2, 'a gateway needs no match');

    // Match to a record that is already there.
    await rows.first().getByRole('button', { name: 'Match to equipment' }).click();
    const inverter = rows.first();
    await inverter.getByRole('button', { name: /Search|Choose|Find/ }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /MultiPlus-II/ }).first().click();
    await shot('match');
    await inverter.getByRole('button', { name: 'This is the one' }).click();
    await page.getByText('Matched. 1 fault moved to its record.').waitFor();

    // Add one that is not there yet; a failed match does not make a second record.
    const battery = found.getByRole('list', { name: 'Not matched yet' }).getByRole('listitem').first();
    await battery.getByRole('button', { name: 'Match to equipment' }).click();
    const add = battery.getByRole('button', { name: 'Add as new equipment' });
    assert.equal(await add.isDisabled(), true, 'say where it is installed first');
    await battery.getByRole('button', { name: /Search|Choose|Find/ }).last().click();
    await page.getByRole('dialog').getByRole('button', { name: /Chilenje clinic/ }).first().click();
    await add.click();
    await battery.getByRole('alert').filter({ hasText: 'different maker' }).waitFor();
    await add.click();
    await found.getByText('Every unit is matched to its equipment record.').waitFor();
    assert.deepEqual(created, [{ assetType: 'Battery', manufacturer: maker.maker, model: 'Battery 5.1', serialNumber: 'BAT-9', siteId: 'site-1' }]);
    assert.deepEqual(links, [['dev-1', 'asset-1'], ['dev-2', 'asset-new'], ['dev-2', 'asset-new']]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no horizontal overflow');
    await shot('matched');

    await setup.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await setup.getByRole('button', { name: 'Disconnect ' + maker.maker }).click();
    await signIn.waitFor();
    assert.deepEqual(statuses, [{ status: 'REVOKED' }]);

    // An account with nothing in it is connected, and says so plainly.
    empty = true;
    for (const [label, text] of Object.entries(maker.fill)) await setup.getByLabel(label).fill(text);
    await signIn.click();
    await found.getByText('No systems were found in this account. When one is added in ' + maker.maker + ', it appears here by itself.').waitFor({ timeout: 15000 });
    await setup.getByText(/Last checked/).waitFor();
    assert.equal(await setup.getByRole('alert').count(), 0);
    await shot('empty');

    // When the maker ends the sign-in, a person can sign in again or disconnect.
    Object.assign(connection, { needsSignIn: true, problem: maker.maker + ' ended the sign-in. Faults are not coming in until you sign in again.' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    if (!await setup.isVisible().catch(() => false)) await page.getByRole('button', { name: new RegExp('(Manage|Open|Continue|Start setup).*' + maker.name) }).first().click();
    await setup.getByText('ended the sign-in').waitFor();
    await signIn.waitFor();
    await shot('ended');
    await setup.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await setup.getByRole('button', { name: 'Disconnect ' + maker.maker }).click();
    await setup.getByText('ended the sign-in').waitFor({ state: 'detached' });
    assert.equal(statuses.length, 2);
    assert.deepEqual(errors, []);
    await context.close();
  }));
} finally { await browser.close(); }
console.log('Equipment makers: one screen signs in to Victron and Deye, shows what was found, and matches it to equipment — phone and desktop.');
