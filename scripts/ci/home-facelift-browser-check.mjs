#!/usr/bin/env node
// Runs the deployed-shaped React router and screens against isolated, synthetic API fixtures.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4186';
const screenshotDir = process.env.OUT_DIR || '/tmp/home-facelift-browser';
const supabase = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(supabase).hostname.split('.')[0] + '-auth-token';
const organizationId = 'f659a22b-08c1-4ab5-927a-4ac56568786a';
const connectionId = '973869ad-46e5-41f7-b14e-550f18008b50';
const supportHref = '/workspace/capabilities/CUSTOMER_SUPPORT?recordId=7a44cf17-9b42-4369-9b29-554e984d49c7';
const monitorHref = '/workspace/capabilities/MONITORING?recordId=a3799ff0-49ee-4d0c-884f-0877a4d2bbc5';
const monitoringAlertId = new URL(monitorHref, 'https://fixture.invalid').searchParams.get('recordId');
const monitoringNextStep = 'Assign this alert to someone who can investigate it.';
const user = { id: '79386309-8b53-4718-a16d-56159c57d568', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.com', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
const session = { access_token: 'qa-fixture-token', token_type: 'bearer', expires_at: Math.floor(Date.now()/1000)+3600, refresh_token: 'qa-fixture-refresh', user };
const base = ['organization.read','site.read','customer.read','situation.read','work.read','recommendation.read'];
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
const known = [
  ['CUSTOMER_SUPPORT','Customer support','customer.read'],
  ['FIELD_SERVICE','Field service','site.read'],
  ['SITE_MANAGEMENT','Sites & assets','site.read'],
  ['WARRANTY','Warranty','customer.read'],
  ['MONITORING','Monitoring','situation.read'],
  ['CONTRACT_MANAGEMENT','Contracts','organization.manage','payments.manage'],
  ['COLLECTIONS','Collections','organization.manage','payments.manage'],
  ['WAREHOUSE','Warehouse','organization.read'],
];

await mkdir(screenshotDir,{recursive:true});

async function testHome({ role, width, mode, warehouse = false, touch = width < 500 }) {
  const org = { id: organizationId, name: 'Riverbend Solar', roles: [role] };
  const operator = role === 'OPERATOR';
  const technician = role === 'TECHNICIAN';
  const viewer = role === 'VIEWER';
  const fixturePermissions = [...base, ...(viewer?[]:['work.execute']), ...(operator?['communication.read','work.assign','action.authorize','organization.manage','payments.manage']:[])];
  const used = mode==='emptyAccess' ? [] : ['CUSTOMER_SUPPORT','FIELD_SERVICE','SITE_MANAGEMENT','WARRANTY','MONITORING','CONTRACT_MANAGEMENT','COLLECTIONS', ...(warehouse?['WAREHOUSE']:[])];
  const native = known.map(([key,label,requiredPermission])=>({key,label,requiredPermission,kind:'NATIVE',enabled:used.includes(key),authorized:fixturePermissions.includes(requiredPermission),readiness:'AVAILABLE'}));
  const message = { key:'whatsapp.inbox', label:'WhatsApp inbox',providerKey:'WHATSAPP_BUSINESS',connectionId,connectionName:'Service line',rendererKey:'connected-records',resourceKeys:['whatsapp_messages'],access:'READ',canReply:false,requiredPermission:'communication.read',lastSyncAt:new Date().toISOString() };
  const sources = operator ? [message] : [];
  const failedMode = mode === 'fail';
  let fail = failedMode;
  let blockPermission = mode==='slow';
  const calls = [];
  const height = width === 390 ? 844 : width === 834 ? 1194 : width === 1440 ? 1024 : 900;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
  await context.addInitScript(({key,value,orgId,controlVisibility}) => {
    // Headless Chromium can emit extra visibility events when focus moves between pages.
    // In this scenario, drive the background refresh separately from the manual retry.
    if (controlVisibility) {
      let state = 'hidden';
      Object.defineProperty(document, 'visibilityState', { get: () => state });
      Object.defineProperty(window, 'testAttentionVisibility', { value: next => {
        state = next;
        document.dispatchEvent(new Event('visibilitychange'));
      }});
    }
    localStorage.setItem(key,JSON.stringify(value)); sessionStorage.setItem('enerlectra.activeOrganizationId',orgId);
  }, {key:storageKey,value:session,orgId:organizationId,controlVisibility:failedMode});
  await context.route('**/*',async route => {
    const r=route.request(), url=new URL(r.url());
    if(url.pathname.startsWith('/auth/v1/'))return route.fulfill({json:user});
    if(url.origin!==origin)return route.abort();
    if(!url.pathname.startsWith('/api/'))return route.continue();
    calls.push(url.pathname);
    const path=url.pathname.slice(4);
    if(path==='/onboarding/organizations')return route.fulfill({json:{organizations:[org]}});
    assert.equal(r.headers()['x-organization-id'],organizationId);
    assert.equal(r.method(),'GET','Home navigation must not write');
    if(path==='/organization/context'){
      if(blockPermission)await new Promise(resolve=>setTimeout(resolve,1200));
      return route.fulfill({json:{organizationId,permissions:fixturePermissions,canManage:false,capabilityActivation:native.map(item=>({key:item.key,state:item.enabled?'AVAILABLE':'NOT_AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Fixture'})),operatingContext:{profileName:'Operations',capabilities:used,capabilityConfiguration:{},capabilityStatuses:Object.fromEntries(used.map(key=>[key,'ENABLED'])),policies:{}}}});
    }
    if(path==='/workspace/capabilities')return route.fulfill({json:{organizationId,capabilities:sources,registry:{entries:[...native,...sources.map(item=>({...item,kind:'CONNECTED',enabled:true,authorized:true,readiness:'AVAILABLE'}))],connectionsVisible:true,connections:[{providerKey:'WHATSAPP_BUSINESS',connectionId,readiness:'PARTIAL'}]}}});
    if(path==='/capability-operations/native-responsibilities'){
      const items = mode==='populated' || mode==='fail' ? [
        {id:'case',capability:'CUSTOMER_SUPPORT',capabilityLabel:'Customer Support',title:'Inverter restart at North Clinic',nextStep:'Review the case.',href:supportHref},
        {id:'visit',capability:'FIELD_SERVICE',capabilityLabel:'Field Service',title:'Survey the clinic roof',nextStep:'Review the visit.',href:'/workspace/capabilities/FIELD_SERVICE?recordId=7a44cf17-9b42-4369-9b29-554e984d49c7'},
        {id:'warranty',capability:'WARRANTY',capabilityLabel:'Warranty',title:'Inspect a returned inverter',nextStep:'Review the claim.',href:'/workspace/capabilities/WARRANTY?recordId=7a44cf17-9b42-4369-9b29-554e984d49c7'},
      ] : [];
      return route.fulfill({json:{organizationId,items,more:[]}});
    }
    if(path==='/capability-operations/monitoring/attention'){
      if(fail)return route.fulfill({status:503,json:{error:'Fixture monitoring unavailable'}});
      const items = mode==='populated' ? [{id:'severity1',severity:'HIGH',title:'High inverter temperature at East Clinic',nextStep:monitoringNextStep,href:monitorHref}] : [];
      return route.fulfill({json:{organizationId,items:operator?[]:items,more:false,...(operator?{routing:{items,more:false}}:{})}});
    }
    if(path==='/capability-operations/MONITORING/records'&&url.searchParams.get('recordId')===monitoringAlertId)
      return route.fulfill({json:{organizationId,actorId:user.id,page:1,pageSize:50,total:1,records:[
        {id:monitoringAlertId,title:'High inverter temperature at East Clinic',status:'OPEN',
         created_at:'2026-12-10T09:00:00.000Z',owner_id:null,next_step:monitoringNextStep},
      ]}});
    // Mirror the live /ellie/brief response: summary is an object, not a headline.
    if(path==='/intelligence/ellie/brief')return route.fulfill({json:{
      organizationId,
      summary:{openSituations:9,highSeverity:3,overdueWork:2,unassignedWork:4,activeActions:5,activeWork:7,routineWorkInMotion:4,unassignedRoutineWork:1,overdueRoutineWork:2},
      attentionItems:[],routineWork:[],generatedAt:new Date().toISOString(),
    }});
    if(path==='/agent-approvals')return route.fulfill({json:{organizationId,approvals:mode==='populated'&&url.searchParams.get('view')==='signal'?[{status:'PENDING',canApprove:true,expiresAt:null},{status:'PENDING',canApprove:false,expiresAt:null}]:[]}});
    return route.fulfill({json:{organizationId,items:[],records:[],customers:[]}});
  });

  const page = await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  try {
    await page.goto(origin+'/workspace');
    const home=page.locator('.home-facelift');
    const needs=home.getByRole('region',{name:technician?'Assigned visits & alerts':viewer?'Open alerts':'Needs dispatch or review'});
    const start=home.getByRole('region',{name:technician?'Field tools & records':viewer?'View-only work areas':'Active work areas'});
    await home.getByRole('heading',{name:technician?'Today’s field work':viewer?'Business overview':'Daily operations',exact:true}).waitFor();
    const switcher=page.getByRole('button',{name:'Switch organisation'});
    await switcher.waitFor();
    assert.equal(await home.getByRole('heading',{name:org.name,exact:true}).count(),0,'The shell names the workspace; Home names the page.');
    if(mode==='slow') {
      await needs.getByText('Checking what needs your attention…').waitFor();
      assert.equal(await home.getByText('Nothing is waiting on you right now.').count(),0);
      blockPermission=false;
    }
    // A real-shaped brief must render without crashing or substituting unassigned
    // organization totals for a technician's own work queue.
    await home.getByRole('heading',{
      name: technician ? 'Your assigned visits and alerts are below.' : viewer ? 'Review the work that needs your attention below.' : '9 open issues and 7 active tasks.',
      exact:true,
    }).waitFor();
    if(mode==='fail') {
      await needs.getByRole('alert').filter({hasText:'monitoring alerts'}).waitFor();
      assert.equal(await needs.getByText('Nothing is waiting on you right now.').count(),0);
      const caseLink = needs.getByRole('link',{name:/Inverter restart/});
      await caseLink.waitFor();
      const count = suffix => calls.filter(path => path.endsWith(suffix)).length;
      const nativeChecks = count('/native-responsibilities');
      const monitoringChecks = count('/monitoring/attention');
      fail=false;
      await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/monitoring/attention') && response.ok()),
        needs.getByRole('button',{name:'Try again'}).click(),
      ]);
      await needs.getByRole('alert').waitFor({ state:'hidden' });
      assert.equal(await caseLink.getAttribute('href'),supportHref);
      assert.equal(count('/native-responsibilities'),nativeChecks,'Retry must keep successful feeds rather than re-fetch them');
      assert.equal(count('/monitoring/attention'),monitoringChecks+1,'Manual retry refreshes Monitoring once');
      await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/monitoring/attention') && response.ok()),
        page.evaluate(() => window.testAttentionVisibility('visible')),
      ]);
      assert.equal(count('/monitoring/attention'),monitoringChecks+2,'Returning to a visible tab refreshes Monitoring');
    }
    if(mode==='populated') {
      const row=needs.getByRole('link',{name:/High inverter temperature/});
      await row.waitFor();
      assert.equal(await row.getAttribute('href'),monitorHref);
      const navigation = page.getByRole('navigation',{name:'Main navigation'});
      const homeIcon = navigation.getByRole('button',{name:'Home',exact:true}).locator('svg');
      const moreIcon = navigation.getByRole('button',{name:'More',exact:true}).locator('svg');
      assert.equal(await homeIcon.evaluate(icon=>getComputedStyle(icon).color),'rgb(208, 240, 120)');
      assert.notEqual(await moreIcon.evaluate(icon=>getComputedStyle(icon).color),'rgb(208, 240, 120)');

      if(operator){
        const approval=needs.getByRole('link',{name:/Approval required/});
        await approval.waitFor();
        assert.equal(await approval.count(),1);
        assert.equal(await approval.getAttribute('href'),'/workspace/settings/approvals');
      }
      assert.equal(await needs.getByRole('link',{name:/Inverter restart/}).getAttribute('href'),supportHref);
      assert.equal(await needs.locator('ul.home-facelift-list').count(),1);
      assert.equal(await needs.getByRole('link',{name:/Inspect a returned inverter/}).count(),0);
      await needs.getByRole('button',{name:'Show more'}).click();
      await needs.getByRole('link',{name:/Inspect a returned inverter/}).waitFor();
      await needs.getByRole('button',{name:'Show fewer'}).click();
    } else if(mode==='emptyAccess') {
      await needs.getByText('Nothing assigned to your role here.').waitFor();
      assert.equal(await needs.locator('.cp-clear-mark').evaluate(el=>getComputedStyle(el).backgroundColor),
        'rgb(244, 246, 241)', 'Unchecked areas must not look like a confirmed success');
    }
    else if(mode!=='fail') await needs.getByText('Nothing is waiting on you right now.').waitFor();
    if(operator) await needs.getByText(/More deadlines live inside Work areas below./).waitFor();
    else assert.equal(await needs.getByText(/More deadlines live inside Work areas below./).count(),0,'Do not name inaccessible work areas');

    const connectedTools = home.getByRole('region', { name: 'Tools', exact:true });
    const messages = connectedTools.getByRole('button', { name: 'Messages', exact: true });
    if (operator) {
      await messages.waitFor();
      assert.equal(await messages.count(), 1, 'One Messages entry belongs in Connected tools');
    } else {
      assert.equal(await connectedTools.count(), 0, 'Do not show Connected tools without permitted connections');
      assert.equal(await home.getByRole('button', { name: 'Messages', exact: true }).count(), 0);
    }
    assert.equal(await start.getByRole('button', { name: 'Messages', exact: true }).count(), 0, 'Do not duplicate Messages in Work areas');

    if(mode==='emptyAccess') {
      await start.getByText('No work areas are available to your role.',{exact:false}).waitFor();
      assert.equal(await start.locator('.home-work-group').count(),0);
    } else {
      const firstAction=start.getByRole('button').first();
      await firstAction.waitFor();
      assert.equal((await firstAction.innerText()).trim(),technician?'Service & repair jobs':operator?'Payment follow-ups':'Customer support');
      const first=await firstAction.boundingBox();
      const quickAction=home.locator('section[aria-labelledby="home-ordinary-work"] a').first(); const quick=await quickAction.count()?await quickAction.boundingBox():null; const attentionLink=needs.getByRole('link').first();const attention=await attentionLink.count()?await attentionLink.boundingBox():null; assert.ok(first && (first.y+first.height<=height || (quick && quick.y+quick.height<=height) || (attention && attention.y+attention.height<=height)), `First useful action must be visible without scrolling (directory=${first?.y}, quick=${quick?.y})`);
      if(width<500)assert.ok(first.height>=44,'Touch target should be at least 44 CSS px');
    }
    const a=await needs.boundingBox(), b=await start.boundingBox();
    assert.ok(a&&b);
    assert.ok(viewer ? a.y>=b.y+b.height : b.y>=a.y+a.height,'Role-specific directory and attention are ordered without overlap');
    assert.equal(await home.getByText(/connections need attention|available to you\b|of \d+ enabled|Record work/i).count(),0);
    assert.equal(await home.getByRole('button',{name:'Warehouse',exact:true}).count(),Number(warehouse));
    assert.equal(calls.includes('/api/operations/work'),false);
    if(viewer){
      assert.equal(calls.includes('/api/capability-operations/native-responsibilities'),false);
      assert.equal(calls.includes('/api/agent-approvals'),false);
    }
    const metrics=await page.evaluate(()=>({ width:document.documentElement.clientWidth, scroll:document.documentElement.scrollWidth }));
    assert.ok(metrics.scroll <= metrics.width+1,JSON.stringify(metrics));
    await page.screenshot({path:screenshotDir+'/'+role+'-'+width+'-'+mode+'.png',fullPage:process.env.FULL_PAGE === '1'});
    const focusable=mode==='populated'?needs.getByRole('link').first():start.getByRole('button').first();
    if(mode!=='emptyAccess'){
      await focusable.focus();
      assert.equal(await focusable.evaluate(el=>el===document.activeElement),true);
    }
    if(operator&&width===1440&&mode==='populated'){
      await switcher.focus();
      await switcher.press('Enter');
      await switcher.press('ArrowDown');
      const current=page.getByRole('menuitem',{name:/Riverbend Solar/});
      assert.equal(await current.evaluate(el=>el===document.activeElement),true);
      await current.press('Escape');
      assert.equal(await switcher.evaluate(el=>el===document.activeElement),true);
      assert.equal(await page.getByRole('menu',{name:'Your organisations'}).count(),0);
    }
    if(operator&&mode==='populated'){
      await needs.getByRole('link',{name:/High inverter temperature/}).click();
      await page.waitForURL(url=>url.pathname+url.search===monitorHref);
      await page.getByRole('heading',{name:'Equipment alerts',level:1}).waitFor();
      const alert=page.getByRole('article',{name:'High inverter temperature at East Clinic'});
      await alert.getByRole('heading',{name:'High inverter temperature at East Clinic',level:2}).waitFor();
      assert.equal(await alert.getByText(monitoringNextStep,{exact:true}).count(),1);
      assert.equal(await alert.getByRole('button',{name:'Assign alert'}).count(),1);
      await page.goBack();
      await needs.getByRole('link',{name:/High inverter temperature/}).waitFor();
    }
    if(operator&&mode==='populated'&&width>=1120){
      await messages.click();
      await page.waitForURL(url => url.pathname === '/workspace/messages');
      await page.goBack();
      await messages.waitFor();
      await needs.getByRole('link',{name:/Inverter restart/}).click();
      await page.waitForURL(url=>url.pathname+url.search===supportHref);
    } else if(technician) {
      await start.getByRole('button',{name:'Service & repair jobs'}).click();
      await page.waitForURL('**/workspace/capabilities/FIELD_SERVICE');
    }
    if(mode==='slow'){
      await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
      await needs.getByText('You’re offline.',{exact:false}).waitFor();
      assert.equal(await start.getByRole('button').count(),0);
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await needs.getByText('Nothing is waiting on you right now.').waitFor();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',role,width,mode);
  } finally { await context.close(); }
}

try {
  for(let row of [
    {role:'OPERATOR',width:390,mode:'populated'}, {role:'OPERATOR',width:1440,mode:'populated'},
    {role:'OPERATOR',width:834,mode:'populated',touch:true},
    {role:'TECHNICIAN',width:390,mode:'populated'}, {role:'TECHNICIAN',width:1360,mode:'populated'},
    {role:'VIEWER',width:390,mode:'empty'}, {role:'VIEWER',width:1360,mode:'empty'},
    {role:'VIEWER',width:820,mode:'slow'}, {role:'VIEWER',width:390,mode:'emptyAccess'},
    {role:'OPERATOR',width:390,mode:'fail'},
  ]) await testHome(row);
} finally { await browser.close(); }
