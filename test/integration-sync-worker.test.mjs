// Run the selected-range contract from the existing integration-sync CI entry.
import './google-sheet-range-view.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncIntegrationConnection } from '../server/src/services/integrationSyncWorker.ts';
import { encryptConnectorCredentials } from '../server/src/services/integrationCredentialVault.ts';

function queryResult(data, error = null) {
  return { data, error, select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data, error }), single: async () => ({ data, error }), insert(value) { this.inserted = value; return this; }, update(value) { this.updated = value; return this; } };
}
test('sync worker persists a page while a scope update is pending for an existing credential', async () => {
  process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  const ciphertext = encryptConnectorCredentials({ access_token: 'test-token' });
  const calls = [];
  const db = {
    from(table) {
      const connection = { id: 'c1', organization_id: 'o1', provider_key: 'TEST', connector_key: 'test', status: 'ACTIVE', sync_status: 'PENDING_AUTH', configuration: {}, credential_ciphertext: ciphertext };
      const q = queryResult(table === 'integration_connections' ? connection : table === 'integration_sync_runs' ? { id: 'r1' } : null);
      q.select = () => q; q.eq = () => q;
      q.maybeSingle = async () => ({ data: table === 'integration_connections' ? connection : null, error: null });
      q.insert = value => { calls.push(['insert', table, value]); return q; };
      q.single = async () => ({ data: { id: 'r1' }, error: null });
      q.update = value => { calls.push(['update', table, value]); return q; };
      return q;
    },
    rpc: async (name, args) => { calls.push(['rpc', name, args]); return { data: { persisted: 1, cursorAdvanced: true }, error: null }; },
  };
  const adapter = {
    key: 'TEST', version: '1', authMode: 'CUSTOM',
    capabilities: { inboundWebhook: false, incrementalRead: true, writeOperations: [] },
    healthCheck: async () => ({ status: 'HEALTHY' }),
    discover: async () => [{ key: 'customers', entityType: 'CUSTOMER', supportsIncrementalRead: true }],
    readPage: async ({ cursor }) => ({ records: [{ id: 'x1', name: 'Amina' }], nextCursor: cursor ? null : 'cursor-1', watermark: null, hasMore: false }),
    normalize: ({ record }) => ({ resourceKey: 'customers', externalRecordId: record.id, entityType: 'CUSTOMER', raw: record, normalized: { name: record.name }, fieldProvenance: { name: { sourceField: 'name', observedAt: new Date().toISOString() } }, payloadHash: 'a'.repeat(64), transformationVersion: '1' }),
  };
  const result = await syncIntegrationConnection(db, 'c1', { TEST: adapter });
  assert.deepEqual(result, { runId: 'r1', recordsSeen: 1, pages: 1, status: 'SUCCEEDED' });
  const rpc = calls.find(call => call[0] === 'rpc');
  assert.equal(rpc[1], 'persist_integration_sync_page');
  assert.equal(rpc[2].p_next_cursor, 'cursor-1');
  assert.ok(calls.some(call => call[0] === 'update' && call[1] === 'integration_connections' && call[2].sync_status === 'HEALTHY'));
});

test('sync worker refuses to run while provider authorization is pending', async () => {
  const db = {
    from() {
      const q = queryResult({
        id: 'pending-1', organization_id: 'org-1', provider_key: 'GOOGLE_WORKSPACE',
        connector_key: 'google-pending', status: 'ACTIVE', sync_status: 'PENDING_AUTH',
        configuration: {}, credential_ciphertext: null,
      });
      return q;
    },
  };
  await assert.rejects(
    syncIntegrationConnection(db, 'pending-1', {}),
    /INTEGRATION_AUTHORIZATION_PENDING/,
  );
});

test('Google Sheets worker persists only a currently authorized account range through the evidence harness',async()=>{
 const {googleWorkspaceAdapter}=await import('../server/src/services/googleWorkspaceAdapter.ts');
 const {sheetsSnapshotId,succeededSheetsSelection}=await import('../server/src/services/googleSheetsRange.ts');
 const preview='00000000-0000-4000-8000-000000000010';
 const prevPreview=process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID;
 const prevFlag=process.env.PLATFORM_GOOGLE_SHEETS_ENABLED, prevKey=process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY, original=globalThis.fetch;
 process.env.PLATFORM_GOOGLE_SHEETS_ENABLED='false';
 process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID=preview;
 process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY=Buffer.alloc(32,7).toString('base64');
 const ciphertext=encryptConnectorCredentials({access_token:'sample',scope:'https://www.googleapis.com/auth/spreadsheets.readonly'});
 const config={spreadsheetId:'synthetic-sheet-id',sheetTitle:'Inventory',range:'A1:C12'};
 const revision='00000000-0000-4000-8000-000000000004';
 const row={id:'c1',organization_id:preview,provider_key:'GOOGLE_WORKSPACE',connector_key:'google',status:'ACTIVE',sync_status:'HEALTHY',updated_at:'2026-11-16T12:00:00Z',access_scopes:{read:true},
   configuration:{provider_identity:{subject:'account-a'},google_sheets_range_subject:'account-a',google_sheets_range_revision:revision,google_sheets_range:config},credential_ciphertext:ciphertext};
 const calls=[];
 const runId='00000000-0000-4000-8000-000000000005';
 const failedRunId='00000000-0000-4000-8000-000000000006';
 const persisted=new Map();
 let failPublish=false;
 const db={from(table){
   const q=queryResult(table==='integration_connections'?row:table==='integration_sync_runs'?{id:failPublish?failedRunId:runId}:null);
   const update=q.update;
   q.update=function(value){
     if(table==='integration_connections' && value.configuration){
       if(failPublish)q.maybeSingle=async()=>({data:null,error:null});
       else row.configuration=value.configuration;
     }
     return update.call(q,value);
   };
   return q;
 },rpc:async(name,data)=>{
   calls.push([name,data]);for(const r of data.p_records)persisted.set(r.externalRecordId,r.normalized);return {data:1,error:null};
 }};
 globalThis.fetch=async url=>{
   const target=new URL(String(url));
   if(target.hostname==='openidconnect.googleapis.com') return Response.json({sub:'account-a'});
   assert.equal(target.hostname,'sheets.googleapis.com');
   return Response.json({values:[['Stock ID','Quantity','Note'],['UNIT-1',failPublish?'99':'3','Sample inventory']]});
 };
 try {
   assert.equal((await syncIntegrationConnection(db,'c1',{GOOGLE_WORKSPACE:googleWorkspaceAdapter})).recordsSeen,0);
   // Even if the provider returns a broader legacy grant, this explicit Sheets read reaches only the Sheets endpoint.
   row.credential_ciphertext=encryptConnectorCredentials({access_token:'sample',
     scope:'https://www.googleapis.com/auth/spreadsheets.readonly https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.readonly'});
   const result=await syncIntegrationConnection(db,'c1',{GOOGLE_WORKSPACE:googleWorkspaceAdapter},{resourceKey:'google_sheets'});
   assert.deepEqual(result,{runId,recordsSeen:1,pages:1,status:'SUCCEEDED'});
   const [name,payload]=calls[0];
   assert.equal(name,'persist_integration_sync_page');
   assert.equal(payload.p_organization_id,preview);
   assert.equal(payload.p_connection_id,'c1');
   assert.equal(payload.p_resource_key,'google_sheets');
   assert.equal(payload.p_records[0].externalRecordId,sheetsSnapshotId(config,revision,runId));
   assert.equal(payload.p_records[0].normalized.epistemicStatus,'REPORTED');
   assert.equal(payload.p_records[0].normalized.rows[0].values[0],'UNIT-1');
   failPublish=true;
   await assert.rejects(()=>syncIntegrationConnection(db,'c1',{GOOGLE_WORKSPACE:googleWorkspaceAdapter},{resourceKey:'google_sheets'}),/GOOGLE_SHEETS_RANGE_CHANGED/);
   assert.equal(persisted.get(sheetsSnapshotId(config,revision,failedRunId)).rows[0].values[1],'99');
   const visible=succeededSheetsSelection(row.configuration);
   assert.equal(visible.runId,runId);
   assert.equal(persisted.get(sheetsSnapshotId(visible.config,visible.revision,visible.runId)).rows[0].values[1],'3');
   row.configuration.provider_identity={subject:'account-b'};
   await assert.rejects(()=>syncIntegrationConnection(db,'c1',{GOOGLE_WORKSPACE:googleWorkspaceAdapter},{resourceKey:'google_sheets'}),/GOOGLE_SHEETS_RANGE_NOT_AUTHORIZED/);
   assert.equal(calls.length,2);
   row.organization_id='00000000-0000-4000-8000-000000000011';
   await assert.rejects(()=>syncIntegrationConnection(db,'c1',{GOOGLE_WORKSPACE:googleWorkspaceAdapter},{resourceKey:'google_sheets'}),/GOOGLE_SHEETS_NOT_ENABLED/);
   assert.equal(calls.length,2);
 } finally {
   globalThis.fetch=original;
   if(prevPreview===undefined)delete process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID;else process.env.PLATFORM_GOOGLE_SHEETS_PREVIEW_ORGANIZATION_ID=prevPreview;
   if(prevFlag===undefined)delete process.env.PLATFORM_GOOGLE_SHEETS_ENABLED;else process.env.PLATFORM_GOOGLE_SHEETS_ENABLED=prevFlag;
   if(prevKey===undefined)delete process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;else process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY=prevKey;
 }
});

test('bounded Gmail import commits 25 messages and its continuation without failing or reading Drive', async () => {
  process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  const row = { id: 'c1', organization_id: 'o1', provider_key: 'GOOGLE_WORKSPACE',
    connector_key: 'google', status: 'ACTIVE', sync_status: 'CONNECTED', configuration: {},
    credential_ciphertext: encryptConnectorCredentials({ access_token: 'fixture-only' }) };
  const updates = [];
  const pages = [];
  let cursor = null;
  let persistError = false;
  const db = {
    from(table) {
      const q = queryResult(table === 'integration_connections' ? row
        : table === 'integration_sync_cursors' ? { cursor_value: cursor } : { id: 'r1' });
      q.update = value => { updates.push([table, value]); return q; };
      return q;
    },
    async rpc(name, input) {
      assert.equal(name, 'persist_integration_sync_page');
      if (persistError) return { error: new Error('fixture write rejected') };
      pages.push(input);
      cursor = input.p_next_cursor;
      return { data: true, error: null };
    },
  };
  const reads = [];
  let signalFirstRead, resumeRead;
  const firstStarted = new Promise(resolve => { signalFirstRead = resolve; });
  const firstHold = new Promise(resolve => { resumeRead = resolve; });
  let fresh = false;
  let providerError;
  const adapter = {
    key: 'google', version: '1',
    healthCheck: async () => ({ status: 'HEALTHY' }),
    discover: async () => ['gmail_messages','google_drive_files','google_sheets'].map(key => ({ key })),
    async readPage({ resource, cursor: from, pageSize }) {
      reads.push([resource.key, from, pageSize]);
      if (reads.length === 1) { signalFirstRead(); await firstHold; }
      if (providerError) throw providerError;
      if (fresh && !from) return { records: [{id:'newly-arrived'}], hasMore:false, nextCursor:null, watermark:null };
      const records = Array.from({ length: from ? 3 : 25 }, (_, i) => ({ id: `${from ?? 'first'}-${i}` }));
      return { records, hasMore: !from, nextCursor: from ? null : 'page-2', watermark: null };
    },
    normalize: ({ record }) => ({ externalRecordId: record.id, entityType: 'ACTIVITY', normalized: record, fieldProvenance: {}, transformationVersion: '1' }),
  };
  const options = { resourceKey: 'gmail_messages', pageSize: 25, maxPagesPerResource: 1 };
  const firstCall = syncIntegrationConnection(db, 'c1', { GOOGLE_WORKSPACE: adapter }, options);
  await firstStarted;
  await assert.rejects(() => syncIntegrationConnection(db, 'c1', { GOOGLE_WORKSPACE: adapter }, options), /GMAIL_SYNC_IN_PROGRESS/);
  resumeRead();
  const first = await firstCall;
  assert.deepEqual(first, { runId: 'r1', recordsSeen: 25, pages: 1, status: 'PARTIAL', moreAvailable: true });
  assert.deepEqual(reads, [['gmail_messages', null, 25]]);
  assert.equal(pages[0].p_records.length, 25);
  assert.equal(pages[0].p_next_cursor, 'page-2');
  assert.ok(updates.some(([table, value]) => table === 'integration_sync_runs' && value.status === 'PARTIAL' && value.error_code === null));
  assert.ok(updates.some(([table, value]) => table === 'integration_connections' && value.sync_status === 'HEALTHY' && value.last_sync_at));
  const second = await syncIntegrationConnection(db, 'c1', { GOOGLE_WORKSPACE: adapter }, options);
  assert.equal(second.recordsSeen, 3);
  assert.equal(second.status, 'SUCCEEDED');
  assert.deepEqual(reads[1], ['gmail_messages', 'page-2', 25]);
  assert.equal(cursor, null);
  fresh = true;
  const refresh = await syncIntegrationConnection(db, 'c1', { GOOGLE_WORKSPACE: adapter }, options);
  assert.equal(refresh.status, 'SUCCEEDED');
  assert.deepEqual(reads[2], ['gmail_messages', null, 25]);
  assert.equal(pages[2].p_records[0].externalRecordId, 'newly-arrived');
  fresh = false;
  providerError = new Error('GOOGLE_ACCESS_BLOCKED_BY_ADMIN');
  await assert.rejects(() => syncIntegrationConnection(db, 'c1', { GOOGLE_WORKSPACE: adapter }, options), /GOOGLE_ACCESS_BLOCKED_BY_ADMIN/);
  assert.equal(pages.length, 3);
  assert.equal(updates.at(-1)[1].sync_status, 'DEGRADED');
  assert.ok(!('last_sync_at' in updates.at(-1)[1]));
  providerError = undefined;

  persistError = true;
  await assert.rejects(() => syncIntegrationConnection(db, 'c1', { GOOGLE_WORKSPACE: adapter }, options), /INTEGRATION_SYNC_PAGE_PERSIST_FAILED/);
  persistError = false;
  await assert.rejects(() => syncIntegrationConnection(db, 'c1', { GOOGLE_WORKSPACE: adapter }, { pageSize: 25, maxPagesPerResource: 1 }), /CONNECTOR_SYNC_PAGE_BUDGET_EXCEEDED/);
});

test('Gmail scheduler rotates accounts, honors grants, slows idle or failed accounts, and skips expired credentials', async () => {
  const {createGmailSyncCycle}=await import('../server/src/services/gmailSyncScheduler.ts');
  const rows=Array.from({length:7},(_,index)=>({id:String(index+1),last_sync_at:null,last_error_code:index===4?'CREDENTIAL_REVOKED':null}));
  let now=1000000;
  const attempted=[], errors=[];
  const db={from(table){
    assert.equal(table,'integration_connections');
    let after='';
    const q={select(columns){assert.equal(columns,'id,last_sync_at,last_error_code');return q;},
      eq(field,value){assert.ok([['provider_key','GOOGLE_WORKSPACE'],['status','ACTIVE'],['access_scopes->>read','true']].some(pair=>pair[0]===field&&pair[1]===value));return q;},
      contains(field,value){assert.equal(field,'configuration');assert.deepEqual(value,{granted_provider_scopes:['https://www.googleapis.com/auth/gmail.readonly']});return q;},
      not(field,operator,value){assert.deepEqual([field,operator,value],['credential_ciphertext','is',null]);return q;},
      order(field){assert.equal(field,'id');return q;},
      limit(limit){assert.equal(limit,5);return q;},
      gt(field,id){assert.equal(field,'id');after=id;return q;},
      then(resolve){resolve({data:rows.filter(row=>row.id>after).slice(0,5),error:null});}
    };return q;
  }};
  const sync=async (_db,id,_adapter,options)=>{
    attempted.push(id);
    assert.deepEqual(options,{resourceKey:'gmail_messages',pageSize:25,maxPagesPerResource:1,automatic:true});
    if(id==='2')throw new Error('PROVIDER_UNAVAILABLE');
    return {recordsSeen:id==='1'?1:0};
  };
  const cycle=createGmailSyncCycle(db,error=>errors.push(error.message),sync,()=>now);
  await cycle();assert.deepEqual(attempted,['1','2','3','4']);
  now+=60000;await cycle();assert.deepEqual(attempted,['1','2','3','4','6','7']);
  now+=60000;await cycle();assert.deepEqual(attempted,['1','2','3','4','6','7','1']);
  assert.deepEqual(errors,['PROVIDER_UNAVAILABLE']);
});
