#!/usr/bin/env node
/**
 * Browser journey evidence for the Home-centric navigation correction.
 *
 * This drives the real client application in Chromium at phone, tablet and
 * desktop widths and records what a person actually sees. The application API
 * is replaced with deterministic fixtures so the journeys can be repeated
 * without touching production data, customer records or provider accounts.
 *
 * It is browser evidence for navigation behaviour, not a substitute for
 * testing the live backend.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:3000 node scripts/ci/home-centric-navigation-check.mjs
 *
 * Environment:
 *   BASE_URL              origin running the Enerlectra client (required)
 *   OUT_DIR               screenshot directory, default /tmp/opencode/home-centric-navigation
 *   SESSION_USER          e-mail used for the seeded session, default owner@example.com
 */

import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const { BASE_URL, OUT_DIR = '/tmp/opencode/home-centric-navigation', SESSION_USER = 'owner@example.com' } = process.env;

if (!BASE_URL) {
  console.error('BASE_URL is required, for example BASE_URL=http://127.0.0.1:3000');
  process.exit(2);
}

const origin = BASE_URL.replace(/\/$/, '');
const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;

const organization = { id: 'org-1', name: 'Acme Energy', roles: ['OWNER'] };
const permissions = [
  'organization.read', 'organization.manage','payments.manage', 'organization.members.manage', 'work.read', 'work.execute',
  'work.assign', 'customer.read', 'customer.write', 'relationship.read', 'relationship.write', 'site.read',
  'site.write', 'asset.read', 'asset.write', 'audit.read', 'action.authorize', 'recommendation.read', 'recommendation.generate', 'situation.read',
];
const nativeCapabilities = [
  ['CUSTOMER_MANAGEMENT', 'Customer management'], ['SITE_MANAGEMENT', 'Sites & assets'],
  ['INSTALLATION', 'Installation'], ['COMMISSIONING', 'Commissioning'], ['WARRANTY', 'Warranty'],
  ['MAINTENANCE', 'Maintenance'], ['FIELD_SERVICE', 'Field service'],
  ['PAYMENT_RECONCILIATION', 'Payment reconciliation'], ['COLLECTIONS', 'Collections'],
  ['CUSTOMER_SUPPORT', 'Customer support'], ['REMOTE_SERVICE', 'Remote service'],
  ['MONITORING', 'Monitoring'], ['CONTRACT_MANAGEMENT', 'Contract management'],
  ['PORTFOLIO_REPORTING', 'Portfolio reporting'],
];
const emptyMetrics = { openSituations: 0, criticalSituations: 0, highPriorityWork: 0, unassignedWork: 0, overdueWork: 0, oldestOpenAt: null };

// A representative agreement and one of its agreed actions, used to prove that configuration
// opened from a specific record resumes that record rather than the work-area register.
const contractRecord = {
  id: 'contract-42',
  title: 'Municipal supply agreement — Acme Energy',
  status: 'ACTIVE',
  contract_reference: 'AGR-2026-042',
  contract_type: 'SUPPLY',
  effective_from: '2026-01-01',
  effective_to: '2027-12-31',
  created_at: '2026-01-01T00:00:00.000Z',
  obligations: [{
    id: 'action-7',
    title: 'Submit signed service-level annexe',
    status: 'OPEN',
    ownerId: null,
    dueAt: '2026-12-20',
    outcome: null,
    evidence: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'actor-1',
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'actor-1',
    completedAt: null,
  }],
};

const failures = [];
const evidence = [];

function check(name, passed, detail = '') {
  if (passed) {
    evidence.push(`PASS ${name}${detail ? ' — ' + detail : ''}`);
    console.log(`PASS ${name}${detail ? ' — ' + detail : ''}`);
    return;
  }
  failures.push(`${name}${detail ? ' — ' + detail : ''}`);
  console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
}

function contextPayload(state) {
  const enabled = state.enabledCapabilities;
  return {
    organizationId: organization.id,
    canManage: state.canManage,
    permissions: state.permissions,
    operatingContext: {
      profileId: 'profile-1',
      profileName: 'Operating profile',
      profileConfiguration: state.profileConfiguration,
      capabilities: [...enabled],
      capabilityConfiguration: {},
      capabilityStatuses: Object.fromEntries(nativeCapabilities.map(([key]) => [key, enabled.has(key) ? 'ENABLED' : 'DISABLED'])),
      policies: {},
    },
    capabilityActivation: nativeCapabilities.map(([key]) => ({
      key,
      state: enabled.has(key) ? 'AVAILABLE' : 'NOT_AVAILABLE',
      supportedWorkflows: enabled.has(key) ? ['review records'] : [],
      missingWorkflows: enabled.has(key) ? [] : ['set up this work area'],
      explanation: enabled.has(key) ? 'Available for your team.' : 'Not set up for your business yet.',
    })),
  };
}

function workspaceCapabilitiesPayload(state) {
  const entries = nativeCapabilities.map(([key, label]) => ({
    key,
    kind: 'NATIVE',
    label,
    enabled: state.enabledCapabilities.has(key),
    readiness: state.enabledCapabilities.has(key) ? 'AVAILABLE' : 'NOT_AVAILABLE',
    access: 'INTERNAL',
    authorized: true,
    requiredPermission: 'work.read',
    supportedWorkflows: state.enabledCapabilities.has(key) ? ['review records'] : [],
    missingWorkflows: state.enabledCapabilities.has(key) ? [] : ['set up this work area'],
    explanation: state.enabledCapabilities.has(key) ? 'Available for your team.' : 'Not set up for your business yet.',
    rendererKey: 'native-workspace',
  }));
  return {
    organizationId: organization.id,
    capabilities: [],
    registry: { entries, nativeCapabilities: entries, connectedCapabilities: [], connections: [], connectionsVisible: true },
    generatedAt: new Date().toISOString(),
  };
}

function apiResponse(state, pathname, method, body) {
  if (pathname === '/onboarding/organizations') {
    if (method === 'POST') {
      state.organizations = [organization];
      state.enabledCapabilities = new Set(['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT']);
      return { organizations: state.organizations, organizationId: organization.id };
    }
    return { organizations: state.organizations };
  }
  if (pathname === '/organization/context') {
    if (method === 'PUT') {
      const selected = (body && Array.isArray(body.capabilities) ? body.capabilities : [])
        .filter(item => item && item.status === 'ENABLED')
        .map(item => item.key);
      if (selected.length || body?.capabilities?.length) state.enabledCapabilities = new Set(selected);
      state.profileSaves.push(body);
      state.profileConfiguration = body?.profileConfiguration ?? state.profileConfiguration;
      return { success: true, ...contextPayload(state) };
    }
    return contextPayload(state);
  }
  if (pathname === '/intelligence/ellie/conversations') return { conversations: [] };
  if (pathname === '/evidence/documents') return { organizationId: organization.id, documents: [] };
  if (pathname === '/capability-operations/monitoring/attention') {
    const record=state.monitoringAlert;
    const item=record&&{ id:record.id,title:record.title,status:record.status,severity:record.severity,nextStep:record.owner_id?'Review the native alert.':'Assign this alert to a technician.',href:'/workspace/capabilities/MONITORING?recordId='+record.id };
    const canRoute=state.permissions.includes('work.assign')&&state.permissions.includes('work.execute');
    return { organizationId:organization.id,items:item&&record.owner_id===state.monitoringActor?[item]:[],
      ...(canRoute?{routing:{items:item&&!record.owner_id?[item]:[],more:false}}:{}) };
  }
  if(pathname==='/capability-operations/MONITORING/records'&&state.monitoringAlert) return { records:[state.monitoringAlert],actorId:state.monitoringActor,total:1 };
  if(pathname==='/capability-operations/MONITORING/records/'+state.monitoringAlert?.id&&method==='PATCH') {
    state.monitoringAlert={...state.monitoringAlert,owner_id:body?.ownerId??null};
    return {record:state.monitoringAlert};
  }
  if(pathname==='/capability-operations/assignable-members'&&state.monitoringAlert) return {members:[{actorId:'tech-1',name:'Test technician'}]};

  if (pathname === '/workspace/capabilities') return workspaceCapabilitiesPayload(state);
  if (state.contract) {
    if (pathname === '/capability-operations/CONTRACT_MANAGEMENT/records') {
      return { actorId: 'actor-1', records: [state.contract], page: 1, pageSize: 1, total: 1 };
    }
    if (pathname === '/capability-operations/CONTRACT_MANAGEMENT/records/contract-42/events') return { events: [] };
    if (pathname === '/capability-operations/contracts/contract-42/action-work') return { links: [], organizationId: organization.id };
  }
  if (pathname === '/capability-operations/assignable-members') return { members: [] };
  if (pathname === '/operations/queue') return { situations: [], metrics: emptyMetrics, organizationId: organization.id, permissions: state.permissions };
  if (pathname === '/operations/work') return { work: [], organizationId: organization.id, permissions: state.permissions, total: 0, summary: { open: 0, unassigned: 0, overdue: 0 } };
  if (pathname === '/resources/customers') return { customers: [], organizationId: organization.id, canWrite: true, page: 1, pageSize: 20, total: 0, totalPages: 1 };
  if (pathname === '/resources/parties') return { parties: [], organizationId: organization.id };
  if (pathname === '/resources/relationship-types') return { relationshipTypes: [], organizationId: organization.id };
  if (pathname === '/resources/sites') return { sites: [], organizationId: organization.id, canWrite: true, total: 0 };
  if (pathname === '/resources/assets') return { assets: [], organizationId: organization.id, canWrite: true, total: 0 };
  if (pathname === '/integrations/connections') return { connections: state.connections, organizationId: organization.id };
  if (pathname === '/integrations/connections/jobs') return {organizationId:organization.id,jobs:[{
    key:'MESSAGE_CUSTOMERS',title:'Message customers',example:'Read customer messages',workAreas:['CUSTOMER_SUPPORT'],
    freeWay:{title:'Manual',how:'Use your phone',status:'AVAILABLE'},tools:[
      {key:'gmail',providerKey:'GOOGLE_WORKSPACE',name:'Gmail',adds:'Read business email',setup:'ONE_TAP',steps:['Authorize read-only Gmail access'],whoPays:'Free',status:'AVAILABLE',state:'NOT_CONNECTED',connectionId:null},
      {key:'whatsapp-business',providerKey:'WHATSAPP_BUSINESS',name:'WhatsApp Business',adds:'Reply to support cases',setup:'ONE_TAP',steps:['Authorize your number'],whoPays:'Provider pricing',status:'AVAILABLE',state:'NOT_CONNECTED',connectionId:null}
    ]}]};
  if (pathname === '/integrations/connections/catalogue') return state.catalogue;
  return {};
}

const session = {
  access_token: 'navigation-check-access-token',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  refresh_token: 'navigation-check-refresh-token',
  user: {
    id: 'actor-1', aud: 'authenticated', role: 'authenticated', email: SESSION_USER,
    app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString(),
  },
};

async function openWorkspace(browser, options = {}) {
  const state = {
    organizations: options.organizations ?? [organization],
    enabledCapabilities: new Set(options.enabledCapabilities ?? ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT']),
    canManage: options.canManage ?? true,
    permissions: options.permissions ?? permissions,
    contract: options.contract ?? null,
    monitoringAlert:options.monitoringAlert??null,
    monitoringActor:options.monitoringActor??'actor-1',
    delays: options.delays ?? {},
    connections: options.connections ?? [],
    profileConfiguration: options.profileConfiguration ?? {},
    profileSaves: [],
    catalogue: options.catalogue ?? { integrations: [] },
  };
  const context = await browser.newContext({ viewport: options.viewport || { width: 1440, height: 1000 } });
  await context.addInitScript(({ key, value, organizationId }) => {
    window.localStorage.setItem(key, JSON.stringify(value));
    window.sessionStorage.setItem('enerlectra.activeOrganizationId', organizationId);
  }, { key: storageKey, value: session, organizationId: organization.id });
  await context.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname.replace(/^\/api/, '');
    let body = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    const delay = state.delays[pathname];
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const payload = apiResponse(state, pathname, request.method(), body);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
  });
  await context.route('**/auth/v1/**', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(session.user) });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  return { context, page, state, pageErrors };
}

function pathOf(page) {
  return new URL(page.url()).pathname;
}

const AUTH_SCREEN = /SECURE WORKSPACE ACCESS/;
const ERROR_SCREEN = /Something went wrong|This situation is not in the current organization queue|Page not found|Could not load this|Work could not be loaded|Tools could not be loaded/;
const LOADING_TEXT = /Opening…|Loading capability permissions|Loading work…|Checking work…|Loading related work…|Loading…|Synchronizing…/;

// A responsive check is only meaningful when the intended screen is actually on show: the URL must
// match, the screen's own content must be visible, loading must have finished, and the page must not
// be a sign-in screen or a handled error state.
async function inspectScreen(page, spec) {
  const path = pathOf(page);
  const text = await page.locator('body').innerText().catch(() => '');
  const markerVisible = await spec.marker(page).isVisible().catch(() => false);
  const loaderPresent = (await page.locator('.home-loader').count()) > 0;
  const connectionsBusy = (await page.locator('.connections-center[aria-busy="true"]').count()) > 0;
  const screenBusy = spec.busy ? await spec.busy(page).catch(() => false) : false;
  const loading = loaderPresent || connectionsBusy || screenBusy || LOADING_TEXT.test(text);
  const authScreen = AUTH_SCREEN.test(text);
  const errorScreen = ERROR_SCREEN.test(text);
  return {
    path,
    urlOk: path === spec.url,
    markerVisible,
    loading,
    authScreen,
    errorScreen,
    ok: path === spec.url && markerVisible && !loading && !authScreen && !errorScreen,
  };
}

// Wait for the screen's own asynchronous work to finish. Each screen declares an observable
// completion condition; a fixed sleep is never treated as proof that the screen has loaded.
async function waitForScreen(page, spec) {
  await spec.marker(page).waitFor({ timeout: 20_000 }).catch(() => {});
  if (spec.ready) await spec.ready(page).catch(() => {});
}

function describeScreen(state) {
  return `url ${state.path}${state.urlOk ? '' : ' (unexpected)'}${state.markerVisible ? '' : ' · screen content missing'}${state.loading ? ' · still loading' : ''}${state.authScreen ? ' · authentication screen' : ''}${state.errorScreen ? ' · error state' : ''}`;
}

async function run() {
  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch(process.env.NAVIGATION_CHROMIUM_EXECUTABLE ? { executablePath: process.env.NAVIGATION_CHROMIUM_EXECUTABLE } : {});

  try {
    const toolGroups = [
      ['PAYGO_CREDIT_OPERATIONS', 'PAYGo & credit operations', ['PAYGOPS', 'PaygOps']],
      ['MESSAGING', 'Communications', ['GOOGLE_WORKSPACE', 'Google'], ['WHATSAPP_BUSINESS', 'WhatsApp Business']],
      ['MOBILE_MONEY', 'Payments', ['FLUTTERWAVE', 'Flutterwave']],
      ['ACCOUNTING_ERP', 'Accounting & ERP', ['ODOO', 'Odoo']],
      ['ASSET_MONITORING', 'Asset monitoring', ['SOLARMAN', 'SOLARMAN']],
      ['SOLAR_DESIGN', 'Solar design & engineering', ['OPENSOLAR', 'OpenSolar']],
    ];
    const catalogueFixture = {
      categories: toolGroups.map(([key, label]) => ({ key, label, description: 'Tools for this business area.' })),
      integrations: toolGroups.flatMap(([category, , ...tools]) => tools.map(([providerKey, name]) => ({
        providerKey, name, category,
        description: 'Reference integration with a deliberately long mobile-friendly description.',
        availability: providerKey === 'GOOGLE_WORKSPACE' ? 'AVAILABLE' : providerKey === 'WHATSAPP_BUSINESS' ? 'SETUP_REQUIRED' : 'COMING_SOON',
        workAreas: [{ key: 'CUSTOMER_SUPPORT', label: 'Customer support' }, { key: 'PAYMENT_RECONCILIATION', label: 'Payment reconciliation' }],
      }))),
    };
    // Repeat a provider in the fixture; the UI should keep exactly one entry.
    catalogueFixture.integrations.push({ ...catalogueFixture.integrations[0] });
    for (const width of [320, 1360]) {
      const { context, page, pageErrors } = await openWorkspace(browser, {
        viewport: { width, height: 900 }, catalogue: catalogueFixture,
        connections: [{ id: 'lenco-existing', provider_key: 'LENCO_MOBILE_MONEY', display_name: 'Legacy merchant account', status: 'ACTIVE', sync_status: 'HEALTHY', configuration: {}, authorization_required: false }, { id:'proof-odoo-account',provider_key:'ODOO',display_name:'Existing Odoo record',status:'SUSPENDED',sync_status:'IDLE',configuration:{},authorization_required:false }],
      });
      await page.goto(origin + '/workspace/settings/connections', { waitUntil: 'domcontentloaded' });
      const directory=page.getByRole('region',{name:'Connections',exact:true});
      await directory.waitFor();
      for (const name of ['PaygOps','Flutterwave','SOLARMAN','OpenSolar','Odoo']) {
        check(name+' is not advertised at '+width, await directory.getByText(name,{exact:true}).count()===0);
      }
      check('Google and WhatsApp appear once at '+width,
        await directory.getByRole('article',{name:'Google',exact:true}).count()===1
        && await directory.getByRole('article',{name:'WhatsApp Business',exact:true}).count()===1);
      check('Tools fit the viewport at '+width, await directory.evaluate(element => element.scrollWidth <= element.clientWidth + 1 && element.getBoundingClientRect().right <= window.innerWidth + 1));
      check('Tools are a flat SVG-led list at '+width, await directory.evaluate(element => {
        const rows=[...element.querySelectorAll('.tools-directory-row')];
        return rows.length===2 && rows.every(row=>getComputedStyle(row).borderRadius==='0px' && row.querySelector('svg'))
          && [...element.querySelectorAll('button')].every(button=>button.getBoundingClientRect().height>=44 && button.getBoundingClientRect().width>=44);
      }));
      const existing=page.getByRole('region',{name:'Existing connections',exact:true});
      check('Existing unavailable provider stays manageable at '+width,
        await existing.getByRole('button',{name:'Manage existing Odoo connections'}).count()===1);
      await existing.getByRole('button',{name:'Manage existing Odoo connections'}).click();
      check('Unavailable provider shows existing account only at '+width,
        await page.getByText('Existing Odoo record',{exact:true}).isVisible() && await page.getByText(/New connections aren’t available/).isVisible()
        && await page.getByRole('button',{name:/Resume|Connect Odoo|Set up Odoo/i}).count()===0);
      await page.getByRole('button',{name:'All tools'}).click();
      await directory.getByRole('button',{name:'Connect Google'}).click();
      check('Ready tool reaches existing consent entry at '+width, await page.getByRole('button',{name:'Connect Gmail'}).isVisible());
      await page.getByRole('button',{name:'All tools'}).click();
      await page.getByRole('button',{name:'Manage existing Lenco connections'}).click();
      check('Existing Lenco remains manageable, not newly connectable, at ' + width,
        await page.getByText('Legacy merchant account',{exact:true}).first().isVisible() && await page.getByText(/New Lenco connections are no longer offered/).isVisible());
      await page.goto(origin+'/workspace',{waitUntil:'domcontentloaded'});
      await page.locator('.home-experience').first().waitFor();
      check('Main has no six-category catalogue at '+width, await page.locator('.connections-catalogue').count() === 0);
      check('Catalogue journey produced no page errors at '+width,pageErrors.length === 0,pageErrors.join(' | '));
      await context.close();
    }

    // The real Connections entry must keep one Google account and one action per application.
    for (const width of [320, 1360]) {
      const googleConnection = {id:'google-account-proof',provider_key:'GOOGLE_WORKSPACE',display_name:'Google account',
        status:'ACTIVE',sync_status:'HEALTHY',last_error_code:null,authorization_required:false,access_scopes:{read:true},
        configuration:{provider_identity:{email:'business@example.com'},granted_provider_scopes:['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/calendar.events.owned']}};
      const catalogue={...catalogueFixture,integrations:catalogueFixture.integrations.map(entry=>entry.providerKey==='GOOGLE_WORKSPACE'?{...entry,capabilities:['gmail_read','gmail_send','sheets_picker','calendar'].map(key=>({key,availability:'AVAILABLE'}))}:entry)};
      const {context,page,pageErrors}=await openWorkspace(browser,{viewport:{width,height:900},catalogue,connections:[googleConnection]});
      await page.goto(origin+'/workspace/settings/connections',{waitUntil:'domcontentloaded'});
      await page.getByRole('button',{name:'Connect Google'}).click();
      const account=page.locator('.google-account');
      await account.waitFor();
      check('Google account has 3 distinct app rows at '+width,await account.getByText('business@example.com',{exact:true}).count()===1 && await account.locator('.google-app-row').count()===3);
      check('Google apps show their actual access and one primary action at '+width,
        await account.getByRole('region',{name:'Gmail',exact:true}).getByRole('button',{name:'Open Gmail',exact:true}).isVisible()
        && await account.getByRole('region',{name:'Google Sheets',exact:true}).getByText('File-by-file access',{exact:true}).isVisible()
        && await account.getByRole('link',{name:'Open Google Sheets',exact:true}).isVisible()
        && await account.getByRole('link',{name:'Open Google Calendar',exact:true}).isVisible());
      check('Google management and send permissions are disclosed only on request at '+width,
        !await account.getByRole('button',{name:'Disconnect',exact:true}).isVisible()
        && !await account.getByRole('button',{name:'Allow staff to send email',exact:true}).isVisible());
      await account.getByText('Email permissions',{exact:true}).click();
      check('Google send permission is still reachable at '+width,await account.getByRole('button',{name:'Allow staff to send email',exact:true}).isVisible());
      await account.getByText('Manage connection',{exact:true}).click();
      check('Google account management is still reachable at '+width,await account.getByRole('button',{name:'Disconnect',exact:true}).isVisible());
      check('Google app rows fit and remain touchable at '+width,await account.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=window.innerWidth+1 && [...el.querySelectorAll('.google-app-row > .button')].every(button=>button.getBoundingClientRect().height>=44)));
      check('Google account journey produces no page errors at '+width,pageErrors.length===0,pageErrors.join(' | '));
      await context.close();
    }
    // A frontend deployment can land before the backend has the category contract.
    {
      const {context, page} = await openWorkspace(browser, {catalogue: {
        integrations: catalogueFixture.integrations.filter(item => item.providerKey === 'GOOGLE_WORKSPACE')
          .map(item => ({...item, category:'PRODUCTIVITY'})),
      }});
      await page.goto(origin + '/workspace/settings/connections', {waitUntil:'domcontentloaded'});
      const googleEntry=page.getByRole('region',{name:'Connections',exact:true}).getByRole('article',{name:'Google',exact:true});
      await googleEntry.getByRole('button',{name:'Connect Google',exact:true}).waitFor();
      check('Old catalogue response keeps Google setup reachable in the current connections directory',await googleEntry.getByText('Google',{exact:true}).isVisible());
      await googleEntry.getByRole('button',{name:'Connect Google',exact:true}).click();
      check('Old catalogue response still reaches the Google consent entry',await page.getByRole('button',{name:'Connect Gmail',exact:true}).isVisible());
      await context.close();
    }
    for (const width of [320, 1360]) {
      const {context, page, state} = await openWorkspace(browser, {
        viewport: {width, height: 900},
        profileConfiguration: {operating_model_description: 'We maintain solar sites.', customer_segments: ['Schools'], retained_setting: 'keep me'},
      });
      await page.goto(origin+'/workspace/settings/organisation',{waitUntil:'domcontentloaded'});
      const question=page.getByLabel('What does your business do? (optional)',{exact:true});
      const save=page.getByRole('button',{name:'Save business profile'});
      await question.waitFor();
      check('Business profile starts with the saved optional summary at '+width,
        await question.inputValue()==='We maintain solar sites.' && !(await page.getByPlaceholder('Households, businesses, public institutions').isVisible()));
      await page.locator('form').filter({has:question}).evaluate(form => form.requestSubmit());
      check('Unchanged profile cannot be saved at '+width, await save.isDisabled() && state.profileSaves.length===0);
      check('Business profile does not spill on screen at '+width, await page.locator('.settings-profile').evaluate(element=>element.scrollWidth <= element.clientWidth+1 && element.getBoundingClientRect().right <= window.innerWidth+1));
      await page.getByText('More business details (optional)',{exact:true}).click();
      check('Existing profile details stay available at '+width, await page.getByPlaceholder('Households, businesses, public institutions').inputValue()==='Schools');
      await question.fill('We maintain and inspect solar sites.');
      await save.click();
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent?.includes('Save business profile') && button.disabled));
      check('Saving one answer preserves unchanged information at '+width,
        state.profileSaves.length===1 && state.profileConfiguration.operating_model_description === 'We maintain and inspect solar sites.' &&
        state.profileConfiguration.retained_setting === 'keep me' && state.profileConfiguration.customer_segments[0] === 'Schools' &&
        !Object.hasOwn(state.profileConfiguration,'operating_activities'));
      await context.close();
    }
    for (const width of [320, 1360]) {
      const viewport = {width,height:900};
      const {context,page,pageErrors} = await openWorkspace(browser,{viewport,enabledCapabilities:['PAYMENT_RECONCILIATION','COLLECTIONS','FIELD_SERVICE','SITE_MANAGEMENT','CUSTOMER_SUPPORT']});
      await page.goto(origin+'/workspace',{waitUntil:'domcontentloaded'});
      const payments=page.getByRole('region',{name:'Payments',exact:true});
      await payments.waitFor();
      const start=page.getByRole('region',{name:'Work areas',exact:true});
      check('Payment jobs are together and single links at '+width,
        await payments.getByRole('button',{name:'Check payments',exact:true}).count()===1 && await payments.getByRole('button',{name:'Follow up on payments',exact:true}).count()===1);
      check('Support, field and site jobs appear just once at '+width,
        await start.getByRole('button',{name:'Support cases',exact:true}).count()===1 && await start.getByRole('button',{name:'Site visits',exact:true}).count()===1 && await start.getByRole('button',{name:'Find a site',exact:true}).count()===1);
      check('Authorized directory has no unavailable reports or tools at '+width, await start.getByRole('region',{name:/Reports|Connected tools/}).count()===0);
      check('Home work directory fits the viewport at '+width, await start.evaluate(element=>element.scrollWidth <= element.clientWidth+1 && element.getBoundingClientRect().right <= window.innerWidth+1));
      await payments.getByRole('button',{name:'Check payments',exact:true}).click();
      await page.waitForURL('**/workspace/capabilities/PAYMENT_RECONCILIATION');
      await page.goto(origin+'/workspace',{waitUntil:'domcontentloaded'});
      await payments.getByRole('button',{name:'Follow up on payments',exact:true}).click();
      await page.waitForURL('**/workspace/capabilities/COLLECTIONS');
      check('Payment jobs retain their original routes at '+width,pageErrors.length===0 && pathOf(page)==='/workspace/capabilities/COLLECTIONS');
      await context.close();

      const empty = await openWorkspace(browser,{viewport,enabledCapabilities:[], permissions:['organization.read'],canManage:false});
      await empty.page.goto(origin+'/workspace',{waitUntil:'domcontentloaded'});
      const emptyStart=empty.page.getByRole('region',{name:'Work areas',exact:true});
      await emptyStart.getByText(/No work areas are available to your role/).waitFor();
      check('Empty access shows no unauthorized links at '+width, await emptyStart.getByRole('button').count()===0 && await emptyStart.getByRole('region',{name:'Payments',exact:true}).count()===0);
      await empty.context.close();
    }
    if (process.env.CATALOGUE_FOCUSED === '1') {
      console.log(`Catalogue evidence: ${evidence.length} checks passed, ${failures.length} failed.`);
      if(failures.length)process.exitCode=1;
      return;
    }

    // Journey 1 — Home is the operational start, connected tools stay operational.
    {
      const { context, page, pageErrors } = await openWorkspace(browser);
      await page.goto(`${origin}/workspace`, { waitUntil: 'networkidle' });
      await page.getByText('BUSINESS OVERVIEW').first().waitFor({ timeout: 20_000 });
      check('Home is the operational start', pathOf(page) === '/workspace', `url ${pathOf(page)}`);
      check('Home shows the operational overview', await page.getByText('Your business today').first().isVisible());
      check('Sidebar exposes Home and Settings', (await page.locator('.side-nav button').allInnerTexts()).join('|').includes('Home') && (await page.locator('.side-nav button').allInnerTexts()).join('|').includes('Settings'));

      await page.getByRole('button', { name: /Connected tools/ }).first().click();
      await page.getByRole('button', { name: 'Connect a tool' }).click();
      await page.waitForURL('**/workspace/connections', { timeout: 20_000 });
      await page.getByRole('heading', { name: 'Connect your tools', exact: true }).first().waitFor({ timeout: 20_000 });
      check('Connected tools from Home opens the operational route', pathOf(page) === '/workspace/connections', `url ${page.url()}`);
      check('Connected tools is not framed as organisation settings', !(await page.getByText('ORGANISATION SETTINGS').isVisible().catch(() => false)));
      check('Connected tools does not offer a Settings return control', (await page.getByRole('button', { name: 'All settings' }).count()) === 0);
      check('Settings is not marked active on the operational connected tools screen', (await page.locator('.side-nav button.active').count()) === 0);
      await page.screenshot({ path: `${OUT_DIR}/journey-1-connected-tools.png`, fullPage: true });

      await page.getByRole('button', { name: 'Go back' }).click();
      await page.waitForURL('**/workspace', { timeout: 20_000 });
      check('Header back control returns to Home without a loop', pathOf(page) === '/workspace', `url ${pathOf(page)}`);
      check('Home journey produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await context.close();
    }

    // Dedicated Ellie, retired generic create routes, and settings separation.
    {
      const { context, page, pageErrors } = await openWorkspace(browser);
      const workRequests = [];
      page.on('request', request => { if (new URL(request.url()).pathname === '/api/operations/work') workRequests.push(request.method()); });
      for (const legacy of ['/workspace/new','/workspace/inbox']) {
        await page.goto(origin+legacy, { waitUntil: 'domcontentloaded' });
        await page.waitForURL('**/workspace', { timeout: 20_000 });
        await page.getByText('BUSINESS OVERVIEW').first().waitFor();
        check(legacy+' redirects to Home without a generic create form',
          (await page.getByText(/Record work|Record an issue|Create work item|Record an operational situation/i).count())===0);
      }
      check('Home does not render a chat composer', (await page.getByRole('textbox',{name:'Message Ellie'}).count())===0);
      check('Home does not load the generic Work queue',workRequests.length===0,workRequests.join(', '));
      await page.locator('.side-nav').getByRole('button',{name:'Ellie',exact:true}).click();
      await page.waitForURL('**/workspace/ellie', { timeout: 20_000 });
      await page.getByRole('heading',{name:'Ellie',exact:true}).waitFor({timeout:20_000});
      await page.getByRole('textbox',{name:'Message Ellie'}).waitFor({timeout:20_000});
      check('Ellie is a standalone navigation destination',await page.getByRole('heading',{name:'Ellie',exact:true}).isVisible());
      check('Ellie conversation preserves chat and has no Work or governance panel',
        await page.getByRole('textbox',{name:'Message Ellie'}).isVisible() &&
        (await page.getByText(/INDEPENDENT ROUTINE WORK|OPEN SITUATIONS|Record work|Create situation/i).count())===0 &&
        (await page.locator('.ellie-output-voice').count())===0);
      await page.getByRole('link',{name:'Ellie settings'}).click();
      await page.waitForURL('**/workspace/settings/ellie', { timeout: 20_000 });
      await page.getByRole('heading',{name:/Conversation voice/i}).first().waitFor();
      check('Voice preferences live in Ellie Settings, with no composer', (await page.getByRole('textbox',{name:'Message Ellie'}).count())===0);
      check('Dedicated Ellie journey produced no page errors',pageErrors.length===0,pageErrors.join(' | '));
      await context.close();
    }

    // Operator and technician use the same Home, but never receive the same queue.
    {
      const alert={id:'00000000-0000-4000-8000-000000000072',title:'Inverter output needs review',status:'OPEN',severity:'HIGH',owner_id:null,updated_at:'2026-12-08T18:01:00Z',created_at:'2026-12-08T18:00:00Z'};
      const manager=await openWorkspace(browser,{monitoringAlert:alert,enabledCapabilities:['MONITORING']});
      await manager.page.goto(origin+'/workspace',{waitUntil:'networkidle'});
      const routeQueue=manager.page.getByRole('region',{name:'Alerts that need an owner'});
      await routeQueue.getByText(alert.title).waitFor({timeout:20_000});
      await routeQueue.getByRole('link',{name:/Inverter output needs review/}).click();
      await manager.page.getByRole('button',{name:'Assign alert',exact:true}).waitFor({timeout:20_000});
      await manager.page.getByRole('button',{name:'Assign alert',exact:true}).click();
      await manager.page.getByLabel('Alert owner').selectOption('tech-1');
      await manager.page.getByRole('button',{name:'Save alert owner'}).click();
      await manager.page.getByText('Alert owner updated.').waitFor({timeout:20_000});
      check('Manager routes a native alert with one owner choice and no chat',manager.state.monitoringAlert.owner_id==='tech-1' && (await manager.page.getByRole('textbox',{name:'Message Ellie'}).count())===0);
      await manager.page.goto(origin+'/workspace',{waitUntil:'networkidle'});
      check('An assigned alert leaves the manager routing queue',(await manager.page.getByText(alert.title).count())===0);
      await manager.context.close();
      const tech=await openWorkspace(browser,{monitoringAlert:{...alert,owner_id:'tech-1'},monitoringActor:'tech-1',enabledCapabilities:['MONITORING'],permissions:permissions.filter(p=>p!=='work.assign'&&p!=='organization.manage')});
      await tech.page.goto(origin+'/workspace',{waitUntil:'networkidle'});
      await tech.page.getByRole('region',{name:'Alerts assigned to you'}).getByText(alert.title).waitFor({timeout:20_000});
      check('Technician sees the assigned native alert but no routing queue',(await tech.page.getByRole('region',{name:'Alerts that need an owner'}).count())===0);
      await tech.context.close();
    }

    // Journey 2 — genuine administration stays inside Settings and browser history works.
    {
      const { context, page, pageErrors } = await openWorkspace(browser);
      await page.goto(`${origin}/workspace`, { waitUntil: 'networkidle' });
      await page.getByText('BUSINESS OVERVIEW').first().waitFor({ timeout: 20_000 });
      await page.getByRole('button', { name: 'Settings' }).click();
      await page.waitForURL('**/workspace/settings', { timeout: 20_000 });
      check('Settings opens the administration environment', pathOf(page) === '/workspace/settings', `url ${pathOf(page)}`);
      await page.getByRole('button', { name: 'People, teams & roles' }).first().waitFor({ timeout: 20_000 });
      check('Settings keeps its own navigation', await page.getByRole('button', { name: 'People, teams & roles' }).first().isVisible());
      await page.getByRole('button', { name: 'People, teams & roles' }).click();
      await page.waitForURL('**/workspace/settings/people', { timeout: 20_000 });
      check('Administration section stays under Settings', pathOf(page) === '/workspace/settings/people', `url ${pathOf(page)}`);
      check('Settings sections keep their in-environment return control', await page.getByRole('button', { name: 'All settings' }).isVisible());
      await page.screenshot({ path: `${OUT_DIR}/journey-2-settings-people.png`, fullPage: true });
      await page.getByRole('button', { name: 'Go back' }).click();
      await page.waitForURL('**/workspace/settings', { timeout: 20_000 });
      check('Header back control returns within Settings', pathOf(page) === '/workspace/settings', `url ${pathOf(page)}`);
      await page.getByRole('button', { name: 'Go back' }).click();
      await page.waitForURL('**/workspace', { timeout: 20_000 });
      check('Browser history returns to Home', pathOf(page) === '/workspace', `url ${pathOf(page)}`);
      check('Settings journey produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await context.close();
    }

    // Journey 3 — a work area that is not set up opens the work area and returns there after saving.
    {
      const { context, page, state, pageErrors } = await openWorkspace(browser);
      await page.goto(`${origin}/workspace`, { waitUntil: 'networkidle' });
      await page.getByText('BUSINESS OVERVIEW').first().waitFor({ timeout: 20_000 });
      await page.getByRole('button', { name: /Payment follow-ups/ }).first().click();
      await page.waitForURL('**/workspace/capabilities/COLLECTIONS', { timeout: 20_000 });
      check('A work area that is not set up opens the work area, not Settings', pathOf(page) === '/workspace/capabilities/COLLECTIONS', `url ${pathOf(page)}`);
      await page.locator('.native-capability').first().waitFor({ timeout: 20_000 });
      check('The work area explains that it is not set up', await page.getByText('This work area is switched off for').first().isVisible());
      const setupLink = page.getByRole('link', { name: 'Business operations' }).first();
      check('The work area offers context-aware setup', await setupLink.isVisible());
      const setupHref = await setupLink.getAttribute('href');
      check('Setup carries the origin task', Boolean(setupHref && setupHref.includes('returnTo=%2Fworkspace%2Fcapabilities%2FCOLLECTIONS')), setupHref || 'no href');
      await setupLink.click();
      await page.waitForURL('**/workspace/settings/capabilities?returnTo=*', { timeout: 20_000 });
      check('Configuration opens inside Settings', pathOf(page) === '/workspace/settings/capabilities', `url ${pathOf(page)}`);
      await page.getByText('You opened this from a task in your workspace.').first().waitFor({ timeout: 20_000 });
      check('Configuration states that saving returns to the task', await page.getByText('You opened this from a task in your workspace.').first().isVisible());
      await page.getByRole('button', { name: /^Payment follow-ups/ }).first().click();
      await page.screenshot({ path: `${OUT_DIR}/journey-3-business-operations.png`, fullPage: true });
      await page.getByRole('button', { name: /^Save$/ }).click();
      await page.waitForURL('**/workspace/capabilities/COLLECTIONS', { timeout: 20_000 });
      check('Saving returns to the operational task', pathOf(page) === '/workspace/capabilities/COLLECTIONS', `url ${pathOf(page)}`);
      check('The work area is now set up', state.enabledCapabilities.has('COLLECTIONS'));
      check('The work area no longer asks for setup', (await page.getByText('This work area is switched off for').count()) === 0);
      check('Work area journey produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await context.close();
    }

    // Journey 3b — a crafted return path cannot escape the workspace or re-enter Settings.
    {
      const { context, page, pageErrors } = await openWorkspace(browser);
      for (const unsafe of ['/workspace/../admin', '/workspace/%2e%2e/%2e%2e/admin', '/workspace/settings/people', '/workspace/foo/settings']) {
        await page.goto(`${origin}/workspace/settings/capabilities?returnTo=${encodeURIComponent(unsafe)}`, { waitUntil: 'networkidle' });
        await page.getByRole('button', { name: /^Save$/ }).waitFor({ timeout: 20_000 });
        check('An unsafe return path is ignored before saving: ' + unsafe, pathOf(page) === '/workspace/settings/capabilities', `url ${page.url()}`);
        check('An unsafe return path does not claim it will return to a task: ' + unsafe, (await page.getByText('You opened this from a task in your workspace.').count()) === 0);
        await page.getByRole('button', { name: /^Save$/ }).click();
        await page.waitForTimeout(1500);
        check('Saving with an unsafe return path stays in configuration: ' + unsafe, pathOf(page) === '/workspace/settings/capabilities', `url ${page.url()}`);
      }
      check('Unsafe return path journeys produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await context.close();
    }

    // Journey 3c — operational and administrative Connected tools share one canonical permission gate.
    {
      const memberPermissions = permissions.filter(item => item !== 'organization.manage' && item !== 'organization.members.manage');
      const denial = 'You don’t have access to manage tools. Ask your workspace administrator.';
      const { context, page, pageErrors } = await openWorkspace(browser, { canManage: false, permissions: memberPermissions });
      await page.goto(`${origin}/workspace/connections`, { waitUntil: 'networkidle' });
      await page.getByText(denial).first().waitFor({ timeout: 20_000 });
      check('A member without organisation management sees the permission notice on operational connected tools', await page.getByText(denial).first().isVisible());
      check('A member without organisation management gets no connection controls there', (await page.getByRole('button', { name: /Connect a tool|Add connection|Connect Google/ }).count()) === 0);
      await page.goto(`${origin}/workspace/settings/connections`, { waitUntil: 'networkidle' });
      await page.getByText(denial).first().waitFor({ timeout: 20_000 });
      check('The same member sees the same permission notice inside Settings', await page.getByText(denial).first().isVisible());
      check('Member journey produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await context.close();
    }

    // Journey 3d — configuration opened from a specific operational record returns to that record.
    {
      const { context, page, state, pageErrors } = await openWorkspace(browser, { contract: contractRecord });
      const recordPath = '/workspace/capabilities/CONTRACT_MANAGEMENT?recordId=contract-42&actionId=action-7';
      await page.goto(`${origin}${recordPath}`, { waitUntil: 'domcontentloaded' });
      await page.getByText('This work area is switched off for').first().waitFor({ timeout: 20_000 });
      const setupLink = page.getByRole('link', { name: 'Business operations' }).first();
      const setupHref = await setupLink.getAttribute('href');
      check('Setup carries the originating record path and its query', Boolean(setupHref && setupHref.includes('returnTo=' + encodeURIComponent(recordPath))), setupHref || 'no href');
      await setupLink.click();
      await page.waitForURL('**/workspace/settings/capabilities?returnTo=*', { timeout: 20_000 });
      await page.getByText('You opened this from a task in your workspace.').first().waitFor({ timeout: 20_000 });
      // Enable Contract management through the real configuration interaction.
      const contractToggle = page.getByRole('button', { name: /^Contracts/ }).first();
      await contractToggle.click();
      check('Contract management is selected in configuration', (await contractToggle.getAttribute('aria-pressed')) === 'true');
      await page.getByRole('button', { name: /^Save$/ }).click();
      await page.waitForURL(url => url.pathname + url.search === recordPath, { timeout: 20_000 });
      check('Saving returns to the same operational record, query included', new URL(page.url()).pathname + new URL(page.url()).search === recordPath, `url ${page.url()}`);
      check('Contract management is enabled by the configuration interaction', state.enabledCapabilities.has('CONTRACT_MANAGEMENT'));
      await page.getByText(contractRecord.title).first().waitFor({ timeout: 20_000 });
      check('The originating contract is on screen after returning', await page.getByText(contractRecord.title).first().isVisible());
      await page.getByText(contractRecord.obligations[0].title).first().waitFor({ timeout: 20_000 });
      check('The originating contract action is on screen after returning', await page.getByText(contractRecord.obligations[0].title).first().isVisible());
      check('The record view is focused on the opened action', (await page.getByRole('button', { name: 'View all contract actions' }).count()) === 1);
      check('Record round-trip produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await page.screenshot({ path: `${OUT_DIR}/journey-3d-record-return.png`, fullPage: true });
      await context.close();
    }

    // Journey 4 — initial organisation setup finishes on Home.
    {
      const { context, page, pageErrors } = await openWorkspace(browser, { organizations: [] });
      await page.goto(`${origin}/workspace`, { waitUntil: 'networkidle' });
      await page.getByText('Set up your company.').waitFor({ timeout: 20_000 });
      check('A new organisation starts in setup', pathOf(page) === '/workspace', `url ${pathOf(page)}`);
      await page.getByLabel('Business name').fill('Acme Energy');
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await page.waitForURL('**/workspace', { timeout: 20_000 });
      await page.getByText('BUSINESS OVERVIEW').first().waitFor({ timeout: 20_000 });
      check('Setup completion lands on Home', pathOf(page) === '/workspace' && await page.getByText('Your business today').first().isVisible(), `url ${pathOf(page)}`);
      check('Setup journey produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await context.close();
    }

    // Journey 5 — direct links at every width, proving the intended screen is actually on show.
    const viewports = [
      { name: 'phone', width: 375, height: 812 },
      { name: 'tablet', width: 820, height: 1180 },
      { name: 'desktop', width: 1440, height: 1000 },
    ];
    const screens = [
      {
        route: '/workspace', name: 'Home overview', url: '/workspace',
        marker: page => page.getByText('Your business today').first(),
        // The overview advertises unfinished work with an em dash until the requests settle.
        busy: page => page.evaluate(() => {
          const values = [...document.querySelectorAll('.home-stat-card strong')].map(element => (element.textContent || '').trim());
          return values.length > 0 && values.includes('—');
        }),
        ready: page => page.waitForFunction(() => {
          const values = [...document.querySelectorAll('.home-stat-card strong')].map(element => (element.textContent || '').trim());
          return values.length > 0 && !values.includes('—')
            && document.querySelectorAll('.home-loader').length === 0
            && !/Loading work…|Checking work…/.test(document.body.innerText);
        }, null, { timeout: 20_000 }),
      },
      {
        route: '/workspace/connections', name: 'Connected apps', url: '/workspace/connections',
        marker: page => page.getByRole('heading', { name: 'Connect your tools' }).first(),
        // The heading renders before connections and the catalogue finish loading.
        busy: page => page.locator('.connections-center[aria-busy="true"]').count().then(count => count > 0),
        ready: page => page.waitForFunction(() => {
          const root = document.querySelector('.connections-center');
          return !!root && root.getAttribute('aria-busy') === 'false';
        }, null, { timeout: 20_000 }),
      },
      {
        route: '/workspace/ellie', name: 'Ellie conversation', url: '/workspace/ellie',
        marker: page => page.getByRole('textbox',{name:'Message Ellie'}),
      },
      {
        route: '/workspace/settings', name: 'Settings', url: '/workspace/settings',
        marker: page => page.getByText('ORGANISATION SETTINGS').first(),
        ready: page => page.waitForFunction(() =>
          document.querySelectorAll('.home-loader').length === 0
          && !/Opening…|Loading capability permissions/.test(document.body.innerText),
        null, { timeout: 20_000 }),
      },
      {
        route: '/workspace/capabilities/COLLECTIONS', name: 'Collections work area', url: '/workspace/capabilities/COLLECTIONS',
        marker: page => page.getByRole('heading', { name: 'Collections', exact: true }).first(),
        ready: page => page.locator('.native-capability').first().waitFor({ timeout: 20_000 }),
      },
    ];
    for (const viewport of viewports) {
      for (const spec of screens) {
        const { context, page, pageErrors } = await openWorkspace(browser, { viewport });
        await page.goto(`${origin}${spec.route}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await waitForScreen(page, spec);
        const state = await inspectScreen(page, spec);
        check(`${viewport.name} ${spec.name} lands on ${spec.url}`, state.urlOk, describeScreen(state));
        check(`${viewport.name} ${spec.name} shows its own content`, state.markerVisible, describeScreen(state));
        check(`${viewport.name} ${spec.name} finished loading`, !state.loading, describeScreen(state));
        check(`${viewport.name} ${spec.name} is not an authentication or error screen`, !state.authScreen && !state.errorScreen, describeScreen(state));
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        const overflow = Math.max(0, metrics.scrollWidth - metrics.clientWidth);
        check(`${viewport.name} ${spec.name} renders without horizontal overflow`, overflow <= 1, `overflow ${overflow}px`);
        check(`${viewport.name} ${spec.name} renders without page errors`, pageErrors.length === 0, pageErrors.join(' | '));
        await page.screenshot({ path: `${OUT_DIR}/${viewport.name}${spec.route.replace(/[^a-z0-9]+/gi, '_')}.png`, fullPage: true });
        await context.close();
      }
    }

    // Journey 5c — deliberately delayed fixtures prove the readiness wait is real: an early
    // inspection must reject the screen, and the readiness condition must wait for the response.
    {
      const delay = 1_500;
      const started = Date.now();
      const { context, page, pageErrors } = await openWorkspace(browser, { delays: { '/workspace/capabilities': delay } });
      await page.goto(`${origin}/workspace`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await screens[0].marker(page).waitFor({ timeout: 20_000 });
      const early = await inspectScreen(page, screens[0]);
      check('Home is rejected while business capabilities are still loading', early.loading === true && early.ok === false, describeScreen(early));
      await waitForScreen(page, screens[0]);
      const waited = Date.now() - started;
      const settled = await inspectScreen(page, screens[0]);
      check('Home readiness waits for the delayed capability response', waited >= delay - 100 && settled.ok === true, `${waited}ms · ${describeScreen(settled)}`);
      check('Delayed Home fixture produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await context.close();
    }
    {
      const delay = 1_200;
      const started = Date.now();
      const { context, page, pageErrors } = await openWorkspace(browser, { delays: { '/integrations/connections': delay } });
      await page.goto(`${origin}/workspace/connections`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await screens[1].marker(page).waitFor({ timeout: 20_000 });
      const early = await inspectScreen(page, screens[1]);
      check('Connected apps is rejected while connections are still loading', early.loading === true && early.ok === false, describeScreen(early));
      await waitForScreen(page, screens[1]);
      const waited = Date.now() - started;
      const settled = await inspectScreen(page, screens[1]);
      check('Connected apps readiness waits for the delayed connections response', waited >= delay - 100 && settled.ok === true, `${waited}ms · ${describeScreen(settled)}`);
      check('Delayed Connected apps fixture produced no page errors', pageErrors.length === 0, pageErrors.join(' | '));
      await context.close();
    }

    // Journey 5b — negative controls: the same screen check must reject a wrong destination,
    // a sign-in screen and an unloaded screen, so a green sweep cannot be vacuous.
    {
      const { context, page } = await openWorkspace(browser);
      await page.goto(`${origin}/workspace/settings`, { waitUntil: 'networkidle' });
      await page.getByText('ORGANISATION SETTINGS').first().waitFor({ timeout: 20_000 }).catch(() => {});
      const wrongDestination = await inspectScreen(page, screens[0]);
      check('Screen check rejects a wrong destination', wrongDestination.ok === false && wrongDestination.urlOk === false && wrongDestination.markerVisible === false, describeScreen(wrongDestination));

      // A fresh context without the seeded session, so /signin renders instead of redirecting to Home.
      const anonymous = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      const anonymousPage = await anonymous.newPage();
      await anonymousPage.goto(`${origin}/signin`, { waitUntil: 'domcontentloaded' });
      await anonymousPage.getByText('SECURE WORKSPACE ACCESS').first().waitFor({ timeout: 20_000 }).catch(() => {});
      const authScreen = await inspectScreen(anonymousPage, screens[1]);
      check('Screen check rejects a sign-in screen', authScreen.ok === false && authScreen.authScreen === true, describeScreen(authScreen));
      await anonymous.close();

      const unloaded = await page.evaluate(() => {
        const marker = document.createElement('div');
        marker.className = 'home-loader';
        marker.setAttribute('data-negative-control', 'true');
        document.body.appendChild(marker);
        return document.querySelectorAll('.home-loader').length;
      });
      const unloadedState = await inspectScreen(page, screens[1]);
      check('Screen check detects an unfinished loading state', unloaded > 0 && unloadedState.loading === true && unloadedState.ok === false, describeScreen(unloadedState));

      await page.goto(`${origin}/workspace/connections`, { waitUntil: 'domcontentloaded' });
      await waitForScreen(page, screens[1]);
      const correctScreen = await inspectScreen(page, screens[1]);
      check('The same screen check passes on the correct screen', correctScreen.ok === true, describeScreen(correctScreen));
      await context.close();
    }

  } finally {
    await browser.close();
  }

  console.log('');
  console.log(`Evidence: ${evidence.length} checks passed, ${failures.length} failed. Screenshots in ${OUT_DIR}`);
  if (failures.length) {
    console.log('Failures:');
    failures.forEach(item => console.log(' - ' + item));
    process.exit(1);
  }
}

await run();
