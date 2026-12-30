import './connection-authorization-return.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyFieldMappings } from '../server/src/routes/integrationIngress.ts';
import { readFile } from 'node:fs/promises';

test('connection management is tenant-scoped and administrator guarded', async () => {
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  assert.match(route, /INTEGRATION_PROVIDER_UNAVAILABLE/);
  for (const pattern of [
    /createTenantContextResolver\(authDb\)/,
    /organization\.manage/,
    /\.eq\('organization_id', t\.organizationId\)/,
    /router\.get\('\/'/,
    /router\.post\('\/'/,
    /router\.put\('\/:connectionId\/status'/,
    /router\.post\('\/:connectionId\/rotate-credential'/,
    /router\.get\('\/:connectionId\/events'/,
    /router\.put\('\/:connectionId\/mappings'/,
    /router\.put\('\/:connectionId\/scopes'/,
    /router\.post\('\/:connectionId\/excel-inventory-import'/,
    /google\/oauth-url/,
    /oauth\/google\/callback/,
    /code_challenge_method: 'S256'/,
    /pending_google_oauth/,
    /code_verifier_ciphertext/,
    /GOOGLE_PKCE_VERIFIER_MISSING/,
    /BYOC_CREDENTIAL_ENCRYPTION_KEY/,
    /BYOC_OAUTH_STATE_SECRET/,
    /FRONTEND_URL/,
    /missingConfiguration/,
    /GOOGLE_CLIENT_ID/,
    /GOOGLE_REDIRECT_URI/,
    /minimum 32 characters/,
    /missingConfiguration,/,
    /GOOGLE_RETURN_URL_INVALID/,
    /GOOGLE_OAUTH_STATE_REPLAYED/,
    /provider_identity/,
    /granted_provider_scopes/,
    /configuration->pending_google_oauth->>nonce/,
    /GOOGLE_OAUTH_STATE_REPLAYED/,
    /res\.redirect\(303/,
    /FRONTEND_URL/,
    /providerAuthorizationRevoked/,
    /credential_ciphertext: null/,
    /revokeCredentials/,

    /GOOGLE_WORKSPACE/,
    /integrationCredentialVault/,
    /normalizeExcelInventoryRows/,
    /Excel inventory read access is not enabled/,
    /validSource = \/\^\[a-zA-Z\]\[a-zA-Z0-9 _.-\]\{0,79\}\$\//,
    /WHATSAPP_CREDENTIALS_INCOMPLETE/,
    /phone_number_id: credentials\.phone_number_id/,
    /execute: false/,
  ]) assert.match(route, pattern);
  const connectionsUi = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
  assert.match(connectionsUi, /confirmDisconnect !== item.id/);
  assert.match(connectionsUi, /Confirm disconnect/);
  assert.match(connectionsUi, /Keep connected/);
  assert.match(connectionsUi, /setIntegrationConnectionStatus\(item.id, status, \{ userId, organizationId/);
  assert.match(connectionsUi, /result.organizationId !== organizationId/);
  assert.match(connectionsUi, /never\s+\/\/ replay the write/);
  const statePayload = route.split('\n').find(line => line.includes('const state = signOAuthState(')) ?? '';
  assert.doesNotMatch(statePayload, /codeVerifier/);
});

test('connection credentials are high entropy, digest-only and returned only at issue/rotation', async () => {
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  assert.match(route, /randomBytes\(32\)/);
  assert.match(route, /createHash\('sha256'\)/);
  assert.match(route, /credential_digest: credentialDigest/);
  assert.match(route, /credential, webhookUrl/);
  assert.doesNotMatch(route, /credential:\s*body\./);
});

test('connection scopes never grant external execution and only implemented adapters are advertised', async () => {
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  assert.match(route, /execute: false/);
  assert.match(route, /CUSTOM_WEBHOOK/);
  assert.match(route, /field_mappings/);
  assert.match(route, /fieldMappings/);
  const ingress = await readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  assert.match(ingress, /applyFieldMappings/);
  assert.match(ingress, /CONNECTOR_READ_SCOPE_NOT_GRANTED/);
  assert.match(ingress, /field_mappings: connector\.fieldMappings/);
  assert.match(route, /Only adapters that are implemented/);
});

test('ingress records event receipt without claiming a completed sync', async () => {
  const ingress = await readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  assert.match(ingress, /last_event_at/);
  assert.doesNotMatch(ingress, /sync_status: 'EVENT_RECEIVED'/);
  assert.match(ingress, /Sync health is updated by a completed sync run/);
  assert.match(ingress, /connector\.connectionId/);
});

test('canonical field mapping adds mapped values while preserving source payload and provenance inputs', () => {
  const source = { customerRef: 'C-12', customerName: 'Amina', untouched: 7 };
  const mapped = applyFieldMappings(source, { external_ref: 'customerRef', name: 'customerName', missing: 'notThere' });
  assert.deepEqual(mapped, { customerRef: 'C-12', customerName: 'Amina', untouched: 7, external_ref: 'C-12', name: 'Amina' });
});
test('empty or non-matching mappings preserve the source payload', () => {
  const source = { reference: 'R-1' };
  assert.equal(applyFieldMappings(source, {}), source);
  assert.equal(applyFieldMappings(source, { external_ref: 'absent' }), source);
});


test('connected tool workspace exposes only tenant-scoped normalized records with read scope', async () => {
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  const start = route.indexOf("router.get('/:connectionId/records'");
  const end = route.indexOf("router.get('/:connectionId/events'", start);
  assert.ok(start >= 0 && end > start, 'connected records route must be registered before event history');
  const recordsRoute = route.slice(start, end);
  assert.match(recordsRoute, /\.eq\('organization_id', t\.organizationId\)/);
  assert.match(recordsRoute, /access_scopes\?\.read !== true/);
  assert.match(recordsRoute, /resourcePermissions/);
  assert.match(recordsRoute, /requestedResourceKeys/);
  assert.match(recordsRoute, /\.in\('resource_key', requestedResourceKeys\)/);
  assert.match(recordsRoute, /current_normalized->>direction', 'INBOUND'/);
  assert.match(recordsRoute, /communication\.read/);
  assert.match(recordsRoute, /organization\.read/);
  assert.match(recordsRoute, /integration_source_records/);
  assert.match(recordsRoute, /current_normalized/);
  assert.doesNotMatch(recordsRoute, /raw_payload|credential_ciphertext|access_token/);
});

test('pending provider authorization is a valid distinct connection lifecycle state', async () => {
  const migration = await readFile(new URL('../supabase/v2/migrations/133_byot_pending_authorization_state.sql', import.meta.url), 'utf8');
  assert.match(migration, /integration_connections_sync_status_check/);
  assert.match(migration, /PENDING_AUTH/);
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  assert.match(route, /sync_status: 'PENDING_AUTH'/);
  assert.match(route, /sync_status: 'CONNECTED'/);
  assert.match(route, /connection\.credential_ciphertext \? \{\} : \{ sync_status: 'PENDING_AUTH' \}/);
  assert.ok(route.indexOf('const requestedCapabilities = req.body?.capabilities') < route.indexOf('const { error: pendingError }'));
});

test('WhatsApp Coexistence completion event is accepted without a phone number ID in session data', async () => {
  const ui = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  const api = await readFile(new URL('../client/src/lib/operational-api.ts', import.meta.url), 'utf8');
  assert.match(ui, /FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING/);
  assert.match(ui, /code && assets\.wabaId/);
  assert.match(ui, /data\.waba_id \|\| data\.messaging_account_ids\?\.\[0\]/);
  assert.match(route, /body\.phoneNumberId != null/);
  assert.match(route, /WHATSAPP_META_PHONE_ASSET_AMBIGUOUS/);
  assert.match(route, /is_on_biz_app === true/);
  assert.match(route, /platform_type === 'CLOUD_API'/);
  assert.match(api, /phoneNumberId\?: string/);
});

test('WhatsApp authorization reports initial sync failure instead of showing unconditional success', async () => {
  const ui = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
  const api = await readFile(new URL('../client/src/lib/operational-api.ts', import.meta.url), 'utf8');
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  assert.match(ui, /result\.syncStatus === 'DEGRADED'/);
  assert.match(ui, /item\.status === 'FAILED'/);
  assert.match(api, /initialSync\?: Array/);
  assert.match(route, /WHATSAPP_SYNC_STATUS_PERSIST_FAILED/);
});


test('WhatsApp Embedded Signup assigns Enerlectra system user to the customer WABA before webhook subscription', async () => {
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  assert.match(route, /META_SYSTEM_USER_ACCESS_TOKEN/);
  assert.match(route, /META_SYSTEM_USER_TOKEN/);
  assert.match(route, /new URL\(graphBase \+ 'me'\)/);
  assert.match(route, /\/assigned_users/);
  assert.match(route, /tasks: JSON\.stringify\(\['MANAGE'\]\)/);
  assert.match(route, /authorization: 'Bearer ' \+ systemUserToken/);
  assert.match(route, /authorization: 'Bearer ' \+ accessToken/);
  assert.match(route, /WHATSAPP_META_SYSTEM_USER_LOOKUP_FAILED/);
  assert.match(route, /WHATSAPP_META_SYSTEM_USER_ASSIGNMENT_FAILED/);
  assert.match(route, /meta_system_user_assigned: true/);
  assert.doesNotMatch(route, /systemUserToken\s*:/);
});

test('WhatsApp outbound messaging is permission-gated, tenant-bound, window-aware and idempotent', async () => {
  const route = await readFile(new URL('../server/src/routes/communicationHistory.ts', import.meta.url), 'utf8');
  const start = route.indexOf("router.post('/whatsapp/send'");
  const end = route.indexOf("router.post('/messages/manual'", start);
  assert.ok(start >= 0 && end > start, 'WhatsApp send route must be registered before manual entries');
  const send = route.slice(start, end);
  assert.match(send, /communication\.send/);
  assert.match(send, /communication\.read/);
  assert.match(send, /\.eq\('organization_id',context\.organizationId\)/);
  assert.match(send, /WHATSAPP_CUSTOMER_SERVICE_WINDOW_CLOSED/);
  assert.ok(send.includes('isWhatsAppCustomerServiceWindowOpen(lastInbound?.occurred_at)'));
  assert.match(send, /WHATSAPP_OUTBOUND_IDEMPOTENCY_CONFLICT/);
  assert.match(send, /delivery_status:'QUEUED'/);
  assert.match(send, /delivery_status:uncertain\?'UNKNOWN':'FAILED'/);
  assert.match(send, /sendWhatsAppTextMessage/);
  assert.doesNotMatch(send, /process\.env\.[A-Z_]+\s*\|\|\s*req\.body/);
});


test('Google OAuth defaults to Gmail; Sheets read requires deliberate request and rollout flag', async () => {
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  const start = route.indexOf("router.post('/:connectionId/google/oauth-url'");
  const end = route.indexOf("router.get('/oauth/google/callback'", start);
  assert.ok(start >= 0 && end > start, 'Google OAuth URL route must exist');
  const oauth = route.slice(start, end);
  assert.match(oauth, /googleSheetsEnabled\(t.organizationId\)/);
  assert.match(oauth, /gmailSendingEnabled\(t.organizationId\)/);
  assert.match(oauth, /requestedCapabilities.*\?\? \['gmail_read'\]/);
  assert.ok(oauth.includes("requestedCapabilities.includes('sheets_read')"));
  assert.match(oauth, /GOOGLE_CAPABILITIES_NOT_ENABLED/);
  assert.match(oauth, /gmail\.readonly/);
  assert.doesNotMatch(oauth, /drive\.metadata\.readonly|spreadsheets\.readonly/);
});

test('Mobile Money collection requires merchant verification and exposes collection action when verified', async () => {
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  const start = route.indexOf("router.post('/:connectionId/mobile-money/collections'");
  const end = route.indexOf("router.get('/:connectionId/mobile-money/collections/:reference'", start);
  assert.ok(start >= 0 && end > start, 'Mobile Money collection route must exist');
  const collection = route.slice(start, end);
  assert.match(collection, /LENCO_TENANT_MERCHANT_ROUTING_NOT_VERIFIED/);
  assert.match(collection, /merchant_verified === true/);
  assert.match(collection, /initiateLencoMobileMoneyCollection/);
  assert.match(collection, /integration_mobile_money_collections/);
  assert.match(collection, /requiresMerchantVerification/);
  const ui = await readFile(new URL('../client/src/components/ConnectionsCenter.tsx', import.meta.url), 'utf8');
  assert.match(ui, /New Lenco connections are no longer offered/);
});


test('Google OAuth callback performs an initial bounded Gmail sync before reporting the connection ready', async () => {
 const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
 const start = route.indexOf("router.get('/oauth/google/callback'");
 const end = route.indexOf("router.post('/:connectionId/mobile-money/collections'", start);
 assert.ok(start >= 0 && end > start, 'Google callback must precede Mobile Money routes');
 const callback = route.slice(start, end);
 assert.match(callback, /syncIntegrationConnection\(serviceDb, state\.connectionId/);
 assert.match(callback, /pageSize: 25, maxPagesPerResource: 1/);
 assert.match(callback, /sync_status: 'DEGRADED'/);
 assert.match(callback, /resourceKey: 'gmail_messages'/);
 assert.match(callback, /initialGmail:.*moreAvailable/);
});

test('a lost Lenco response returns the reserved reference and a same-key retry never sends again', async (t) => {
  const { createIntegrationConnectionsRouter } = await import('../server/src/routes/integrationConnections.ts');
  const { encryptConnectorCredentials } = await import('../server/src/services/integrationCredentialVault.ts');
  const earlier = process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;
  process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32,7).toString('base64');
  t.after(() => { if (earlier === undefined) delete process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY; else process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = earlier; });
  const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const org = id(1), connectionId = id(2);
  const authData = {
    actors: {id:id(3),status:'ACTIVE'},
    memberships: [{id:id(4),organization_id:org,status:'ACTIVE'}],
    organizations: {id:org,status:'ACTIVE'},
    membership_roles: [{role_id:id(5),roles:{key:'ADMIN'}}],
    role_permissions: [{permissions:{key:'organization.manage'}}],
    operating_model_profiles: null, organization_capabilities: [], organization_policies: [],
    integration_connections: {id:connectionId,provider_key:'LENCO_MOBILE_MONEY',status:'ACTIVE',
      credential_ciphertext:encryptConnectorCredentials({api_token:'synthetic-test-token'}),
      configuration:{merchant_verified:true},access_scopes:{proposed_write:true,read:false}},
  };
  let reservation;
  const db = {
    auth:{getUser:async()=>({data:{user:{id:id(6)}},error:null})},
    from(table) {
      let response = {data:authData[table],error:null};
      const query = {select:()=>query,eq:()=>query,is:()=>query,in:async()=>response,maybeSingle:async()=>response,
        then:(resolve,reject)=>Promise.resolve(response).then(resolve,reject),
        upsert(row,opts) {
          assert.equal(table,'integration_mobile_money_collections');
          assert.equal(opts.ignoreDuplicates,true);
          if(reservation) response={data:null,error:null};
          else {reservation={...row,provider_reference:null};response={data:{id:id(7)},error:null};}
          return query;
        }};
      if (table==='integration_mobile_money_collections') response={data:reservation,error:null};
      return query;
    }
  };
  let sends = 0;
  t.mock.method(globalThis,'fetch',async (url,request) => {
    assert.ok(String(url).endsWith('/collections/mobile-money'));
    assert.equal(JSON.parse(request.body).reference,reservation.reference);
    sends++;
    throw new TypeError('synthetic provider response lost');
  });
  const router=createIntegrationConnectionsRouter(db,db);
  const handler=router.stack.find(layer=>layer.route?.path==='/:connectionId/mobile-money/collections'&&layer.route.methods.post).route.stack[0].handle;
  const input={requestKey:id(8),amountZmw:25,phone:'+260 970 100 000',operator:'mtn'};
  const call=async body=>{
    const out={statusCode:200,body:null,status(code){this.statusCode=code;return this;},json(payload){this.body=payload;return this;}};
    await handler({headers:{authorization:'Bearer synthetic-session'},header:name=>name==='x-organization-id'?org:undefined,params:{connectionId},body},out);
    return out;
  };
  const rollout = process.env.LENCO_COLLECTION_INITIATION_ENABLED;
  t.after(() => {
    if (rollout === undefined) delete process.env.LENCO_COLLECTION_INITIATION_ENABLED;
    else process.env.LENCO_COLLECTION_INITIATION_ENABLED = rollout;
  });
  delete process.env.LENCO_COLLECTION_INITIATION_ENABLED;
  authData.integration_connections.access_scopes.read=true;
  const blocked=await call(input);
  assert.equal(blocked.statusCode,409);
  assert.equal(blocked.body.code,'LENCO_COLLECTION_INITIATION_UNAVAILABLE');
  assert.equal(reservation,undefined);
  assert.equal(sends,0);
  process.env.LENCO_COLLECTION_INITIATION_ENABLED='true';
  authData.integration_connections.access_scopes.read=false;
  const writeOnly=await call(input);
  assert.equal(writeOnly.statusCode,403);
  assert.equal(writeOnly.body.code,'CONNECTOR_COLLECTION_STATUS_SCOPE_REQUIRED');
  assert.equal(reservation,undefined);
  assert.equal(sends,0);
  authData.integration_connections.access_scopes.read=true;
  const first=await call(input);
  assert.equal(first.statusCode,202);
  assert.equal(first.body.confirmationRequired,true);
  assert.equal(first.body.reference,reservation.reference);
  const replay=await call({...input,phone:'260970100000'});
  assert.equal(replay.statusCode,202);
  assert.equal(replay.body.reference,first.body.reference);
  const conflicting=await call({...input,amountZmw:30});
  assert.equal(conflicting.statusCode,409);
  assert.equal(sends,1);
});

test('connection catalogue names planned PaygOps and rejects new PaygOps or Lenco before any insert', async () => {
  const { createIntegrationConnectionsRouter } = await import('../server/src/routes/integrationConnections.ts');
  const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const org = id(1);
  const authData = {
    actors: {id:id(3),status:'ACTIVE'},
    memberships: [{id:id(4),organization_id:org,status:'ACTIVE'}],
    organizations: {id:org,status:'ACTIVE'},
    membership_roles: [{role_id:id(5),roles:{key:'ADMIN'}}],
    role_permissions: [{permissions:{key:'organization.manage'}}],
    operating_model_profiles: null, organization_capabilities: [], organization_policies: [],
  };
  const auth = {
    auth:{getUser:async()=>({data:{user:{id:id(6)}},error:null})},
    from(table) {
      const response = {data:authData[table],error:null};
      const query = {select:()=>query,eq:()=>query,is:()=>query,in:async()=>response,maybeSingle:async()=>response,
        then:(resolve,reject)=>Promise.resolve(response).then(resolve,reject)};
      return query;
    }
  };
  let dbTouches=0;
  const service = { from() { dbTouches++; throw new Error('Unavailable provider must never reach storage'); } };
  const router = createIntegrationConnectionsRouter(auth,service);
  const response = () => ({statusCode:200,body:null,set(){return this;},status(code){this.statusCode=code;return this;},json(payload){this.body=payload;return this;}});
  const catalogue = response();
  const get = router.stack.find(layer=>layer.route?.path==='/catalogue'&&layer.route.methods.get).route.stack[0].handle;
  await get({headers:{}},catalogue);
  assert.ok(!catalogue.body.integrations.some(item=>item.providerKey==='LENCO_MOBILE_MONEY'));
  assert.equal(catalogue.body.integrations.find(item=>item.providerKey==='PAYGOPS')?.availability,'COMING_SOON');
  const create = router.stack.find(layer=>layer.route?.path==='/'&&layer.route.methods.post).route.stack[0].handle;
  for (const providerKey of ['LENCO_MOBILE_MONEY','PAYGOPS',['GOOGLE_WORKSPACE']]) {
    const out = response();
    await create({headers:{authorization:'Bearer synthetic-session'},header:name=>name==='x-organization-id'?org:undefined,
      body:{providerKey,connectorKey:'synthetic-proof',displayName:'Synthetic proof',accessScopes:{read:true}}},out);
    assert.equal(out.statusCode,400);
    assert.equal(out.body.code,'INTEGRATION_PROVIDER_UNAVAILABLE');
  }
  assert.equal(dbTouches,0);
});

test('Sheets records use only the committed range attempt when Gmail is degraded',async()=>{
  const {createIntegrationConnectionsRouter}=await import('../server/src/routes/integrationConnections.ts');
  const {sheetsSnapshotId,GOOGLE_SHEETS_READ_SCOPE}=await import('../server/src/services/googleSheetsRange.ts');
  const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const [org,connectionId,actor,membership,role,user,revision,succeeded,failed]=Array.from({length:9},(_,i)=>id(i+1));
  const config={spreadsheetId:'synthetic-sheet-id',sheetTitle:'Inventory',range:'A1:B8'};
  const expected=sheetsSnapshotId(config,revision,succeeded);
  const authData={actors:{id:actor,status:'ACTIVE'},memberships:[{id:membership,organization_id:org,status:'ACTIVE'}],
    organizations:{id:org,status:'ACTIVE'}, membership_roles:[{role_id:role,roles:{key:'ADMIN'}}],
    role_permissions:[{permissions:{key:'organization.manage'}}],operating_model_profiles:null,organization_capabilities:[],organization_policies:[]};
  const auth={auth:{getUser:async()=>({data:{user:{id:user}},error:null})},from(table){
    const response={data:authData[table],error:null};
    const q={select:()=>q,eq:()=>q,is:()=>q,in:async()=>response,maybeSingle:async()=>response,then:(a,b)=>Promise.resolve(response).then(a,b)};
    return q;
  }};
  const connection={id:connectionId,provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE',sync_status:'DEGRADED',access_scopes:{read:true},
    configuration:{provider_identity:{subject:'operator'},google_sheets_range:config,google_sheets_range_subject:'operator',
      google_sheets_range_revision:revision,google_sheets_sync:{revision,runId:succeeded,succeededAt:'2026-12-11T19:00:00.000Z'},
      granted_provider_scopes:[GOOGLE_SHEETS_READ_SCOPE]}};
  const scope=[], candidates=[
    {resource_key:'google_sheets',external_record_id:sheetsSnapshotId(config,revision,failed),id:id(10)},
    {resource_key:'google_sheets',external_record_id:expected,id:id(11)},
  ];
  const service={from(table){
    const where=new Map();let expr='',keys=[];
    const q={select:()=>q,eq:(k,v)=>{where.set(k,v);return q;},maybeSingle:async()=>({data:connection,error:null}),
      or:v=>{expr=v;return q;},neq:()=>q,in:(_k,v)=>{keys=v;return q;},order:()=>q,
      limit:async()=>{scope.push([...where]);assert.equal(expr,'resource_key.neq.google_sheets,external_record_id.eq.'+expected);
        return {data:candidates.filter(x=>keys.includes(x.resource_key)&&expr.endsWith(x.external_record_id)),error:null};}};
    return q;
  }};
  const route=createIntegrationConnectionsRouter(auth,service).stack.find(x=>x.route?.path==='/:connectionId/records').route.stack[0].handle;
  const call=async resourceKeys=>{const res={statusCode:200,body:null,status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;}};
    await route({query:{resourceKeys},params:{connectionId},headers:{authorization:'Bearer synthetic-session'},header:k=>k==='x-organization-id'?org:undefined},res);
    return res;
  };
  const flag=process.env.PLATFORM_GOOGLE_SHEETS_ENABLED;
  try {
    process.env.PLATFORM_GOOGLE_SHEETS_ENABLED='true';
    const sheets=await call('google_sheets');
    assert.equal(sheets.statusCode,200);assert.deepEqual(sheets.body.records,[candidates[1]]);
    assert.deepEqual(scope,[[['organization_id',org],['connection_id',connectionId]]]);
    for(const keys of ['gmail_messages','google_sheets,gmail_messages']) {
      const result=await call(keys);assert.equal(result.statusCode,409);assert.equal(result.body.code,'CONNECTOR_NOT_SYNCHRONIZED');
    }
    delete connection.configuration.google_sheets_sync.runId;
    const unavailable=await call('google_sheets');
    assert.equal(unavailable.statusCode,409);assert.equal(unavailable.body.code,'GOOGLE_SHEETS_RANGE_NOT_SYNCHRONIZED');
  } finally {if(flag===undefined)delete process.env.PLATFORM_GOOGLE_SHEETS_ENABLED;else process.env.PLATFORM_GOOGLE_SHEETS_ENABLED=flag;}
});

test('Google consent returns to Settings without code/state and only the starting tenant actor may complete once', async t => {
  const { createIntegrationConnectionsRouter } = await import('../server/src/routes/integrationConnections.ts');
  const { googleWorkspaceAdapter } = await import('../server/src/services/googleWorkspaceAdapter.ts');
  const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const org=id(11), wrongOrg=id(12), connectionId=id(13), attemptId=id(14), actor=id(15), wrongActor=id(16);
  const env = {
    PLATFORM_GOOGLE_SHEETS_ENABLED:'false', PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID:org, FRONTEND_URL:'https://enerlectra.example', GOOGLE_CLIENT_ID:'synthetic-client', GOOGLE_CLIENT_SECRET:'synthetic-secret',
    GOOGLE_REDIRECT_URI:'https://api.enerlectra.example/api/integrations/connections/oauth/google/callback',
    BYOC_OAUTH_STATE_SECRET:'synthetic signing secret with enough characters', BYOC_CREDENTIAL_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64'),
    META_APP_ID:'12345', META_EMBEDDED_SIGNUP_CONFIG_ID:'23456', META_APP_SECRET:'synthetic-secret',
    META_SYSTEM_USER_ACCESS_TOKEN:'synthetic-token', META_GRAPH_API_VERSION:'v24.0',
  };
  const prior = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env, env);
  t.after(()=>{ for (const [key,value] of Object.entries(prior)) value === undefined ? delete process.env[key] : process.env[key]=value; });
  let caller=actor, currentOrg=org;
  const auth = {
    auth:{getUser:async()=>({data:{user:{id:id(17)}},error:null})},
    from(table) {
      const fixtures = {
        actors:{id:caller,status:'ACTIVE'}, memberships:[{id:id(18),organization_id:currentOrg,status:'ACTIVE'}],
        organizations:{id:currentOrg,status:'ACTIVE'}, membership_roles:[{role_id:id(19),roles:{key:'ADMIN'}}],
        role_permissions:[{permissions:{key:'organization.manage'}}],
        operating_model_profiles:null, organization_capabilities:[], organization_policies:[],
      };
      const response={data:fixtures[table],error:null};
      const q={select:()=>q,eq:()=>q,is:()=>q,in:async()=>response,maybeSingle:async()=>response,
        then:(resolve,reject)=>Promise.resolve(response).then(resolve,reject)};
      return q;
    },
  };
  const row={id:connectionId, organization_id:org, provider_key:'GOOGLE_WORKSPACE', status:'ACTIVE',
    sync_status:'PENDING_AUTH', configuration:{}, credential_ciphertext:null};
  const service={
    from(table) {
      if (table!=='integration_connections') throw Error('SYNC_UNAVAILABLE_IN_FIXTURE');
      const filters=[];
      let patch=null;
      const field=k=>k.split('->').map(s=>s.replace(/^>/,'')).reduce((obj,key)=>obj?.[key],row);
      const resolve=()=>{
        if (filters.some(([k,v])=>field(k) !== v&&(v!==null||field(k)!=null))) return {data:null,error:null};
        if (patch) Object.assign(row,patch);
        return {data:{...row},error:null};
      };
      const q={select:()=>q,eq:(k,v)=>{filters.push([k,v]);return q;},is:(k,v)=>{filters.push([k,v]);return q;},
        update:fields=>{patch=fields;return q;},single:async()=>resolve(),maybeSingle:async()=>resolve(),
        then:(success,fail)=>Promise.resolve(resolve()).then(success,fail)};
      return q;
    },
  };
  let exchange=0;
  let rejectExchange=false;
  let exchangedSubject='fixture-subject';
  let grantedSheets=false;
  let grantedScopes=null;
  t.mock.method(googleWorkspaceAdapter,'authorize',async ({authorizationCode,codeVerifier})=>{
    assert.equal(authorizationCode,'test-sensitive-authorization-code');
    assert.ok(codeVerifier);
    exchange++;
    if (rejectExchange) return {status:'REVOKED',reasonCode:'GOOGLE_REFRESH_TOKEN_REQUIRED'};
    return {status:'CONNECTED',providerIdentity:{subject:exchangedSubject,...(grantedScopes?{email:'office@example.test',emailVerified:true}:{})}, credentialRef:'{"access_token":"fixture-secret"}', grantedScopes:grantedScopes??['https://www.googleapis.com/auth/gmail.readonly', ...(grantedSheets ? ['https://www.googleapis.com/auth/spreadsheets.readonly'] : [])]};
  });
  const router=createIntegrationConnectionsRouter(auth,service);
  const call=async (path,method,body={},query={})=>{
    const route=router.stack.find(layer=>layer.route?.path===path&&layer.route.methods[method]).route.stack[0].handle;
    const out={code:200,headers:{},body:null,target:null,status(c){this.code=c;return this;},json(p){this.body=p;return this;},
      set(k,v){this.headers[k]=v;return this;},redirect(c,u){this.code=c;this.target=u;return this;}};
    await route({headers:{authorization:'Bearer fixture'},header:n=>n==='x-organization-id'?currentOrg:undefined,params:{connectionId},body,query},out);
    return out;
  };
  const start=async()=>new URL((await call('/:connectionId/google/oauth-url','post',{dataUseNotice:'google-workspace-data-use-v1',attemptId})).body.authorizationUrl).searchParams.get('state');
  const refusedConsent=await call('/:connectionId/google/oauth-url','post',{attemptId});
  assert.equal(refusedConsent.body.code,'GOOGLE_DATA_USE_NOTICE_REQUIRED');
  let state=await start();
  const denied=await call('/oauth/google/callback','get',{}, {state,error:'access_denied',error_description:'never-echo-provider-details'});
  assert.equal(denied.code,303);
  assert.equal(new URL(denied.target).pathname,'/workspace/settings/connections');
  assert.equal(new URL(denied.target).searchParams.get('connect_result'),'cancelled');
  assert.ok(!denied.target.includes('never-echo'));
  assert.equal(row.configuration.pending_google_oauth,undefined);
  assert.equal(exchange,0);
  state=await start();
  const staged=await call('/oauth/google/callback','get',{}, {state,code:'test-sensitive-authorization-code'});
  const target=new URL(staged.target);
  assert.equal(staged.code,303);
  assert.equal(target.pathname,'/workspace/settings/connections');
  assert.deepEqual(Object.fromEntries(target.searchParams),{connect_result:'pending',connect_attempt:attemptId});
  assert.equal(staged.headers['Referrer-Policy'],'no-referrer');
  assert.ok(!JSON.stringify(row).includes('test-sensitive-authorization-code'));
  assert.equal(row.configuration.pending_google_oauth.phase,'RETURNED');
  assert.equal(exchange,0);
  caller=wrongActor;
  assert.equal((await call('/:connectionId/google/complete','post',{attemptId})).code,409);
  caller=actor; currentOrg=wrongOrg;
  assert.equal((await call('/:connectionId/google/complete','post',{attemptId})).code,404);
  currentOrg=org;
  assert.equal(exchange,0);
  const verified=await call('/:connectionId/google/complete','post',{attemptId});
  assert.equal(verified.code,200);
  assert.equal(verified.body.connected,true);
  assert.equal(row.configuration.google_data_use_consent.version,'google-workspace-data-use-v1');
  assert.equal(row.configuration.google_data_use_consent.actor_id,actor);
  assert.equal(verified.body.syncStatus,'DEGRADED');
  assert.equal(exchange,1);
  assert.equal(row.configuration.pending_google_oauth,undefined);
  const reread=await call('/:connectionId/google/complete','post',{attemptId});
  assert.equal(reread.body.connected,true);
  assert.equal(exchange,1);
  const invalid=await call('/oauth/google/callback','get',{}, {state:'local-looking-invalid',code:'do-not-echo'});
  assert.equal(new URL(invalid.target).searchParams.get('connect_result'),'retry');
  assert.ok(!invalid.target.includes('local-looking')&&!invalid.target.includes('do-not-echo'));

  const failedAttempt=id(23);
  const next = await call('/:connectionId/google/oauth-url','post',{dataUseNotice:'google-workspace-data-use-v1',attemptId:failedAttempt});
  const nextState = new URL(next.body.authorizationUrl).searchParams.get('state');
  await call('/oauth/google/callback','get',{}, {state:nextState,code:'test-sensitive-authorization-code'});
  rejectExchange=true;
  assert.equal((await call('/:connectionId/google/complete','post',{attemptId:failedAttempt})).body.code,'GOOGLE_RETURN_RETRY_REQUIRED');
  assert.equal(row.configuration.pending_google_oauth.phase,'RETRY_REQUIRED');
  assert.equal(row.configuration.last_google_oauth_failure.adapter_reason,'GOOGLE_REFRESH_TOKEN_REQUIRED');
  assert.equal((await call('/:connectionId/google/complete','post',{attemptId:failedAttempt})).body.code,'GOOGLE_RETURN_RETRY_REQUIRED');
  assert.equal(exchange,2);
  const configuredSheets=(out)=>out.body.integrations.find(x=>x.providerKey==='GOOGLE_WORKSPACE').capabilities.find(x=>x.key==='sheets_read').availability;
  const catalogue=await call('/catalogue','get');
  assert.equal(configuredSheets(catalogue),'AVAILABLE');
  assert.equal(catalogue.headers['Cache-Control'],'private, no-store');
  currentOrg=wrongOrg;
  assert.equal(configuredSheets(await call('/catalogue','get')),'PLANNED');
  const deniedPilot=await call('/:connectionId/google/oauth-url','post',{dataUseNotice:'google-workspace-data-use-v1',attemptId:id(25),capabilities:['sheets_read']});
  assert.equal(deniedPilot.body.code,'GOOGLE_CAPABILITIES_NOT_ENABLED');
  currentOrg=org;
  const sheetsAttempt=id(24);
  const sheetsStart = await call('/:connectionId/google/oauth-url','post',{dataUseNotice:'google-workspace-data-use-v1',attemptId:sheetsAttempt,capabilities:['sheets_read']});
  assert.equal(sheetsStart.code,200);
  const sheetsAuthURL = new URL(sheetsStart.body.authorizationUrl);
  assert.deepEqual(new Set(sheetsAuthURL.searchParams.get('scope').split(' ')),
    new Set(['openid','email','https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/spreadsheets.readonly']));
  const sheetsReturn = await call('/oauth/google/callback','get',{}, {state:sheetsAuthURL.searchParams.get('state'),error:'access_denied'});
  assert.equal(sheetsReturn.code,303);
  assert.deepEqual(Object.fromEntries(new URL(sheetsReturn.target).searchParams),
    {connect_result:'cancelled', connect_attempt:sheetsAttempt});
  assert.equal(exchange,2);
  const grant=async attempt=>{
    const started=await call('/:connectionId/google/oauth-url','post',{dataUseNotice:'google-workspace-data-use-v1',attemptId:attempt,capabilities:['gmail_read','sheets_read']});
    assert.equal(started.code,200);
    const url=new URL(started.body.authorizationUrl);
    assert.ok(!url.searchParams.get('scope').includes('drive'));
    await call('/oauth/google/callback','get',{}, {state:url.searchParams.get('state'),code:'test-sensitive-authorization-code'});
  };
  const oldCredential=row.credential_ciphertext;
  rejectExchange=false; grantedSheets=true; exchangedSubject='different-google-subject';
  await grant(id(28));
  assert.equal((await call('/:connectionId/google/complete','post',{attemptId:id(28)})).body.code,'GOOGLE_SHEETS_CONSENT_MISMATCH');
  assert.equal(row.credential_ciphertext,oldCredential);
  assert.equal(row.configuration.provider_identity.subject,'fixture-subject');
  exchangedSubject='fixture-subject';
  await grant(id(29));
  delete process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID;
  assert.equal((await call('/:connectionId/google/complete','post',{attemptId:id(29)})).body.code,'GOOGLE_SHEETS_NOT_ENABLED');
  assert.equal(exchange,3);
  process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID=org;
  const completed=await call('/:connectionId/google/complete','post',{attemptId:id(29)});
  assert.deepEqual(completed.body,{connected:true,syncStatus:'DEGRADED',sheetsRangeRequired:true});
  assert.equal(exchange,4);
  assert.equal(row.sync_status,'DEGRADED');
  assert.ok(row.configuration.granted_provider_scopes.includes('https://www.googleapis.com/auth/spreadsheets.readonly'));
  const downgrade = await call('/:connectionId/google/oauth-url','post',{});
  assert.equal(downgrade.body.code,'GOOGLE_CONNECTION_RELOAD_REQUIRED');
  // Calendar: offered only when switched on; adding it later keeps the account and everything already allowed.
  const CALENDAR='https://www.googleapis.com/auth/calendar.events.owned', SEND='https://www.googleapis.com/auth/gmail.send', READ='https://www.googleapis.com/auth/gmail.readonly', SHEETS='https://www.googleapis.com/auth/spreadsheets.readonly';
  const addCalendar=async(attempt,capabilities=['gmail_read','calendar'])=>{
    const started=await call('/:connectionId/google/oauth-url','post',{dataUseNotice:'google-workspace-data-use-v1',attemptId:attempt,capabilities});
    if(started.code!==200)return started;
    const url=new URL(started.body.authorizationUrl);
    await call('/oauth/google/callback','get',{}, {state:url.searchParams.get('state'),code:'test-sensitive-authorization-code'});
    return {...await call('/:connectionId/google/complete','post',{attemptId:attempt}),scopes:url.searchParams.get('scope').split(' ')};
  };
  const flags=['PLATFORM_GOOGLE_CALENDAR_ENABLED','PLATFORM_GMAIL_SEND_ENABLED'], priorFlags=flags.map(name=>process.env[name]);
  t.after(()=>flags.forEach((name,i)=>priorFlags[i]===undefined?delete process.env[name]:process.env[name]=priorFlags[i]));
  flags.forEach(name=>delete process.env[name]);
  assert.equal((await addCalendar(id(40))).body.code,'GOOGLE_CAPABILITIES_NOT_ENABLED');
  flags.forEach(name=>process.env[name]='true');
  grantedScopes=[READ,CALENDAR];
  assert.equal((await addCalendar(id(41))).body.code,'GOOGLE_CALENDAR_CONSENT_MISMATCH','Losing Sheets access is refused');
  grantedScopes=[READ,SHEETS];
  assert.equal((await addCalendar(id(42))).body.code,'GOOGLE_CALENDAR_CONSENT_MISMATCH','Calendar left unticked');
  grantedScopes=[READ,SHEETS,CALENDAR];
  const added=await addCalendar(id(43));
  assert.deepEqual([added.code,added.body.connected,added.scopes.includes(CALENDAR)],[200,true,true]);
  assert.ok(row.configuration.granted_provider_scopes.includes(CALENDAR));
  assert.ok(added.scopes.includes(SHEETS));
  // A Gmail send expansion must not repeatedly discard other permissions already granted
  // by the same verified account. Google reports actual scopes after consent.
  const unsupportedScope='https://www.googleapis.com/auth/drive.readonly';
  row.configuration.granted_provider_scopes=[READ,SHEETS,CALENDAR,unsupportedScope];
  const existingScopes=[...row.configuration.granted_provider_scopes];
  const existingCredential=row.credential_ciphertext;
  for (const [n,scopes] of [[46,[READ,SEND,SHEETS]],[47,[READ,SEND,CALENDAR]]]) {
    grantedScopes=scopes;
    const result=await addCalendar(id(n),['gmail_read','gmail_send']);
    assert.equal(result.body.code,'GMAIL_SEND_CONSENT_MISMATCH');
    assert.deepEqual(new Set(result.scopes),new Set(['openid','email',READ,SEND,SHEETS,CALENDAR]));
    assert.equal(row.credential_ciphertext,existingCredential);
    assert.deepEqual(row.configuration.granted_provider_scopes,existingScopes);
    assert.equal(row.configuration.gmail_send_authorized_subject,undefined);
    assert.equal(row.configuration.last_google_oauth_failure.code,'GMAIL_SEND_CONSENT_MISMATCH');
    const exchanges=exchange;
    const retry=await call('/:connectionId/google/complete','post',{attemptId:id(n)});
    assert.equal(retry.body.code,'GMAIL_SEND_CONSENT_MISMATCH');
    assert.equal(exchange,exchanges);
  }
  grantedScopes=[READ,SHEETS,SEND,CALENDAR];
  const send=await addCalendar(id(48),['gmail_read','gmail_send']);
  assert.equal(send.body.connected,true,JSON.stringify(send.body));
  assert.deepEqual(row.configuration.granted_provider_scopes,grantedScopes);
  assert.equal(row.configuration.gmail_send_authorized_subject,'fixture-subject');
  assert.equal(row.configuration.last_google_oauth_failure,undefined);
  // First sign-in asks for everything once. What the person leaves unticked stays off, and the rest still connects.
  const settled={...row};
  for(const [n,scopes,sends] of [[44,[READ,SEND,CALENDAR],true],[45,[READ],false]]){
    Object.assign(row,{configuration:{},credential_ciphertext:null,sync_status:'PENDING_AUTH'});
    grantedScopes=scopes;
    const first=await addCalendar(id(n),['gmail_read','gmail_send','calendar']);
    assert.equal(first.body.connected,true,JSON.stringify(first.body));
    assert.equal(row.configuration.gmail_send_authorized_subject,sends?'fixture-subject':undefined);
    assert.deepEqual(row.configuration.granted_provider_scopes,scopes);
  }
  Object.assign(row,settled); grantedScopes=null;
  let metaCalls=0;
  t.mock.method(globalThis,'fetch',async()=>{metaCalls++; return new Response('{}',{status:400});});
  const crossProvider = await call('/whatsapp/embedded-signup/callback','post',{state,code:'test-code',wabaId:'12345'});
  assert.equal(crossProvider.code,400);
  row.provider_key='WHATSAPP_BUSINESS';
  row.configuration={};
  const metaStart=await call('/:connectionId/whatsapp/embedded-signup','post');
  assert.equal(metaStart.code,200);
  const meta = {state:metaStart.body.state,code:'meta-code',wabaId:'12345'};
  caller=wrongActor;
  assert.equal((await call('/whatsapp/embedded-signup/callback','post',meta)).body.code,'WHATSAPP_RETURN_SCOPE_MISMATCH');
  caller=actor; currentOrg=wrongOrg;
  assert.equal((await call('/whatsapp/embedded-signup/callback','post',meta)).body.code,'WHATSAPP_RETURN_SCOPE_MISMATCH');
  assert.equal(metaCalls,0);
  currentOrg=org;
  assert.equal((await call('/whatsapp/embedded-signup/callback','post',meta)).body.code,'WHATSAPP_META_CODE_EXCHANGE_FAILED');
  assert.equal(metaCalls,1);
  assert.equal((await call('/whatsapp/embedded-signup/callback','post',meta)).body.code,'WHATSAPP_EMBEDDED_SIGNUP_STATE_REPLAYED');
  assert.equal(metaCalls,1);
});


test('the manual Gmail sync route executes one Gmail-only bounded batch and reports competing work', async () => {
  const route = await readFile(new URL('../server/src/routes/integrationConnections.ts', import.meta.url), 'utf8');
  const start = route.indexOf("router.post('/:connectionId/sync'");
  const end = route.indexOf("router.put('/:connectionId/credentials'", start);
  const manual = route.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(manual, /resourceKey:'gmail_messages',pageSize:25,maxPagesPerResource:1/);
  assert.match(manual, /resourceKey:'google_sheets',maxPagesPerResource:1/);
  assert.match(manual, /GMAIL_SYNC_IN_PROGRESS.*status\(409\)/);
});
