import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { openNativeSupportBrowser } from './helpers/native-support-browser.mjs';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';
import { assertTestDatabase } from './support/test-database.mjs';

// One tenant, one imported customer, two genuine sign-ins. No provider
// calls, field commands, physical restoration claims or approval bypasses.
test('a blank workspace imports a customer and an invited technician finishes the native alert', {
  skip: process.env.REQUIRE_LIVE_INTEGRATION !== 'true',
  timeout: 660_000,
}, async t => {
  const supabase = new URL(process.env.SUPABASE_TEST_URL);
  const app = new URL(process.env.ONBOARDING_TEST_API_URL);
  assertTestDatabase(process.env.SUPABASE_TEST_URL);
  assert.equal(app.protocol, 'http:');
  assert.equal(app.hostname, '127.0.0.1');
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(supabase.origin, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, options);
  const sessions = [], users = [];
  let organizationId;
  const run = randomUUID();
  t.after(async () => {
    const errors = [];
    for (const client of sessions) {
      const result = await client.auth.signOut({ scope: 'local' });
      if (result.error && result.error.name !== 'AuthSessionMissingError') errors.push('sign-out');
    }
    if (organizationId) {
      // Keep immutable history, but never leave a usable fixture in the test app.
      const archived = await admin.from('organizations').update({ status: 'ARCHIVED' })
        .eq('id', organizationId).eq('name', 'CI Fresh Workspace ' + run);
      if (archived.error) errors.push('archive fixture organization');
    }
    for (const id of users) {
      if ((await admin.auth.admin.deleteUser(id)).error) errors.push('remove fixture sign-in');
    }
    assert.deepEqual(errors, []);
  });
  async function identity(label) {
    const email = 'ci-workspace-' + label + '-' + run + '@example.invalid';
    const password = 'CI!Aa9-' + randomUUID();
    // Provision only verified fixture inboxes; every session below is a real
    // password sign-in. This intentionally does not test email delivery.
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    assert.ok(!created.error && created.data.user?.id, 'verified fixture account creation');
    users.push(created.data.user.id);
    return { email, password };
  }
  async function signIn(user) {
    const client = createClient(supabase.origin, process.env.SUPABASE_TEST_ANON_KEY, options);
    sessions.push(client);
    const logged = await client.auth.signInWithPassword(user);
    assert.ok(!logged.error && logged.data.session?.access_token, 'real fixture sign-in');
    return { client, token: logged.data.session.access_token };
  }
  async function call(session, path, method = 'GET', body, expected = 200) {
    const response = await fetch(new URL('/api' + path, app), {
      method, redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: 'Bearer ' + session.token,
        'Content-Type': 'application/json',
        ...(organizationId ? { 'X-Organization-ID': organizationId } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    assert.equal(response.status, expected, method + ' ' + path.split('?')[0] + ' (' + (data.code || 'no error code') + ')');
    return data;
  }
  async function count(table) {
    const result = await admin.from(table).select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
    assert.ok(!result.error, 'fixture count: ' + table);
    return result.count;
  }

  const ownerIdentity = await identity('owner');
  const technicianIdentity = await identity('technician');
  const owner = await signIn(ownerIdentity);
  assert.deepEqual((await call(owner, '/onboarding/organizations')).organizations, []);
  const fixtureBrowser = await openNativeSupportBrowser({backend:app.origin,url:supabase.origin,anon:process.env.SUPABASE_TEST_ANON_KEY});
  t.after(() => fixtureBrowser.close());
  const page = await fixtureBrowser.openWorkspace(ownerIdentity);
  await page.getByRole('heading',{name:'You and your business'}).waitFor({timeout:30_000});
  assert.equal(await page.locator('form input').count(),2);
  assert.deepEqual(await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth})),{width:390,scroll:390});
  await page.getByLabel('Your name',{exact:true}).fill('CI Owner');
  await page.getByLabel('Business name',{exact:true}).fill('CI Fresh Workspace ' + run);
  const waitForPost = path => page.waitForResponse(response => response.url().endsWith(path)&&response.request().method()==='POST',{timeout:30_000});
  const [created] = await Promise.all([waitForPost('/api/onboarding/organizations'),page.getByRole('button',{name:'Continue',exact:true}).click()]);
  assert.equal(created.status(),201);
  organizationId = (await created.json()).organization.id;
  await page.getByRole('heading',{name:'How does CI Fresh Workspace '+run+' operate?'}).waitFor();
  await page.getByRole('button',{name:'Skip',exact:true}).click();
  await page.getByRole('heading',{name:'How do you run daily work?'}).waitFor();
  const setupSave = page.waitForResponse(response => response.url().endsWith('/api/organization/context') && response.request().method()==='PUT',{timeout:30_000});
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  const setupResponse = await setupSave;
  assert.equal(setupResponse.status(),200,'team setup must be saved before advancing');
  const setupResult = await setupResponse.json();
  assert.equal(setupResult.organizationId,organizationId);
  assert.equal(setupResult.operatingContext.profileConfiguration.team_structure,'SOLO');
  await page.getByRole('heading',{name:'Bring information and tools in'}).waitFor({timeout:10_000}).catch(async error=>{
    const headings=await page.getByRole('heading').allTextContents();
    const alerts=await page.getByRole('alert').allTextContents();
    throw new Error('Saved setup did not advance: headings '+headings.join(' | ').slice(0,200)+'; alerts '+alerts.join(' | ').slice(0,200),{cause:error});
  });
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  await page.getByRole('heading',{name:'Start your first real job'}).waitFor();
  await page.getByRole('button',{name:'Open my workspace Home',exact:true}).click();
  await page.getByRole('heading',{name:'Home',exact:true}).waitFor();
  const homeUrl = page.url();
  for (const table of ['customers', 'sites', 'monitoring_alerts', 'work_items', 'situations']) assert.equal(await count(table), 0);

  const originalContext = (await call(owner, '/organization/context')).operatingContext;
  assert.deepEqual(originalContext.capabilities, [], 'A new workspace starts empty and grows as the owner adds work');
  assert.equal(await page.getByRole('radio').count(), 0, 'Home asks no questions');
  await page.goto(new URL('/workspace/settings/organisation', page.url()).href);
  const profile = page.getByRole('form',{name:'Business profile configuration'});
  await profile.getByRole('heading',{name:'Operating model'}).waitFor();
  await profile.getByRole('button',{name:/^Shop, distributor or wholesaler/}).click();
  await profile.getByRole('button',{name:/^Mini-grid operator/}).click();
  // Explicitly save the models only, leaving work-area activation to the next step.
  await profile.getByRole('checkbox',{name:/Also switch on.*recommended work/}).uncheck();
  await profile.getByRole('button',{name:'Save business profile',exact:true}).click();
  await profile.getByText('All changes saved',{exact:true}).waitFor();
  const savedProfile = (await call(owner, '/organization/context')).operatingContext;
  const profileConfiguration=savedProfile.profileConfiguration;
  assert.deepEqual(profileConfiguration.business_models, ['DISTRIBUTOR','MINI_GRID']);
  assert.deepEqual(new Set(savedProfile.capabilities), new Set(originalContext.capabilities), 'saving the business type alone does not enable capabilities');
  const rereadProfile = (await call(await signIn(ownerIdentity), '/organization/context')).operatingContext;
  assert.deepEqual(rereadProfile.profileConfiguration.business_models, ['DISTRIBUTOR','MINI_GRID'], 'a separate session reads the saved business type');
  assert.equal(await count('work_items'), 0, 'saving an operating profile is not operational work');

  const allowed = ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'MONITORING'];
  await call(owner, '/organization/context', 'PUT', {
    profileName: 'Sample hybrid operations', profileConfiguration,
    capabilities: ORGANIZATION_CAPABILITY_KEYS.map(key => ({
      key, status: allowed.includes(key) ? 'ENABLED' : 'DISABLED', configuration: {},
    })),
  });
  assert.deepEqual(new Set((await call(owner, '/organization/context')).operatingContext.capabilities), new Set(allowed));

  // Saving the business profile leaves the browser in Settings. Return to Home.
  await page.goto(homeUrl);
  await page.getByRole('heading',{name:'Home',exact:true}).waitFor();
  const start = page.getByRole('region',{name:'Start work',exact:true});
  await start.getByRole('link',{name:/Bring customers in/}).click();
  await page.getByRole('heading',{name:'Bring your customers in'}).waitFor();
  await page.getByRole('tab',{name:/^Spreadsheet/}).click();
  await page.getByLabel('Choose a spreadsheet file').setInputFiles({name:'ci-customers.csv',mimeType:'text/csv',
    buffer:Buffer.from('name,email\nExample Solar Client,client@example.invalid\nRepeated client,CLIENT@example.invalid\n')});
  const [previewResponse] = await Promise.all([waitForPost('/api/resources/customers/import/preview'),
    // A possible duplicate stops the one-tap save, so nothing is saved until the owner decides.
    page.getByRole('button',{name:'Save 2 customers',exact:true}).click()]);
  assert.equal(previewResponse.status(),200);
  assert.equal((await previewResponse.json()).duplicateCount,1);
  assert.equal(await count('customers'), 0);
  assert.equal(await count('customer_import_records'), 0);
  const [importResponse]=await Promise.all([waitForPost('/api/resources/customers/import'),
    page.getByRole('button',{name:'Save 2 customers',exact:true}).click()]);
  assert.equal(importResponse.status(),200);
  const first = await importResponse.json();
  const { rows, batchId } = importResponse.request().postDataJSON();
  const importFile = () => call(owner, '/resources/customers/import', 'POST', { rows, batchId });
  await page.getByRole('status').filter({hasText:'Customers saved'}).waitFor();
  const customerId = first.results[0].customerId;
  assert.ok(customerId);
  assert.equal(first.imported, 1);
  assert.equal(first.skipped, 1);
  assert.deepEqual((await importFile()).results, first.results, 'retry recovers the saved batch outcome without a duplicate');
  assert.equal(await count('customers'), 1);
  const site = (await call(owner, '/resources/sites', 'POST', { name: 'Example Solar Site', customerId }, 201)).site;
  const asset = (await call(owner, '/resources/assets', 'POST', {
    assetType: 'Test solar inverter', serialNumber: 'CI-' + run, siteId: site.id, customerId,
  }, 201)).asset;

  const invitation = await call(owner, '/organization/members/invitations', 'POST', {
    email: technicianIdentity.email, roleKey: 'TECHNICIAN',
  }, 201);
  assert.equal(invitation.delivery, 'NOT_SENT');
  const technician = await signIn(technicianIdentity);
  assert.deepEqual((await call(technician, '/onboarding/organizations')).organizations, []);
  const accept = () => call(technician, '/organization/members/invitations/accept', 'POST', { token: invitation.invitation.token });
  const accepted = await accept();
  assert.equal(accepted.organization_id, organizationId);
  assert.equal((await accept()).membership_id, accepted.membership_id, 'a second request recovers the first membership after an interrupted join');
  const { members } = await call(owner, '/organization/members');
  assert.equal(members.length, 2);
  const technicianMember = members.find(member => member.membershipId === accepted.membership_id);
  assert.deepEqual(technicianMember.roles.map(role => role.key), ['TECHNICIAN']);
  const technicianContext = await call(technician, '/organization/context');
  assert.ok(!technicianContext.permissions.includes('organization.manage'));
  await call(technician, '/organization/context', 'PUT', {
    profileName: 'Unauthorised change', profileConfiguration: {}, capabilities: [],
  }, 403);
  await call(technician, '/resources/customers/import', 'POST', { rows, batchId }, 403);

  const attention = '/capability-operations/monitoring/attention';
  const signal = { sourceKey: 'ci-labelled-test', sourceEventId: run, alertCode: 'TEST_OUTPUT_CHECK',
    title: 'Test event: review inverter output sample', severity: 'HIGH', observedAt: new Date().toISOString(),
    siteId: site.id, assetId: asset.id, details: { testFixture: true } };
  const posted = await call(owner, '/capability-operations/monitoring/events', 'POST', signal, 201);
  const alertId = posted.alert.id;
  assert.equal((await call(owner, '/capability-operations/monitoring/events', 'POST', signal)).alert.id, alertId);
  const summary = await call(owner, attention);
  assert.ok(summary.routing.items.some(item => item.id === alertId));
  const before = await call(technician, attention);
  assert.ok(!before.routing && !before.items.some(item => item.id === alertId));
  const link = '/workspace/capabilities/MONITORING?recordId=' + alertId;
  const record = '/capability-operations/MONITORING/records/' + alertId;
  await call(owner, record, 'PATCH', { ownerId: technicianMember.actorId, expectedUpdatedAt: posted.alert.updated_at });
  assert.equal((await call(technician, attention)).items.find(item => item.id === alertId).href, link);
  const technicianPage=await fixtureBrowser.openWorkspace(technicianIdentity);
  // If the alert does not show, report what the technician's page showed and which requests it made.
  const pageTrail=[];
  technicianPage.on('console',message=>{if(['error','warning'].includes(message.type()))pageTrail.push('console '+message.type()+': '+message.text().slice(0,200));});
  technicianPage.on('pageerror',error=>pageTrail.push('page error: '+String(error?.message??error).slice(0,200)));
  technicianPage.on('requestfailed',request=>pageTrail.push('failed '+new URL(request.url()).pathname+' '+(request.failure()?.errorText??'')));
  technicianPage.on('response',response=>{const path=new URL(response.url()).pathname;if(path.startsWith('/api/'))pageTrail.push(response.status()+' '+path);});
  const assignedAlert=technicianPage.getByRole('region',{name:'Assigned visits & alerts',exact:true})
    .getByRole('link',{name:/Test event: review inverter output sample/});
  const href=await assignedAlert.getAttribute('href').catch(async error=>{
    const home=await technicianPage.locator('body').innerText({timeout:5000}).catch(()=>'(page text unavailable)');
    throw new Error('Assigned alert missing from Home at '+technicianPage.url()+'. Page showed: '+home.replace(/\s+/g,' ').slice(0,500)+' | Trail: '+pageTrail.slice(-25).join('; '),{cause:error});
  });
  assert.equal(href,link);
  assert.equal(await technicianPage.getByRole('link',{name:/Bring customers in/}).count(),0);
  await assignedAlert.click();
  await technicianPage.waitForURL('**'+link);
  assert.ok(!(await call(owner, attention)).routing.items.some(item => item.id === alertId));

  const evidence = [{ type: 'SERVICE_RECORD', reference: 'CI sample reading ' + run }];
  await call(technician, record + '/outcome', 'PATCH', { status: 'INVESTIGATING', outcome: 'Checking the labelled sample', evidence });
  assert.ok(!(await technician.client.auth.signOut({ scope: 'local' })).error);
  const returnedTechnician = await signIn(technicianIdentity);
  assert.equal((await call(returnedTechnician, record)).record.status, 'INVESTIGATING');
  await call(returnedTechnician, record + '/outcome', 'PATCH', { status: 'RESOLVED', outcome: 'Sample checked; physical restoration not verified', evidence });
  const returnedOwner = await signIn(ownerIdentity);
  assert.ok((await call(returnedOwner, '/resources/customers?search=Example%20Solar%20Client')).customers.some(customer => customer.id === customerId));
  assert.deepEqual((await call(returnedOwner, '/organization/context')).operatingContext.profileConfiguration.business_models, ['DISTRIBUTOR','MINI_GRID']);
  const readback = (await call(returnedOwner, record)).record;
  assert.equal(readback.status, 'RESOLVED');
  assert.equal(readback.site_id, site.id);
  assert.equal(readback.asset_id, asset.id);
  assert.deepEqual(readback.monitoring_outcome_meaning, { alertWorkflowClosed: true, serviceRestorationVerified: false });
  assert.ok(readback.evidence.some(item => item.reference === evidence[0].reference));
  const closedEvents = (await call(returnedOwner, record + '/events')).events.filter(item => item.after_state.status === 'RESOLVED');
  assert.equal(closedEvents.length, 1);
  assert.equal(closedEvents[0].record_id, alertId);
  assert.equal(closedEvents[0].actor_id, technicianMember.actorId);
  assert.equal(await count('work_items'), 0);
  assert.equal(await count('situations'), 0);
});
