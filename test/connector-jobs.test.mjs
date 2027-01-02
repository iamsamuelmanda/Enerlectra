import test from 'node:test';
import assert from 'node:assert/strict';
import { connectorJobsFor, pluginState, withConnectorActionEvidence, CONNECTOR_PLUGINS, CONNECTOR_JOB_LIST } from '../server/src/services/connectorJobs.ts';

const byKey = (jobs, key) => jobs.find(job => job.key === key);
const tool = (job, key) => job.tools.find(item => item.key === key);

test('a company sees only the jobs its work areas need, each with a way that works with nothing connected', () => {
  const installer = connectorJobsFor({ enabledWorkAreas: ['CUSTOMER_SUPPORT', 'COLLECTIONS'], connections: [] });
  assert.deepEqual(installer.map(job => job.key), ['GET_PAID', 'MESSAGE_CUSTOMERS', 'EMAIL_AND_FILES'], 'Other apps shows only once one is connected');
  const paygo = connectorJobsFor({ enabledWorkAreas: ['PAYGO'], connections: [] });
  assert.ok(byKey(paygo, 'ISSUE_TOKENS'), 'PAYGo operators see the token job');
  for (const job of CONNECTOR_JOB_LIST) {
    assert.ok(job.freeWay.title && job.freeWay.how && job.example, job.key + ' explains the free way with an example');
    assert.doesNotMatch(job.freeWay.how + job.example, /API|webhook|callback|credential/i, 'Plain words only');
  }
});

test('tools say who pays and how hard setup is; operators never see planned tools', () => {
  for (const plugin of CONNECTOR_PLUGINS) {
    assert.ok(plugin.whoPays && plugin.adds, plugin.key);
    assert.ok(['ONE_TAP', 'WITH_HELP', 'TECHNICAL'].includes(plugin.setup));
    if (plugin.status === 'AVAILABLE') assert.ok(plugin.providerKey && plugin.steps.length, plugin.key + ' has steps and an account type');
    assert.doesNotMatch(plugin.adds + plugin.steps.join(' '), /API key|webhook|callback URL/i, 'Plain words only');
  }
  const jobs = connectorJobsFor({ enabledWorkAreas: ['PAYGO', 'MONITORING', 'SALES', 'COLLECTIONS'], connections: [], listedProviders: ['MCP_APP', 'PAWAPAY_MOBILE_MONEY'] });
  const tools = jobs.flatMap(job => job.tools);
  assert.ok(tools.every(item => item.status === 'AVAILABLE'), 'No "coming soon" tools on the page');
  assert.equal(byKey(jobs, 'TAX_INVOICES'), undefined, 'A job with nothing that works today is left out');
  assert.equal(byKey(jobs, 'EQUIPMENT_ALERTS').tools.length, 0, 'Equipment job keeps its free way, with no planned tools');
  assert.ok(!JSON.stringify(jobs).match(/Coming soon|approved invoicing system|Waiting for ZRA/i));
});

test('no Smart Invoice claim: Enerlectra does not say it is a certified invoicing system', () => {
  assert.equal(CONNECTOR_PLUGINS.find(p => p.key === 'zra-smart-invoice'), undefined);
  // DigiTax is the certified system. It is offered only where tax invoices are switched on, and never as our own certification.
  const off = connectorJobsFor({ enabledWorkAreas: ['SALES'], connections: [], listedProviders: ['MCP_APP'] });
  assert.ok(!JSON.stringify(off).includes('DigiTax'), 'Nothing to connect until it is switched on');
  const [job] = connectorJobsFor({ enabledWorkAreas: ['SALES'], connections: [], listedProviders: ['DIGITAX'] });
  assert.deepEqual(job.tools.map(tool => tool.key), ['digitax']); assert.match(job.tools[0].whoPays, /Your business pays DigiTax/);
  assert.doesNotMatch(JSON.stringify(job), /certified|approved invoicing/i);
});

test('each company sees its own state: not connected, setting up, testing, connected, working, needs attention', async () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const plugin = CONNECTOR_PLUGINS.find(p => p.key === 'africas-talking-sms');
  assert.deepEqual(pluginState(plugin, []), { state: 'NOT_CONNECTED', connectionId: null, lastWorkedAt: null });
  assert.equal(pluginState(plugin, [{ id: 'a', provider_key: 'AFRICAS_TALKING_SMS', status: 'ACTIVE', sync_status: 'PENDING_AUTH' }]).state, 'SETTING_UP');
  assert.equal(pluginState(plugin, [{ id: 'a', provider_key: 'AFRICAS_TALKING_SMS', status: 'ACTIVE', credential_ciphertext: 'x', configuration: { environment: 'sandbox' } }]).state, 'TESTING');
  assert.equal(pluginState(plugin, [{ id: 'b', provider_key: 'AFRICAS_TALKING_SMS', status: 'ACTIVE', credential_ciphertext: 'x', configuration: { environment: 'live' } }]).state, 'TESTING', 'A live account is not live until it passes its test');
  const { credentialFingerprint } = await import('../server/src/services/liveSending.ts');
  const passed = { id: 'b', provider_key: 'AFRICAS_TALKING_SMS', status: 'ACTIVE', credential_ciphertext: 'x', configuration: { environment: 'live', live_verification: { verified_at: '2026-12-20T09:00:00.000Z', credential_fingerprint: credentialFingerprint('x') } } };
  assert.deepEqual(pluginState(plugin, [passed], 0, now), { state: 'WORKING', connectionId: 'b', lastWorkedAt: '2026-12-20T09:00:00.000Z' }, 'A passed live test SMS is proof it works');
  assert.equal(pluginState(plugin, [{ ...passed, last_error_code: 'SMS_SEND_FAILED' }], 0, now).state, 'NEEDS_ATTENTION');
  const pawapay = CONNECTOR_PLUGINS.find(p => p.key === 'pawapay');
  assert.equal(pluginState(pawapay, [{ id: 'p', provider_key: 'PAWAPAY_MOBILE_MONEY', status: 'ACTIVE', credential_ciphertext: 'x', configuration: { environment: 'production', account_verified: false } }]).state, 'TESTING');
  assert.equal(pluginState(pawapay, [{ id: 'p', provider_key: 'PAWAPAY_MOBILE_MONEY', status: 'ACTIVE', credential_ciphertext: 'x', configuration: { environment: 'production', account_verified: true, verified_at: '2026-12-19T10:00:00Z' } }], 0, now).state, 'CONNECTED', 'Account verification does not prove a payment');
  assert.equal(pluginState(plugin, [{ id: 'c', provider_key: 'AFRICAS_TALKING_SMS', status: 'REVOKED', credential_ciphertext: 'x' }]).state, 'NOT_CONNECTED', 'Disconnected accounts do not count');
});

test('a DigiTax test business is only testing; a real one works once ZRA has given a receipt', () => {
  const plugin = CONNECTOR_PLUGINS.find(p => p.key === 'digitax'), now = Date.parse('2026-12-31T12:00:00Z');
  const row = (mode, extra = {}) => [{ id: 't', provider_key: 'DIGITAX', status: 'ACTIVE', credential_ciphertext: 'x', configuration: { mode }, ...extra }];
  assert.equal(pluginState(plugin, row('TEST'), 0, now).state, 'TESTING'); assert.equal(pluginState(plugin, row('LIVE'), 0, now).state, 'CONNECTED');
  assert.equal(pluginState(plugin, row('LIVE', { actionEvidence: { taxInvoiceAt: '2026-12-31T10:00:00Z' } }), 0, now).state, 'WORKING');
  assert.equal(pluginState(plugin, row('TEST', { last_error_code: 'TAX_KEY_REFUSED' }), 0, now).state, 'NEEDS_ATTENTION');
});

test('Connected is not Working until the job itself succeeded recently', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const whatsapp = CONNECTOR_PLUGINS.find(p => p.key === 'whatsapp-business');
  const row = { id: 'w', provider_key: 'WHATSAPP_BUSINESS', status: 'ACTIVE', credential_ciphertext: 'x', sync_status: 'HEALTHY', configuration: {} };
  assert.equal(pluginState(whatsapp, [row], 0, now).state, 'CONNECTED', 'Signed in, but no message yet');
  assert.equal(pluginState(whatsapp, [{ ...row, last_event_at: '2026-12-21T08:00:00Z' }], 0, now).state, 'CONNECTED', 'Generic events do not prove a message');
  const stale = pluginState(whatsapp, [{ ...row, actionEvidence: { whatsappMessageAt: '2026-10-01T08:00:00Z' } }], 0, now);
  assert.deepEqual([stale.state, stale.lastWorkedAt], ['CONNECTED', '2026-10-01T08:00:00.000Z'], 'Nothing for a month: connected, with the last date shown');
  assert.equal(pluginState(whatsapp, [{ ...row, actionEvidence: {whatsappMessageAt:'2026-12-21T08:00:00Z'} }], 0, now).state,'WORKING');
  assert.equal(pluginState(whatsapp, [{ ...row, actionEvidence: {whatsappMessageAt:'2027-01-01T08:00:00Z'} }], 0, now).state,'CONNECTED');
  const gmail = CONNECTOR_PLUGINS.find(p => p.key === 'gmail');
  const sheets = CONNECTOR_PLUGINS.find(p => p.key === 'google-sheets');
  const google = { id:'g',provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE',credential_ciphertext:'x',sync_status:'HEALTHY',access_scopes:{read:true},
    configuration:{granted_provider_scopes:['https://www.googleapis.com/auth/gmail.readonly']},last_sync_at:'2026-12-21T08:00:00Z' };
  assert.equal(pluginState(gmail,[google],0,now).state,'CONNECTED','Generic sync is not Gmail evidence');
  const gmailProof={...google,actionEvidence:{gmailReadAt:'2026-12-21T08:00:00Z'}};
  assert.equal(pluginState(gmail,[gmailProof],0,now).state,'WORKING');
  assert.equal(pluginState(sheets,[gmailProof],0,now).state,'SETTING_UP','Gmail cannot prove Sheets');
  const legacy={...google,configuration:{granted_provider_scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']}};
  assert.equal(pluginState(sheets,[legacy],0,now).state,'SETTING_UP','Legacy range scope is not a picker grant');
  const picker={...google,actionEvidence:{sheetsPickerAuthorized:true}};
  assert.equal(pluginState(sheets,[picker],0,now).state,'CONNECTED','Picker grant does not prove a spreadsheet opened');
  const sheetProof={...picker,actionEvidence:{sheetsPickerAuthorized:true,sheetsOpenedAt:'2026-12-21T08:00:00Z'}};
  assert.equal(pluginState(sheets,[sheetProof],0,now).state,'WORKING');
  assert.equal(pluginState(gmail,[{...legacy,actionEvidence:sheetProof.actionEvidence}],0,now).state,'SETTING_UP','Sheets cannot prove Gmail');
  const pawapay=CONNECTOR_PLUGINS.find(p=>p.key==='pawapay');
  const p={id:'p',provider_key:'PAWAPAY_MOBILE_MONEY',credential_ciphertext:'x',status:'ACTIVE',configuration:{environment:'production',account_verified:true,verified_at:'2026-12-20T00:00:00Z'}};
  assert.equal(pluginState(pawapay,[p],0,now).state,'CONNECTED');
  assert.equal(pluginState(pawapay,[{...p,actionEvidence:{paymentCompletedAt:'2026-12-21T08:00:00Z'}}],0,now).state,'WORKING');
  assert.equal(pluginState(pawapay,[{...p,configuration:{...p.configuration,environment:'sandbox'},actionEvidence:{paymentCompletedAt:'2026-12-21T08:00:00Z'}}],0,now).state,'TESTING');
});

test('a tool the platform does not offer yet is hidden, never shown as connectable', () => {
  const jobs = connectorJobsFor({ enabledWorkAreas: ['COLLECTIONS'], connections: [], listedProviders: ['GOOGLE_WORKSPACE', 'WHATSAPP_BUSINESS', 'AFRICAS_TALKING_SMS'] });
  assert.equal(tool(byKey(jobs, 'GET_PAID'), 'pawapay'), undefined, 'pawaPay hidden while it is not listed');
  assert.ok(tool(byKey(jobs, 'MESSAGE_CUSTOMERS'), 'whatsapp-business'));
});

test('developer setup is hidden from operators unless the business already uses it', () => {
  const listedProviders = ['MCP_APP', 'PHONE_SMS_GATEWAY', 'WHATSAPP_BUSINESS'];
  const fresh = connectorJobsFor({ enabledWorkAreas: ['CUSTOMER_SUPPORT'], connections: [], listedProviders });
  assert.equal(tool(byKey(fresh, 'MESSAGE_CUSTOMERS'), 'business-phone'), undefined, 'No GitHub phone app for a new business');
  assert.equal(byKey(fresh, 'OTHER_APPS'), undefined, 'No MCP address box for a new business');
  const using = connectorJobsFor({ enabledWorkAreas: ['CUSTOMER_SUPPORT'], listedProviders, connectedApps: 1,
    connections: [{ id: 's', provider_key: 'PHONE_SMS_GATEWAY', status: 'ACTIVE', sync_status: 'PENDING_AUTH' }] });
  assert.equal(tool(byKey(using, 'MESSAGE_CUSTOMERS'), 'business-phone').state, 'SETTING_UP', 'An existing setup can still be managed');
  assert.equal(tool(byKey(using, 'OTHER_APPS'), 'mcp-app').state, 'CONNECTED');
});

test('one connection is listed once, under its first job, with the other jobs it covers', () => {
  const jobs = connectorJobsFor({ enabledWorkAreas: ['PAYGO', 'COLLECTIONS', 'CUSTOMER_SUPPORT'], connections: [], listedProviders: ['PAWAPAY_MOBILE_MONEY', 'AFRICAS_TALKING_SMS'] });
  const all = jobs.flatMap(job => job.tools.map(t => t.key));
  assert.equal(new Set(all).size, all.length, 'No tool appears twice on the page');
  assert.ok(tool(byKey(jobs, 'GET_PAID'), 'pawapay'));
  assert.equal(tool(byKey(jobs, 'ISSUE_TOKENS'), 'pawapay'), undefined);
  assert.deepEqual(tool(byKey(jobs, 'GET_PAID'), 'pawapay').alsoFor, [], 'Payment does not imply token issuance');
  assert.deepEqual(tool(byKey(jobs, 'MESSAGE_CUSTOMERS'), 'africas-talking-sms').alsoFor, ['Get tokens to customers on time']);
});


test('Sheets is not offered when its capability is not released for the workspace', () => {
  const input={enabledWorkAreas:['STOCK','CUSTOMER_SUPPORT'],connections:[],listedProviders:['GOOGLE_WORKSPACE'],listedCapabilities:['GOOGLE_WORKSPACE:gmail_read']};
  const jobs=connectorJobsFor(input);
  assert.ok(jobs.flatMap(j=>j.tools).some(t=>t.key==='gmail'));
  assert.ok(!jobs.flatMap(j=>j.tools).some(t=>t.key==='google-sheets'));
  assert.ok(connectorJobsFor({...input,listedCapabilities:[...input.listedCapabilities,'GOOGLE_WORKSPACE:sheets_picker']}).flatMap(j=>j.tools).some(t=>t.key==='google-sheets'));
});


test('action evidence reads only the exact tenant and connection, not generic timestamps or pending collections', async () => {
  const calls=[];
  const fixtures={
    integration_sync_cursors:{last_successful_run_id:'run-gmail'},
    integration_sync_runs:{completed_at:'2026-12-21T08:00:00Z',status:'SUCCEEDED'},
    communication_messages:{occurred_at:'2026-12-21T09:00:00Z'},
    integration_mobile_money_collections:{completed_at:'2026-12-21T10:00:00Z'}
  };
  const db={from(table){ const filters=[];calls.push({table,filters});const builder={
    select(...args){filters.push(['select',...args]);return builder},
    eq(...args){filters.push(['eq',...args]);return builder},
    in(...args){filters.push(['in',...args]);return builder},
    not(...args){filters.push(['not',...args]);return builder},
    gte(...args){filters.push(['gte',...args]);return builder},
    order(...args){filters.push(['order',...args]);return builder},
    limit(...args){filters.push(['limit',...args]);return builder},
    async maybeSingle(){return {data:fixtures[table],error:null}}
  };return builder;}};
  const rows=[
    {id:'g',provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE'},
    {id:'w',provider_key:'WHATSAPP_BUSINESS',status:'ACTIVE'},
    {id:'p',provider_key:'PAWAPAY_MOBILE_MONEY',status:'ACTIVE',configuration:{environment:'production',account_verified:true,verified_at:'2026-12-20T00:00:00Z'}},
    {id:'sandbox',provider_key:'PAWAPAY_MOBILE_MONEY',status:'ACTIVE',configuration:{environment:'sandbox',account_verified:true,verified_at:'2026-12-20T00:00:00Z'}},
    {id:'revoked',provider_key:'WHATSAPP_BUSINESS',status:'REVOKED'}
  ];
  const proof=await withConnectorActionEvidence(db,'tenant-A',rows);
  assert.deepEqual(proof.map(r=>r.actionEvidence),[
    {gmailReadAt:'2026-12-21T08:00:00Z'}, {whatsappMessageAt:'2026-12-21T09:00:00Z'},
    {paymentCompletedAt:'2026-12-21T10:00:00Z'}, {}, {}
  ]);
  assert.equal(calls.length,4);
  for(const call of calls) {
    assert.ok(call.filters.some(f=>f[0]==='eq' && f[1]==='organization_id' && f[2]==='tenant-A'));
    assert.ok(call.filters.some(f=>f[0]==='eq' && f[1]==='connection_id' && ['g','w','p'].includes(f[2])));
    assert.doesNotMatch(String(call.filters[0][1]),/payload|text_body|phone|credential/);
  }
  assert.ok(calls.find(c=>c.table==='integration_sync_runs').filters.some(f=>f[1]==='id' && f[2]==='run-gmail'));
  assert.ok(calls.find(c=>c.table==='communication_messages').filters.some(f=>f[1]==='delivery_status' && !f[2].includes('FAILED')));
  assert.ok(calls.find(c=>c.table==='integration_mobile_money_collections').filters.some(f=>f[1]==='status' && f[2]==='successful'));
  fixtures.integration_sync_runs.status='FAILED';
  assert.deepEqual((await withConnectorActionEvidence(db,'tenant-A',[rows[0]]))[0].actionEvidence,{});
});

test('Gmail reading cannot report sending as working; sending must be enabled, authorized and proven',()=>{
 const plugin=CONNECTOR_PLUGINS.find(p=>p.key==='gmail-send');
 const row={id:'g',provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE',credential_ciphertext:'x',access_scopes:{read:true},configuration:{authorized_at:'2026-12-20T00:00:00Z'},actionEvidence:{gmailReadAt:'2026-12-21T08:00:00Z'}};
 const now=Date.parse('2026-12-21T12:00:00Z');
 assert.equal(pluginState(plugin,[row],0,now).state,'SETTING_UP');
 const authorized={...row,actionEvidence:{...row.actionEvidence,gmailSendAuthorized:true}};
 assert.equal(pluginState(plugin,[authorized],0,now).state,'CONNECTED');
 assert.equal(pluginState(plugin,[{...authorized,actionEvidence:{...authorized.actionEvidence,gmailSentAt:'2026-12-21T09:00:00Z'}}],0,now).state,'WORKING');
 assert.ok(!connectorJobsFor({enabledWorkAreas:[],connections:[authorized],listedCapabilities:['GOOGLE_WORKSPACE:gmail_read']}).flatMap(j=>j.tools).some(t=>t.key==='gmail-send'));
 assert.ok(connectorJobsFor({enabledWorkAreas:['CUSTOMER_SUPPORT'],connections:[authorized],listedCapabilities:['GOOGLE_WORKSPACE:gmail_read','GOOGLE_WORKSPACE:gmail_send']}).flatMap(j=>j.tools).some(t=>t.key==='gmail-send'));
});

test('native Gmail send and Calendar mutation evidence follows exact Google identity, not consent refresh or raw From display name', async () => {
  const {googleSubjectEvidence}=await import('../server/src/services/googleActionEvidence.ts');
  const {GOOGLE_CALENDAR_SCOPE}=await import('../server/src/services/googleCalendar.ts');
  const flags=['PLATFORM_GMAIL_SEND_ENABLED','PLATFORM_GOOGLE_CALENDAR_ENABLED'],previous=flags.map(name=>process.env[name]);
  flags.forEach(name=>process.env[name]='true');
  try{
    const configuration={provider_identity:{subject:'google-subject',email:'owner@example.test',email_verified:true},gmail_send_authorized_subject:'google-subject',granted_provider_scopes:['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send',GOOGLE_CALENDAR_SCOPE],authorized_at:'2026-12-28T00:00:00Z'};
    const hash=googleSubjectEvidence(configuration), row={id:'connection-A',provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE',credential_ciphertext:'fixture',access_scopes:{read:true},configuration};
    const native={organization_id:'tenant-A',connection_id:row.id,channel:'EMAIL',direction:'OUTBOUND',delivery_status:'SENT','provenance->>source':'GMAIL_NATIVE_SEND',provider_message_id:'provider-id'};
    const sent={...native,occurred_at:'2026-12-27T12:00:00Z','provenance->>gmail_sender_subject_hash':hash,sender:'Business Owner <owner@example.test>'};
    const legacy={...native,occurred_at:'2026-12-29T12:00:00Z','provenance->>gmail_sender_subject_hash':null,sender:'Business Owner <OWNER@example.test>'};
    const calendar={organization_id:'tenant-A',resource_type:'INTEGRATION_CONNECTION',resource_id:row.id,action:'GOOGLE_CALENDAR_ACTION_COMPLETED',outcome:'SUCCESS','metadata->>google_subject_hash':hash,occurred_at:'2026-12-27T13:00:00Z'};
    const data={communication_messages:[sent,legacy,{...sent,organization_id:'another-tenant',occurred_at:'2026-12-30T00:00:00Z'}, {...sent,connection_id:'another-connection',occurred_at:'2026-12-30T00:00:00Z'},{...sent,delivery_status:'UNKNOWN',occurred_at:'2026-12-30T00:00:00Z'}],audit_records:[calendar,{...calendar,outcome:'FAILED',occurred_at:'2026-12-30T00:00:00Z'},{...calendar,'metadata->>google_subject_hash':'another-subject',occurred_at:'2026-12-30T00:00:00Z'}]};
    const queries=[];
    const db={from(table){
      let rows=data[table]??[],limit=100;const q={
        select(columns){queries.push([table,columns]);return q},
        eq(key,value){rows=rows.filter(r=>r[key]===value);return q},
        is(key,value){rows=rows.filter(r=>(r[key]??null)===value);return q},
        not(key,operator,value){assert.equal(operator,'is');rows=rows.filter(r=>(r[key]??null)!==value);return q},
        gte(key,value){rows=rows.filter(r=>Date.parse(r[key])>=Date.parse(value));return q},
        order(key){rows=[...rows].sort((a,b)=>String(b[key]).localeCompare(String(a[key])));return q},
        limit(n){limit=n;return q},
        async maybeSingle(){return {data:rows[0]??null,error:null}},
        then(resolve){resolve({data:rows.slice(0,limit),error:null})}
      };return q;
    }};
    const now=Date.parse('2026-12-30T10:00:00Z'), gmail=CONNECTOR_PLUGINS.find(p=>p.key==='gmail-send'), cal=CONNECTOR_PLUGINS.find(p=>p.key==='google-calendar');
    const read=async()=> (await withConnectorActionEvidence(db,'tenant-A',[row]))[0];
    let proof=await read();
    assert.equal(proof.actionEvidence.gmailSentAt,sent.occurred_at);
    assert.equal(pluginState(gmail,[proof],0,now).state,'WORKING','subject-bound proof survives consent expansion');
    assert.equal(pluginState(cal,[proof],0,now).lastWorkedAt,'2026-12-27T13:00:00.000Z');
    assert.equal(pluginState(cal,[proof],0,now).state,'WORKING');
    data.communication_messages=data.communication_messages.filter(r=>r!==sent);
    proof=await read();assert.equal(proof.actionEvidence.gmailSentAt,legacy.occurred_at,'legacy proof normalizes header');
    row.configuration={...configuration,authorized_at:'2026-12-30T00:00:00Z',provider_identity:{...configuration.provider_identity,subject:'different-subject'},gmail_send_authorized_subject:'different-subject'};
    proof=await read();
    assert.equal(pluginState(gmail,[proof],0,now).state,'CONNECTED','old identity evidence cannot carry across account change');
    assert.equal(pluginState(cal,[proof],0,now).state,'CONNECTED');
    for(const [,columns] of queries)assert.doesNotMatch(columns,/text_body|raw_payload|metadata[^:]|credential_ciphertext/);
  }finally{flags.forEach((name,i)=>previous[i]===undefined?delete process.env[name]:process.env[name]=previous[i]);}
});
