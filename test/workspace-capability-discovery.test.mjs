import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { discoverConnectedWorkspaceCapabilities, discoverWorkspaceCapabilityRegistry } from '../server/src/services/workspaceCapabilityDiscovery.ts';
import { buildWorkAreaToolGuidance, loadConversationToolGuidance, recommendProvidersForWorkArea } from '../server/src/services/capabilityProviderRecommendations.ts';

const connection = (overrides = {}) => ({
  id: 'connection-1',
  provider_key: 'GOOGLE_WORKSPACE',
  credential_ciphertext: 'fixture-encrypted-credential',
  display_name: 'Company Google',
  status: 'ACTIVE',
  sync_status: 'HEALTHY',
  last_sync_at: '2026-11-18T10:00:00.000Z',
  access_scopes: { read: true },
  configuration: { granted_provider_scopes: [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/drive.file',
  ] },
  ...overrides,
});

test('exposes only Google capabilities marked AVAILABLE in the marketplace catalogue', () => {
  const result = discoverConnectedWorkspaceCapabilities([connection()], ['organization.read', 'communication.read']);
  assert.deepEqual(result.map(item => item.key), ['google.gmail']);
  assert.equal(result[0].label, 'Read Gmail messages');
  assert.deepEqual(result[0].resourceKeys, ['gmail_messages']);
  assert.ok(result.every(item => item.access === 'READ' && item.rendererKey === 'connected-records'));
});

test('only exposes provider capabilities after a successful HEALTHY sync', () => {
  assert.deepEqual(
    discoverConnectedWorkspaceCapabilities([connection({ sync_status: 'HEALTHY' })], ['communication.read']).map(item => item.key),
    ['google.gmail'],
  );
  for (const sync_status of ['CONNECTED', 'PENDING', 'DEGRADED', 'ERROR']) {
    assert.deepEqual(discoverConnectedWorkspaceCapabilities([connection({ sync_status })], ['communication.read']), []);
  }
});

test('does not expose capabilities for inactive, unsynchronized or read-disabled connections', () => {
  for (const overrides of [
    { status: 'SUSPENDED' },
    { sync_status: 'PENDING_AUTH' },
    { sync_status: 'PENDING' },
    { sync_status: 'DEGRADED' },
    { sync_status: 'ERROR' },
    { access_scopes: { read: false } },
  ]) {
    assert.deepEqual(
      discoverConnectedWorkspaceCapabilities([connection(overrides)], ['organization.read', 'communication.read']),
      [],
    );
  }
});

test('does not expose provider features without the corresponding granted provider scope', () => {
  const result = discoverConnectedWorkspaceCapabilities(
    [connection({ configuration: { granted_provider_scopes: ['openid', 'email'] } })],
    ['organization.read', 'communication.read'],
  );
  assert.deepEqual(result, []);
});

test('enforces actor permissions independently for communication and files', () => {
  const result = discoverConnectedWorkspaceCapabilities([connection()], ['communication.read']);
  assert.deepEqual(result.map(item => item.key), ['google.gmail']);
});

test('WhatsApp inbound messages require the existing AVAILABLE catalogue capability and granted messaging scope', () => {
  const whatsapp = connection({
    provider_key: 'WHATSAPP_BUSINESS',
    configuration: {
      connection_method: 'META_EMBEDDED_SIGNUP_V4',
      granted_provider_scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
    },
  });
  assert.deepEqual(
    discoverConnectedWorkspaceCapabilities([whatsapp], ['communication.read']).map(item => item.key),
    ['whatsapp.inbox'],
  );
  assert.deepEqual(
    discoverConnectedWorkspaceCapabilities([
      { ...whatsapp, configuration: { granted_provider_scopes: ['whatsapp_business_management'] } },
    ], ['communication.read']),
    [],
  );
  assert.deepEqual(discoverConnectedWorkspaceCapabilities([whatsapp], ['organization.read']), []);
});


test('connected provider capabilities are not advertised ready before a successful sync', async () => {
 const source = await readFile(new URL('../server/src/services/workspaceCapabilityDiscovery.ts', import.meta.url), 'utf8');
 assert.match(source, /connection\.sync_status === 'HEALTHY'/);
 assert.doesNotMatch(source, /sync_status === 'CONNECTED'/);
});


const gmailConnection = (overrides = {}) => connection({
  configuration: { granted_provider_scopes: ['https://www.googleapis.com/auth/gmail.readonly'] },
  ...overrides,
});

test('work-area provider recommendations are contextual and require actor permission', () => {
  assert.deepEqual(recommendProvidersForWorkArea('SITE_MANAGEMENT', [], ['communication.read']), []);
  assert.deepEqual(recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [], ['site.read']), []);
  const result = recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [], ['communication.read']);
  assert.deepEqual(result.map(item => item.providerKey), ['GOOGLE_WORKSPACE', 'WHATSAPP_BUSINESS']);
  assert.deepEqual(result.map(item => item.state), ['CONNECT_EXISTING_ACCOUNT', 'PROVIDER_SETUP_REQUIRED']);
});

test('healthy Gmail is recommended as a complementary read-only extension', () => {
  const result = recommendProvidersForWorkArea('CUSTOMER_MANAGEMENT', [gmailConnection()], ['communication.read']);
  assert.equal(result[0].state, 'CONNECTED_READY');
  assert.equal(result[0].connectionId, 'connection-1');
  assert.match(result[0].reason, /alongside the native work area/);
});

test('existing degraded or under-scoped connections require attention rather than a duplicate connection', () => {
  const degraded = recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [
    gmailConnection({ sync_status: 'DEGRADED' }),
  ], ['communication.read']);
  assert.equal(degraded[0].state, 'CONNECTION_NEEDS_ATTENTION');
  const underScoped = recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [
    gmailConnection({ configuration: { granted_provider_scopes: [] } }),
  ], ['communication.read']);
  assert.equal(underScoped[0].state, 'CONNECTION_NEEDS_ATTENTION');
});

test('an authorised healthy WhatsApp connection is ready despite tenant setup defaults', () => {
  const whatsapp = connection({
    provider_key: 'WHATSAPP_BUSINESS',
    configuration: { granted_provider_scopes: ['whatsapp_business_messaging'] },
  });
  const result = recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [whatsapp], ['communication.read']);
  const recommendation = result.find(item => item.providerKey === 'WHATSAPP_BUSINESS');
  assert.ok(recommendation, 'WhatsApp recommendation should be present');
  assert.equal(recommendation.state, 'CONNECTED_READY');
});

test('pending provider authorization is surfaced as remediation, not a duplicate connect recommendation', () => {
  const pending = gmailConnection({ sync_status: 'PENDING_AUTH' });
  const result = recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [pending], ['communication.read']);
  assert.equal(result[0].state, 'CONNECTION_NEEDS_ATTENTION');
  assert.equal(result[0].connectionId, 'connection-1');
  assert.match(result[0].reason, /authorization|consent|health/i);
});

test('planned provider operations are not presented as connectable recommendations', () => {
  const result = recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [], ['communication.read']);
  assert.ok(!result.some(item => item.capabilityKey === 'outbound_messages'));
  assert.ok(!result.some(item => item.capabilityKey === 'sheets_read'));
});


test('full-mail Gmail scope does not qualify for the read-only Enerlectra capability', async () => {
 const broadScopeConnection = gmailConnection({
  configuration: { granted_provider_scopes: ['https://mail.google.com/'] },
 });
 assert.deepEqual(
  discoverConnectedWorkspaceCapabilities([broadScopeConnection], ['communication.read']),
  [],
 );
 assert.equal(
  recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [broadScopeConnection], ['communication.read'])[0].state,
  'CONNECTION_NEEDS_ATTENTION',
 );
 const adapter = await readFile(new URL('../server/src/services/googleWorkspaceAdapter.ts', import.meta.url), 'utf8');
 assert.ok(adapter.includes('if (!hasScope(c, GOOGLE_SCOPES.gmailRead))'));
 assert.ok(!adapter.includes("hasScope(c, 'https://mail.google.com/')"));
});

test('Gmail workspace capability and evidence require the least-privilege readonly scope', async () => {
 const discovery = await readFile(new URL('../server/src/services/workspaceCapabilityDiscovery.ts', import.meta.url), 'utf8');
 const evidence = await readFile(new URL('../server/src/services/connectedProviderEvidence.ts', import.meta.url), 'utf8');
 const expected = "requiredScopes: ['https://www.googleapis.com/auth/gmail.readonly']";
 assert.ok(discovery.includes(expected));
 assert.ok(evidence.includes(expected));
});

test('configured OAuth rows without credentials are not authorized or counted as usable sources', async () => {
  const { discoverWorkspaceCapabilityRegistry } = await import('../server/src/services/workspaceCapabilityDiscovery.ts');
  for (const provider_key of ['GOOGLE_WORKSPACE', 'WHATSAPP_BUSINESS']) {
    for (const credential_ciphertext of [null, undefined, '', '   ']) {
      const row = connection({ provider_key, credential_ciphertext, configuration: { granted_provider_scopes: [
        'https://www.googleapis.com/auth/gmail.readonly', 'whatsapp_business_messaging',
      ] } });
      if (credential_ciphertext === undefined) delete row.credential_ciphertext;
      const result = discoverWorkspaceCapabilityRegistry([], [row], ['organization.manage','communication.read']);
      assert.equal(result.connectedCapabilities.length, 0);
      assert.equal(result.connections[0].readiness, 'PARTIAL');
      assert.ok(result.connections[0].missingRequirements.includes('PROVIDER_AUTHORIZATION_REQUIRED'));
      const recommendation = recommendProvidersForWorkArea('CUSTOMER_SUPPORT', [row], ['communication.read']).find(item => item.providerKey === provider_key);
      assert.equal(recommendation?.state, 'CONNECTION_NEEDS_ATTENTION');
    }
  }
  const ready = discoverWorkspaceCapabilityRegistry([], [connection({ credential_ciphertext: 'never-send-this' })], ['organization.manage','communication.read']);
  assert.equal(ready.connectedCapabilities[0]?.key, 'google.gmail');
  assert.doesNotMatch(JSON.stringify(ready), /never-send-this|credential_ciphertext/);
});

test('WhatsApp reply UI is exposed only with actor and provider readiness', () => {
  const whatsapp = connection({ provider_key: 'WHATSAPP_BUSINESS', configuration: {
    phone_number_id: 'fixture-business-number',
    granted_provider_scopes: ['whatsapp_business_messaging'],
  }});
  assert.equal(discoverConnectedWorkspaceCapabilities([whatsapp], ['communication.read','communication.send'])[0]?.canReply, true);
  assert.equal(discoverConnectedWorkspaceCapabilities([whatsapp], ['communication.read'])[0]?.canReply, false);
  assert.equal(discoverConnectedWorkspaceCapabilities([{...whatsapp, configuration: {...whatsapp.configuration, phone_number_id: ' '}}], ['communication.read','communication.send'])[0]?.canReply, false);
  assert.deepEqual(discoverConnectedWorkspaceCapabilities([{...whatsapp, sync_status: 'DEGRADED'}], ['communication.read','communication.send']), []);
  assert.deepEqual(discoverConnectedWorkspaceCapabilities([whatsapp], ['communication.send']), []);
});

test('the connected messaging API reads only the selected connection within the actor organisation', async () => {
  const { createCommunicationHistoryRouter } = await import('../server/src/routes/communicationHistory.ts');
  const org = 'f659a22b-08c1-4ab5-927a-4ac56568786a';
  const first = '973869ad-46e5-41f7-b14e-550f18008b50';
  const second = '779e67f7-4378-491c-b7b6-fe120f876c6b';
  const actor = 'actor-1', user = 'user-1', role = 'role-1', membership = 'membership-1';
  const readTables = {
    actors:[{id:actor,auth_user_id:user,status:'ACTIVE'}],
    organizations:[{id:org,status:'ACTIVE'}],
    memberships:[{id:membership,actor_id:actor,organization_id:org,role_id:role,status:'ACTIVE'}],
    membership_roles:[{membership_id:membership,role_id:role,roles:{key:'MEMBER'}}],
    role_permissions:[{role_id:role,permissions:{key:'communication.read'}}],
    communication_messages:[
      {id:'requested',contact_id:'unselected',organization_id:org,connection_id:first,channel:'WHATSAPP'},
      {id:'unselected',organization_id:org,connection_id:second,channel:'WHATSAPP'},
      {id:'other-tenant',organization_id:'other',connection_id:first,channel:'WHATSAPP'},
    ],
    communication_contacts:[
      {id:'requested',organization_id:org,connection_id:first,channel:'WHATSAPP'},
      {id:'unselected',organization_id:org,connection_id:second,channel:'WHATSAPP'},
      {id:'other-tenant',organization_id:'other',connection_id:first,channel:'WHATSAPP'},
    ],
  };
  class Query {
    constructor(rows) { this.rows = rows; }
    select(){return this;}
    eq(key,value){this.rows=this.rows.filter(row=>row[key]===value);return this;}
    is(key,value){return this.eq(key,value);}
    in(key,values){this.rows=this.rows.filter(row=>values.includes(row[key]));return this;}
    order(){return this;}
    limit(size){this.rows=this.rows.slice(0,size);return this;}
    maybeSingle(){return Promise.resolve({data:this.rows[0]??null,error:null});}
    then(resolve,reject){return Promise.resolve({data:this.rows,error:null}).then(resolve,reject);}
  }
  const db={auth:{getUser:async()=>({data:{user:{id:user}},error:null})},from(table){return new Query(readTables[table]??[]);}};
  const router=createCommunicationHistoryRouter(db);
  async function get(path,query) {
    const layer=router.stack.find(item=>item.route?.path===path&&item.route.methods.get);
    const headers={authorization:'Bearer fixture','x-organization-id':org};
    const request={headers,query,header(name){return headers[name];}};
    const response={statusCode:200,status(code){this.statusCode=code;return this;},json(payload){this.body=payload;return this;}};
    await layer.route.stack[0].handle(request,response,()=>{});
    return response;
  }
  for (const [route,field] of [['/messages','messages'],['/contacts','contacts']]) {
    const filtered=await get(route,{channel:'WHATSAPP',connectionId:first});
    assert.equal(filtered.statusCode,200,JSON.stringify(filtered.body));
    assert.deepEqual(filtered.body[field].map(row=>row.id),['requested']);
    if (route==='/messages') assert.equal(filtered.body.messages[0].contact,null);
    assert.equal((await get(route,{channel:'WHATSAPP',connectionId:'bad'})).statusCode,400);
  }
  const older = 'd10632d6-ce12-4f75-86e8-0f0885dc9292';
  readTables.communication_contacts.unshift(...Array.from({length:100},(_,index)=>({
    id:'recent-'+index,organization_id:org,connection_id:first,channel:'WHATSAPP',
  })));
  readTables.communication_contacts.push(
    {id:older,organization_id:org,connection_id:first,channel:'WHATSAPP',verification_status:'VERIFIED',customer_id:'private-customer'},
    {id:older,organization_id:'different',connection_id:first,channel:'WHATSAPP',display_name:'foreign-tenant'},
  );
  const listed=await get('/contacts',{channel:'WHATSAPP',connectionId:first});
  assert.equal(listed.body.contacts.length,100);
  assert.ok(!listed.body.contacts.some(row=>row.id===older));
  const exact=await get('/contacts',{channel:'WHATSAPP',connectionId:first,contactId:older});
  assert.equal(exact.statusCode,200);
  assert.deepEqual(exact.body.contacts.map(({id,verification_status,customer_id})=>({id,verification_status,customer_id})),
    [{id:older,verification_status:'VERIFIED',customer_id:undefined}]);
  assert.deepEqual((await get('/contacts',{channel:'WHATSAPP',connectionId:second,contactId:older})).body.contacts,[]);
  assert.equal((await get('/contacts',{channel:'WHATSAPP',connectionId:first,contactId:'bad'})).statusCode,400);
  readTables.role_permissions=[];
  assert.equal((await get('/contacts',{channel:'WHATSAPP',connectionId:first,contactId:older})).statusCode,403);
  assert.equal((await get('/messages',{channel:'WHATSAPP',connectionId:first})).statusCode,403);
});

test('native-tool guidance separates ready routes, missing authority and planned tools', () => {
  const owner = ['organization.read','organization.manage','payments.manage','communication.read','customer.read','payment.read'];
  const capabilities = ['CUSTOMER_SUPPORT','PAYMENT_RECONCILIATION'];
  const fakePaygOps = gmailConnection({provider_key:'PAYGOPS',id:'synthetic-nonexistent-account'});
  const connections = [gmailConnection(), fakePaygOps];
  const registry = discoverWorkspaceCapabilityRegistry(capabilities, connections, owner);
  const result = buildWorkAreaToolGuidance(registry.nativeCapabilities, connections, owner);
  const support = result.find(area=>area.capabilityKey==='CUSTOMER_SUPPORT');
  assert.equal(support.ready.find(t=>t.providerKey==='GOOGLE_WORKSPACE')?.operationKey,'gmail_read');
  assert.ok(support.blockers.some(t=>t.providerKey==='WHATSAPP_BUSINESS'));
  assert.ok(support.planned.some(t=>t.providerKey==='PAYGOPS'&&t.status==='PLANNED_NOT_CONNECTED'));
  const payment = result.find(area=>area.capabilityKey==='PAYMENT_RECONCILIATION');
  assert.deepEqual(payment.ready,[]);
  assert.ok(payment.planned.some(t=>t.providerKey==='PAYGOPS'));
  assert.ok(payment.planned.some(t=>t.providerKey==='FLUTTERWAVE'));
  assert.ok(payment.missingReason);
  assert.ok(!JSON.stringify(result).includes('synthetic-nonexistent-account'));
  const denied = discoverWorkspaceCapabilityRegistry(['PAYMENT_RECONCILIATION'], connections, ['organization.read']);
  assert.deepEqual(buildWorkAreaToolGuidance(denied.nativeCapabilities, connections, ['organization.read']),[]);
  const disabled = discoverWorkspaceCapabilityRegistry([], connections, owner);
  assert.deepEqual(buildWorkAreaToolGuidance(disabled.nativeCapabilities, connections, owner),[]);
});

test('Ellie conversation tool lookup is tenant-scoped and never sends credentials to inference', async () => {
  const trace = [];
  let fail = false;
  const ready = gmailConnection({credential_ciphertext:'secret-never-in-context'});
  const q = {select:()=>q,eq:(k,v)=>{trace.push([k,v]);return q;},in:()=>q,order:()=>q,limit:()=>Promise.resolve(
    fail ? {data:null,error:{message:'secret-in-storage-error'}} : {data:[ready],error:null}
  )};
  const db = {from(table){trace.push(table);return q;}};
  const perms = ['customer.read','communication.read'];
  const enabled = ['CUSTOMER_SUPPORT'];
  const model = await loadConversationToolGuidance(db,'exact-tenant',enabled,perms);
  assert.deepEqual(trace,['integration_connections',['organization_id','exact-tenant']]);
  assert.equal(model.status,'CHECKED');
  assert.equal(model.workAreas[0].ready[0].operationKey,'gmail_read');
  assert.ok(!JSON.stringify(model).includes('secret-never-in-context'));
  fail=true;
  const unavailable = await loadConversationToolGuidance(db,'exact-tenant',enabled,perms);
  assert.equal(unavailable.status,'UNAVAILABLE');
  assert.deepEqual(unavailable.workAreas,[]);
  assert.ok(!JSON.stringify(unavailable).includes('secret-in-storage-error'));
  trace.length=0;
  const noAccess = await loadConversationToolGuidance(db,'exact-tenant',enabled,['organization.read']);
  assert.equal(noAccess.status,'NO_VISIBLE_WORK_AREAS');
  assert.deepEqual(trace,[]);
});

test('a transient Gmail sync error keeps only proven saved messages readable', () => {
  const saved = connection({ sync_status: 'DEGRADED', last_sync_at: null,
    last_error_code: 'PROVIDER_UNAVAILABLE', has_saved_gmail: true });
  const options = ['communication.read', 'organization.read'];
  const result = discoverWorkspaceCapabilityRegistry([], [saved], options);
  assert.equal(result.connectedCapabilities.length, 1);
  assert.deepEqual(result.connectedCapabilities[0].resourceKeys, ['gmail_messages']);
  assert.equal(result.connectedCapabilities[0].savedOnly, true);
  const entries = result.entries.filter(e => e.key === 'google.gmail');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].readiness, 'PARTIAL');
  assert.equal(entries[0].savedOnly, true);
  assert.deepEqual(discoverConnectedWorkspaceCapabilities([saved], ['organization.read']), []);
  for (const denied of [
    { has_saved_gmail: false }, { last_error_code: 'GOOGLE_GMAIL_READ_SCOPE_REQUIRED' },
    { status: 'REVOKED' }, { status: 'SUSPENDED' }, { credential_ciphertext: null },
    { sync_status: 'PENDING_AUTH' }, { configuration: { granted_provider_scopes: [] } },
  ]) assert.deepEqual(discoverConnectedWorkspaceCapabilities([{...saved,...denied}], options), []);
  assert.equal(discoverConnectedWorkspaceCapabilities([{...saved,last_error_code:'CONNECTOR_SYNC_PAGE_BUDGET_EXCEEDED'}], options)[0].savedOnly,true);
});

test('only the permitted preview workspace exposes a verified Sheets range on Home', async t => {
  const {GOOGLE_SHEETS_READ_SCOPE,googleSheetsEnabled}=await import('../server/src/services/googleSheetsRange.ts');
  const id='00000000-0000-4000-8000-000000000051';
  const outside='00000000-0000-4000-8000-000000000052';
  const revision='00000000-0000-4000-8000-000000000053';
  const runId='00000000-0000-4000-8000-000000000054';
  const before=process.env.PLATFORM_GOOGLE_SHEETS_ENABLED;
  const previewBefore=process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID;
  t.after(()=>{
    if(before===undefined)delete process.env.PLATFORM_GOOGLE_SHEETS_ENABLED;else process.env.PLATFORM_GOOGLE_SHEETS_ENABLED=before;
    if(previewBefore===undefined)delete process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID;else process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID=previewBefore;
  });
  process.env.PLATFORM_GOOGLE_SHEETS_ENABLED='false';
  process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID=id+','+outside;
  assert.equal(googleSheetsEnabled(id),false);
  process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID=id;
  assert.equal(googleSheetsEnabled(undefined),false);
  const ready=connection({organization_id:id,sync_status:'DEGRADED',configuration:{
    provider_identity:{subject:'fixture-google-account'},google_sheets_range_subject:'fixture-google-account',
    google_sheets_range_revision:revision,google_sheets_range:{spreadsheetId:'fixture-spreadsheet',sheetTitle:'Demo',range:'A1:C3'},
    google_sheets_sync:{revision,runId,succeededAt:'2026-01-01T00:00:00Z'},granted_provider_scopes:[GOOGLE_SHEETS_READ_SCOPE],
  }});
  assert.equal(discoverConnectedWorkspaceCapabilities([ready],['organization.read'])[0]?.key,'google.sheets');
  const starting={...ready,configuration:{provider_identity:{subject:'fixture-google-account'},granted_provider_scopes:[GOOGLE_SHEETS_READ_SCOPE]}};
  const unconfigured=discoverWorkspaceCapabilityRegistry([], [starting], ['organization.read']);
  assert.equal(unconfigured.connectedCapabilities.length,0);
  const startingEntry=unconfigured.entries.find(e=>e.key==='google.sheets');
  assert.equal(startingEntry,undefined,'No new manual range setup is advertised');
  const waiting={...ready,configuration:{...ready.configuration,google_sheets_sync:undefined}};
  assert.deepEqual(discoverWorkspaceCapabilityRegistry([], [waiting], ['organization.read']).entries.find(e=>e.key==='google.sheets')?.missingWorkflows,['SHEETS_RANGE_NOT_SYNCHRONIZED']);
  for(const out of [
    discoverWorkspaceCapabilityRegistry([], [{...starting,organization_id:outside}], ['organization.read']),
    discoverWorkspaceCapabilityRegistry([], [starting], ['communication.read']),
    discoverWorkspaceCapabilityRegistry([], [{...starting,configuration:{granted_provider_scopes:[]}}], ['organization.read']),
    discoverWorkspaceCapabilityRegistry([], [{...starting,status:'REVOKED'}], ['organization.read']),
  ])assert.equal(out.entries.some(e=>e.key==='google.sheets'),false);
  assert.deepEqual(discoverConnectedWorkspaceCapabilities([ready],['communication.read']),[]);
  assert.deepEqual(discoverConnectedWorkspaceCapabilities([{...ready,organization_id:outside}],['organization.read']),[]);
});
