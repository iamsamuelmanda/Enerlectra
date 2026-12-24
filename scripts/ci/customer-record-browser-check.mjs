#!/usr/bin/env node
// One customer, three kinds of business: each sees the sections its own work areas produce,
// in the order that kind of business needs them. Fixture data only; one controlled mock case save.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const shots = process.env.CUSTOMER_RECORD_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const key = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = '7d0b2d1e-8f4a-4c2b-9e61-3a1f5c2d9b10';
const customerId = '7d0b2d1e-8f4a-4c2b-9e61-3a1f5c2d9b11';
const user = { id: '7d0b2d1e-8f4a-4c2b-9e61-3a1f5c2d9b12', email: 'owner@example.invalid', aud: 'authenticated' };
const session = { access_token: 'fixture-only', refresh_token: 'fixture-only', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const permissions = ['organization.manage', 'customer.read', 'customer.write', 'relationship.read', 'site.read', 'asset.read', 'work.read', 'situation.read', 'paygo.read', 'sales.read', 'work.execute'];

const businesses = {
  paygo: { models: ['PAYGO_PROVIDER'], workAreas: ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'PAYGO', 'COLLECTIONS', 'CUSTOMER_SUPPORT'],
    first: ['Pay-as-you-go accounts', 'Payment follow-ups'], absent: ['Quotes and invoices'] },
  viewer: { models: ['PAYGO_PROVIDER'], workAreas: ['CUSTOMER_MANAGEMENT','SITE_MANAGEMENT','PAYGO','COLLECTIONS','CUSTOMER_SUPPORT','FIELD_SERVICE'], first: ['Pay-as-you-go accounts','Payment follow-ups'], absent: ['Quotes and invoices'] },
  installer: { models: ['SOLAR_INSTALLER'], workAreas: ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'INSTALLATION', 'WARRANTY', 'FIELD_SERVICE', 'SALES'],
    first: ['Equipment', 'Requests and jobs'], absent: ['Pay-as-you-go accounts', 'Payment follow-ups'] },
  shop: { models: ['DISTRIBUTOR'], workAreas: ['CUSTOMER_MANAGEMENT', 'SALES', 'COLLECTIONS', 'WARRANTY'],
    first: ['Quotes and invoices', 'Payment follow-ups'], absent: ['Pay-as-you-go accounts', 'Sites'] },
};

function overview(business) {
  const on = key => business.workAreas.includes(key);
  return {
    customer: { id: customerId, name: 'Mwansa Banda', phone: '+260970000000', email: null, status: 'ACTIVE', created_at: '2026-03-01T08:00:00Z', metadata: {} },
    sites: on('SITE_MANAGEMENT') ? [{ id: 's1', name: 'Chalala, plot 12', address: 'Lusaka', status: 'ACTIVE', created_at: '2026-03-01T08:00:00Z' }] : [],
    assets: [{ id: 'a1', site_id: on('SITE_MANAGEMENT') ? 's1' : null, asset_type: 'inverter', manufacturer: 'Victron', model: 'MultiPlus', serial_number: 'HQ2201', status: 'ACTIVE', installed_at: '2026-03-04T08:00:00Z' }],
    situations: [], observations: [],
    work: [{ id: 'w1', title: 'Inverter beeping at night', work_type: 'CUSTOMER_SUPPORT', status: 'OPEN', priority: 'NORMAL', created_at: '2026-12-10T08:00:00Z' }],
    operations: on('CUSTOMER_SUPPORT')?[
      {id:'open-case',source:'CUSTOMER_SUPPORT',title:'Customer still needs help',status:'WAITING_CUSTOMER',occurredAt:'2026-12-11T08:00:00Z'},
      {id:'old-case',source:'CUSTOMER_SUPPORT',title:'Resolved service request',status:'RESOLVED',occurredAt:'2026-12-10T08:00:00Z'}
    ]:[], permissions: { customerWrite: true, startWarrantyClaim: on('WARRANTY') },
    workAreas: business.workAreas, businessModels: business.models,
    areas: {
      ...(on('COLLECTIONS') ? { payments: { open: [{ id: 'o1', description: 'Instalment 3 of 12', currency: 'ZMW', left: 250, dueAt: '2027-01-05', status: 'OPEN' }] } } : {}),
      ...(on('PAYGO') ? { paygo: { accounts: [{ id: 'p1', accountNumber: 'PG-0412', status: 'ACTIVE', paidUntil: '2027-01-02', lastPaymentAt: '2026-12-01', currency: 'ZMW', amountPaid: 1200, fullPrice: 4800, lastToken: { at: '2026-12-01T10:00:00Z', deliveryStatus: 'SENT' } }] } } : {}),
      ...(on('SALES') ? { sales: { quotes: [{ id: 'q1', number: 'Q-0031', status: 'SENT', total: 5400, currency: 'ZMW' }], invoices: [] } } : {}),
    },
  };
}

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  for (const [name, business] of Object.entries(businesses)) {
    const effectivePermissions=name==='viewer'?permissions.filter(permission=>!['organization.manage','customer.write','work.execute'].includes(permission)):permissions;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    try {
      const writes = [];let createdCase=null;let supportCreates=0;
      await context.addInitScript(({ key, session, org }) => { localStorage.setItem(key, JSON.stringify(session)); sessionStorage.setItem('enerlectra.activeOrganizationId', org); }, { key, session, org });
      await context.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin === authOrigin && url.pathname.startsWith('/auth/v1/')) return route.fulfill({ json: user });
        if (url.origin !== origin) return route.abort();
        if (!url.pathname.startsWith('/api/')) return route.continue();
        if (req.method()==='POST'&&url.pathname==='/api/capability-operations/CUSTOMER_SUPPORT/records'&&name==='paygo'){
          const body=req.postDataJSON();assert.equal(body.customerId,customerId);assert.equal(body.title,'QA new support case');supportCreates++;
          createdCase={id:'qa-created-case',title:body.title,status:'OPEN',customer_id:customerId,created_at:'2026-12-24T08:00:00Z',updated_at:'2026-12-24T08:00:00Z',details:{}};
          return route.fulfill({status:201,json:{record:createdCase}});
        }
        if (req.method() !== 'GET') { writes.push(req.method() + ' ' + url.pathname); return route.abort(); }
        const empty = { organizationId: org, items: [], records: [], customers: [], parties: [], notifications: [], more: [] };
        if (url.pathname === '/api/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: org, name: 'Example energy business', roles: ['OWNER'] }] } });
        if (url.pathname === '/api/organization/context') return route.fulfill({ json: { organizationId: org, permissions:effectivePermissions, canManage: name!=='viewer',
          operatingContext: { profileName: 'Operating profile', capabilities: business.workAreas, profileConfiguration: { business_models: business.models } }, capabilityActivation: business.workAreas.map(key => ({ key, state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [], explanation: 'Fixture' })) } });
        if (url.pathname === '/api/workspace/capabilities') return route.fulfill({ json: { organizationId: org, capabilities: [], registry: { entries: business.workAreas.map(key => ({ kind: 'NATIVE', key, label: key, authorized: true, enabled: true, readiness: 'AVAILABLE' })), connections: [] } } });
        if (url.pathname === '/api/resources/customers/' + customerId + '/overview') return route.fulfill({ json: overview(business) });
        const record = overview(business);
        if(url.pathname.startsWith('/api/capability-operations/service-cases/CUSTOMER_SUPPORT/'))return route.fulfill({json:{available:false,reason:'NOT_ENABLED',canCreate:false,visits:[],total:0}});
        if(url.pathname==='/api/capability-operations/CUSTOMER_SUPPORT/records')return route.fulfill({json:{...empty,records:createdCase?[createdCase]:[],total:createdCase?1:0,page:1,pageSize:25}});
        if(url.pathname==='/api/capability-operations/CUSTOMER_SUPPORT/records/qa-created-case'&&createdCase)return route.fulfill({json:{record:createdCase}});
        if (url.pathname === '/api/capability-operations/WARRANTY/records') return route.fulfill({ json: { ...empty, records: [{ id: 'r1', title: 'Inverter cuts out at night', status: 'OPEN', created_at: '2026-12-12T08:00:00Z', updated_at: '2026-12-12T08:00:00Z', customer_id: customerId, asset_id: 'a1' }], total: 1, page: 1, pageSize: 25 } });
        if (url.pathname === '/api/resources/customers') return route.fulfill({ json: { ...empty, customers: [{ ...record.customer, organization_id: org }], total: 1 } });
        if (url.pathname === '/api/resources/sites') return route.fulfill({ json: { ...empty, sites: record.sites.map(site => ({ ...site, organization_id: org, customer_id: customerId })), total: record.sites.length } });
        if (url.pathname === '/api/resources/assets') return route.fulfill({ json: { ...empty, assets: record.assets.map(asset => ({ ...asset, organization_id: org, customer_id: customerId })), total: 1 } });
        return route.fulfill({ json: empty });
      });
      const page = await context.newPage();
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/workspace/customers/' + customerId, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Mwansa Banda', level: 1 }).waitFor({ timeout: 30_000 });
      const titles = await page.locator('.customer-profile-stack > section h2').allInnerTexts();
      assert.deepEqual(titles.slice(0, 2), business.first, name + ': sections follow what this business does first');
      for (const absent of business.absent) assert.ok(!titles.includes(absent), name + ': no ' + absent + ' section for a business that does not do it');
      assert.equal(await page.locator('.customer-profile .eyebrow').count(), 0, 'no uppercase labels on the customer page');
      if (name === 'paygo') {
        await page.getByText('Paid until', { exact: false }).first().waitFor();
        await page.getByText(/Last token sent/).waitFor();
        await page.getByText('ZMW 250.00 still to pay').waitFor();
        const open=page.getByRole('region',{name:'Open customer work'});
        await open.getByRole('link',{name:/Customer still needs help/}).waitFor();
        assert.equal(await open.getByRole('link',{name:/Resolved service request/}).count(),0);
        await page.getByRole('link',{name:'Create support case'}).click();
        const caseForm=page.getByRole('form',{name:'New support case'});
        await caseForm.waitFor();
        assert.equal(await caseForm.getByRole('combobox',{name:'Customer'}).inputValue(),customerId);
        assert.equal(await caseForm.getByLabel(/^Case title/).inputValue(),'');
        await caseForm.getByLabel(/^Case title/).fill('QA new support case');
        await caseForm.getByLabel(/^Category/).fill('Equipment fault');
        await caseForm.getByRole('button',{name:'Save case'}).click();
        await page.waitForURL(url=>url.searchParams.get('recordId')==='qa-created-case');
        assert.equal(supportCreates,1);
        await page.getByText('QA new support case',{exact:true}).waitFor();
        await page.getByRole('link',{name:'Open Mwansa Banda'}).click();
        await page.getByRole('heading',{name:'Mwansa Banda',level:1}).waitFor();
        assert.equal(await page.getByRole('link',{name:'Book a visit'}).count(),0,'disabled service work never offered');
      }
      if (name === 'installer') {
        await page.getByText(/Serial HQ2201 · installed/).waitFor();
        await page.getByRole('link',{name:'Book a visit'}).click();
        const visitForm=page.getByRole('form',{name:'Book a visit'});
        await visitForm.waitFor();
        assert.equal(await visitForm.getByRole('combobox',{name:'Customer'}).inputValue(),customerId);
        assert.equal(await visitForm.getByRole('combobox',{name:'Location'}).inputValue(),'s1');
        await page.goBack();await page.getByRole('heading',{name:'Mwansa Banda',level:1}).waitFor();
        if (shots) await page.screenshot({ path: shots + '/customer-' + name + '.png', fullPage: true });
        // A claim starts from the equipment itself: the form opens with the customer, site and equipment chosen.
        await page.getByRole('link', { name: 'Start a warranty claim' }).click();
        await page.waitForURL(url => url.pathname === '/workspace/capabilities/WARRANTY');
        const form = page.getByRole('form', { name: 'Open warranty claim' });
        await form.waitFor({ timeout: 30_000 }).catch(async error => { if (shots) await page.screenshot({ path: shots + '/warranty-failure.png', fullPage: true }); throw error; });
        if (shots) await page.screenshot({ path: shots + '/warranty-claim-form.png', fullPage: true });
        assert.equal(await form.getByRole('combobox', { name: 'Equipment' }).inputValue(), 'a1', 'the equipment is already chosen');
        assert.equal(await form.getByRole('combobox', { name: 'Customer' }).inputValue(), customerId, 'the customer is already chosen');
        assert.equal(await form.getByLabel(/^Record title/).inputValue(), 'Warranty claim: Victron MultiPlus inverter');
        assert.equal(await form.getByLabel(/^Defect description/).inputValue(), '', 'only the fault is left to describe');
        assert.equal(new URL(page.url()).searchParams.get('start'), null, 'the start link is used once');
        await page.locator('article').filter({ hasText: 'Inverter cuts out at night' }).getByText('Victron MultiPlus inverter · Serial HQ2201 · installed Mar 4, 2026').waitFor();
        assert.equal(await page.evaluate(() => document.activeElement?.closest('#native-create-record') !== null), true, 'the cursor is already in the form');
        if (shots) await page.screenshot({ path: shots + '/warranty-claim-form.png', fullPage: true });
        assert.deepEqual(writes, [], 'opening the claim form changes nothing until it is saved');
      }
      if(name==='viewer'){
        assert.equal(await page.getByRole('link',{name:'Create support case'}).count(),0);
        assert.equal(await page.getByRole('link',{name:'Start customer follow-up'}).count(),0);
        assert.equal(await page.getByRole('link',{name:'Book a visit'}).count(),0);
        await page.getByRole('region',{name:'Open customer work'}).getByRole('link',{name:/Customer still needs help/}).waitFor();
      }
      if (name === 'shop') await page.getByText('Quote Q-0031').waitFor();
      if (name === 'paygo') assert.equal(await page.getByRole('link', { name: 'Start a warranty claim' }).count(), 0, 'no warranty action when Warranty is not switched on');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, name + ': no sideways scrolling on a phone');
      if (shots && name !== 'installer') await page.screenshot({ path: shots + '/customer-' + name + '.png', fullPage: true });
      assert.deepEqual(writes, [], 'opening a customer changes nothing');
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  console.log('PASS: one customer page per kind of business — pay-as-you-go, installer and shop each see their own sections in their own order, on a phone.');
} finally { await browser.close(); }
