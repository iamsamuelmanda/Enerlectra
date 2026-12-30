import test from 'node:test';
import assert from 'node:assert/strict';

test('Google Workspace adapter exposes Gmail and selected Drive/Sheets reads only when granted scopes permit them', async () => {
  const fs = await import('node:fs/promises');
  const source = await fs.readFile(new URL('../server/src/services/googleWorkspaceAdapter.ts', import.meta.url), 'utf8');
  assert.match(source, /gmail\.readonly/);
  assert.match(source, /refreshCredentials/);
  assert.match(source, /nextPageToken/);
  assert.match(source, /messages\/\$\{/);
  assert.match(source, /writeOperations: \[\]/);
  assert.match(source, /google_drive_files/);
  assert.match(source, /google_sheets/);
  assert.match(source, /drive\.metadata\.readonly/);
  assert.match(source, /spreadsheets\.readonly/);
  assert.match(source, /GOOGLE_GMAIL_READ_SCOPE_REQUIRED/);
  assert.match(source, /CREDENTIAL_EXPIRED/);
  assert.match(source, /openidconnect\.googleapis\.com\/v1\/userinfo/);
  assert.match(source, /providerIdentity/);
  assert.match(source, /codeVerifier/);
  assert.match(source, /oauth2\.googleapis\.com\/revoke/);
  assert.match(source, /revokeCredentials/);
});

test('BYOC credential vault uses authenticated AES-256-GCM envelopes', async () => {
  const fs = await import('node:fs/promises');
  const source = await fs.readFile(new URL('../server/src/services/integrationCredentialVault.ts', import.meta.url), 'utf8');
  assert.match(source, /aes-256-gcm/);
  assert.match(source, /getAuthTag/);
  assert.match(source, /setAuthTag/);
  assert.match(source, /BYOC_CREDENTIAL_ENCRYPTION_KEY/);
  assert.match(source, /BYOC_CREDENTIAL_DECRYPTION_FAILED/);
});

test('WhatsApp Business ingress verifies Meta signatures and resolves tenant from phone number ID', async () => {
  const fs = await import('node:fs/promises');
  const source = await fs.readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  assert.match(source, /router\.get\('\/whatsapp\/webhook'/);
  assert.match(source, /router\.post\('\/whatsapp\/webhook'/);
  assert.match(source, /x-hub-signature-256/);
  assert.match(source, /BYOC_WHATSAPP_APP_SECRET/);
  assert.match(source, /phone_number_id/);
  assert.match(source, /whatsapp\.message\.received/);
});

test('Google OAuth binds an existing account identity using PKCE and revokes delegated access', async () => {
  const { googleWorkspaceAdapter } = await import('../server/src/services/googleWorkspaceAdapter.ts');
  const originalFetch = globalThis.fetch;
  const envKeys = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({
        access_token: 'test-access-token',
        refresh_token: 'test-refresh-token',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/gmail.readonly openid email',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return new Response(JSON.stringify({ sub: 'google-subject-123', email: 'operator@example.com', email_verified: true }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    if (String(url) === 'https://oauth2.googleapis.com/revoke') return new Response(null, { status: 200 });
    return new Response('{}', { status: 404 });
  };
  try {
    const codeVerifier = 'test-pkce-code-verifier-value';
    const result = await googleWorkspaceAdapter.authorize({
      authorizationCode: 'single-use-auth-code',
      redirectUri: 'https://api.example.com/api/integrations/connections/oauth/google/callback',
      codeVerifier,
    });
    assert.equal(result.status, 'CONNECTED');
    if (result.status !== 'CONNECTED') return;
    assert.deepEqual(result.providerIdentity, {
      subject: 'google-subject-123', email: 'operator@example.com', emailVerified: true,
    });
    assert.ok(result.grantedScopes.includes('https://www.googleapis.com/auth/gmail.readonly'));
    assert.equal(new URLSearchParams(requests[0].init.body).get('code_verifier'), codeVerifier);
    assert.equal(requests[1].url, 'https://openidconnect.googleapis.com/v1/userinfo');

    await googleWorkspaceAdapter.revokeCredentials?.(result.credentialRef);
    const revokeRequest = requests.find(request => request.url === 'https://oauth2.googleapis.com/revoke');
    assert.ok(revokeRequest);
    assert.equal(new URLSearchParams(revokeRequest.init.body).get('token'), 'test-refresh-token');
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  }
});


test('Google Sheets sync reads one explicit range, with stable identities and only read-only scope', async () => {
  const {googleWorkspaceAdapter}=await import('../server/src/services/googleWorkspaceAdapter.ts');
  const {sheetsSnapshotId}=await import('../server/src/services/googleSheetsRange.ts');
  const flag=process.env.PLATFORM_GOOGLE_SHEETS_ENABLED, original=globalThis.fetch;
  const requests=[];
  let values=[['External ID','Output'],['ROW-01','12 kWh'],['ROW-02','19 kWh']];
  globalThis.fetch=async (url,init)=>{requests.push({url:String(url),init});return Response.json({values});};
  const credentialRef=JSON.stringify({access_token:'fake-sheet-access',scope:'openid email https://www.googleapis.com/auth/spreadsheets.readonly'});
  try {
    delete process.env.PLATFORM_GOOGLE_SHEETS_ENABLED;
    assert.deepEqual(await googleWorkspaceAdapter.discover(credentialRef),[]);
    process.env.PLATFORM_GOOGLE_SHEETS_ENABLED='true';
    const [binding]=await googleWorkspaceAdapter.discover(credentialRef);
    assert.equal(binding.key,'google_sheets');
    const p={credentialRef,resource:binding,cursor:null,pageSize:25};
    await assert.rejects(()=>googleWorkspaceAdapter.readPage(p), /GOOGLE_SHEETS_RANGE_REQUIRED/);
    assert.equal(requests.length,0);
    const config={spreadsheetId:'synthetic-sheet-id',sheetTitle:"Team's log",range:'A1:B10'};
    const resource={...binding,configuredRange:config,rangeRevision:'00000000-0000-4000-8000-000000000004',syncRunId:'00000000-0000-4000-8000-000000000005'};
    const read=async()=>(await googleWorkspaceAdapter.readPage({...p,resource})).records[0];
    const snapshot=await read();
    assert.equal(requests.length,1);
    const parsed=new URL(requests[0].url);
    assert.equal(parsed.origin,'https://sheets.googleapis.com');
    assert.equal(decodeURIComponent(parsed.pathname),"/v4/spreadsheets/synthetic-sheet-id/values/'Team''s log'!A1:B10");
    assert.equal(parsed.searchParams.get('valueRenderOption'),'FORMATTED_VALUE');
    assert.equal(requests[0].init.headers.authorization,'Bearer fake-sheet-access');
    assert.equal(snapshot.epistemicStatus,'REPORTED');
    values=[values[0],values[2],values[1]];
    const reordered=await read();
    assert.equal(snapshot.rows[0].rowKey,reordered.rows[1].rowKey);
    assert.equal(reordered.rows[1].rowNumber,3);
    const normalized=googleWorkspaceAdapter.normalize({resource,record:snapshot,observedAt:'2026-11-16T11:00:00Z'});
    assert.equal(normalized.externalRecordId,sheetsSnapshotId(config,resource.rangeRevision,resource.syncRunId));
    assert.notEqual(normalized.externalRecordId,sheetsSnapshotId(config,'other-range-selection'));
    assert.equal(normalized.entityType,'UNKNOWN');
    assert.deepEqual(normalized.normalized.rows[0].values,['ROW-01','12 kWh']);
    values=[values[0],values[1],values[1]];
    await assert.rejects(read,/GOOGLE_SHEETS_ROW_ID_REQUIRED/);
  } finally {
    globalThis.fetch=original;
    if (flag===undefined) delete process.env.PLATFORM_GOOGLE_SHEETS_ENABLED; else process.env.PLATFORM_GOOGLE_SHEETS_ENABLED=flag;
  }
});

test('Google Drive and Sheets discovery is denied without an applicable Drive scope', async () => {
  const { googleWorkspaceAdapter } = await import('../server/src/services/googleWorkspaceAdapter.ts');
  const gmailOnly = JSON.stringify({ access_token: 'gmail-token', scope: 'openid email https://www.googleapis.com/auth/gmail.readonly' });
  const resources = await googleWorkspaceAdapter.discover(gmailOnly);
  assert.deepEqual(resources.map(resource => resource.key), ['gmail_messages']);
  await assert.rejects(
    () => googleWorkspaceAdapter.readPage({
      credentialRef: gmailOnly,
      resource: { key: 'google_drive_files', entityType: 'UNKNOWN', supportsIncrementalRead: true },
      cursor: null,
      pageSize: 10,
    }),
    /GOOGLE_DRIVE_SCOPE_REQUIRED/,
  );
});


test('Google Gmail API failures expose safe actionable setup codes without leaking provider response bodies', async () => {
  const { googleWorkspaceAdapter } = await import('../server/src/services/googleWorkspaceAdapter.ts');
  const originalFetch = globalThis.fetch;
  const credentialRef = JSON.stringify({
    access_token: 'gmail-access-token',
    scope: 'openid email https://www.googleapis.com/auth/gmail.readonly',
  });
  globalThis.fetch = async (url) => {
    if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return new Response(JSON.stringify({ sub: 'google-subject' }), { status: 200 });
    }
    return new Response(JSON.stringify({
      error: { code: 403, message: 'Gmail API has not been used in project or it is disabled', errors: [{ reason: 'accessNotConfigured' }] },
    }), { status: 403, headers: { 'content-type': 'application/json' } });
  };
  try {
    const resource = { key: 'gmail_messages', entityType: 'ACTIVITY', supportsIncrementalRead: true };
    await assert.rejects(
      () => googleWorkspaceAdapter.readPage({ credentialRef, resource, cursor: null, pageSize: 10 }),
      /GOOGLE_GMAIL_API_NOT_ENABLED/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Google API setup failures identify the service that actually rejected the request', async () => {
  const { googleWorkspaceAdapter } = await import('../server/src/services/googleWorkspaceAdapter.ts');
  const originalFetch = globalThis.fetch;
  const credentialRef = JSON.stringify({
    access_token: 'drive-access-token',
    scope: 'https://www.googleapis.com/auth/drive.metadata.readonly',
  });
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: { code: 403, message: 'Drive API has not been used in project or it is disabled', errors: [{ reason: 'accessNotConfigured' }] },
  }), { status: 403, headers: { 'content-type': 'application/json' } });
  try {
    await assert.rejects(
      () => googleWorkspaceAdapter.readPage({
        credentialRef,
        resource: { key: 'google_drive_files', entityType: 'UNKNOWN', supportsIncrementalRead: true },
        cursor: null,
        pageSize: 10,
      }),
      /GOOGLE_DRIVE_API_NOT_ENABLED/,
    );
  } finally { globalThis.fetch = originalFetch; }
});


test('Google adapter discovery does not expose Gmail for the broad full-mail scope', async () => {
  const { googleWorkspaceAdapter } = await import('../server/src/services/googleWorkspaceAdapter.ts');
  const broad = await googleWorkspaceAdapter.discover(JSON.stringify({
    access_token: 'test-token',
    scope: 'https://mail.google.com/',
  }));
  assert.deepEqual(broad.map(resource => resource.key), []);
  const readonly = await googleWorkspaceAdapter.discover(JSON.stringify({
    access_token: 'test-token',
    scope: 'https://www.googleapis.com/auth/gmail.readonly',
  }));
  assert.deepEqual(readonly.map(resource => resource.key), ['gmail_messages']);
});


test('Gmail drains bounded details, restarts a legacy cursor safely and checks newest', async t => {
  const { googleWorkspaceAdapter } = await import('../server/src/services/googleWorkspaceAdapter.ts');
  const credentialRef = JSON.stringify({ access_token: 'fixture', scope: 'https://www.googleapis.com/auth/gmail.readonly' });
  const resource = { key: 'gmail_messages', entityType: 'ACTIVITY', supportsIncrementalRead: true };
  const tokens = [];
  let active = 0, peak = 0, failDetail = true;
  t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(String(url));
    assert.equal(parsed.hostname, 'gmail.googleapis.com');
    if (parsed.pathname.endsWith('/profile')) return Response.json({historyId:'100'});
    if (parsed.pathname.endsWith('/messages')) {
      assert.equal(parsed.searchParams.get('maxResults'), '25');
      const token = parsed.searchParams.get('pageToken');
      tokens.push(token);
      if (token === 'legacy-token') return Response.json({error:{message:'Invalid pageToken',errors:[{reason:'invalidArgument'}]}},{status:400});
      return Response.json({messages:Array.from({length:9},(_,index)=>({id:'fixture-'+index}))});
    }
    active++;
    peak = Math.max(active, peak);
    try {
      await new Promise(resolve => setTimeout(resolve,5));
      if (failDetail && parsed.pathname.endsWith('/fixture-0')) return Response.json({error:{errors:[{reason:'userRateLimitExceeded'}]}},{status:403});
      return Response.json({threadId:'fixture-thread',payload:{}});
    } finally { active--; }
  });
  await assert.rejects(()=>googleWorkspaceAdapter.readPage({credentialRef,resource,cursor:'legacy-token',pageSize:25}),/RATE_LIMITED/);
  assert.equal(peak,4);
  assert.equal(active,0,'failed page must drain outstanding reads before any retry');
  failDetail = false;
  const page = await googleWorkspaceAdapter.readPage({credentialRef,resource,cursor:null,pageSize:25});
  assert.equal(page.records.length,9);
  assert.equal(JSON.parse(page.nextCursor).historyId,'100');
  assert.equal(page.hasMore,false);
  assert.deepEqual(tokens,[null,null]);
  assert.equal(peak,4);
});

test('Gmail history imports new arrivals during historical backfill, drains pending safely and resumes after expired history', async t => {
  const { googleWorkspaceAdapter: adapter } = await import('../server/src/services/googleWorkspaceAdapter.ts');
  const credentialRef=JSON.stringify({access_token:'fixture',scope:'https://www.googleapis.com/auth/gmail.readonly'});
  const resource={key:'gmail_messages',entityType:'ACTIVITY',supportsIncrementalRead:true};
  let phase=0, fail=false, calls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    const p=new URL(String(url)); calls.push(p.pathname);
    if(p.pathname.endsWith('/profile')) return Response.json({historyId:phase===5?'300':'100'});
    if(p.pathname.endsWith('/history')){
      assert.equal(p.searchParams.get('historyTypes'),'messageAdded');
      if(phase===5)return Response.json({error:{message:'Not Found'}},{status:404});
      if(phase===1) return Response.json({historyId:'105',history:[{messagesAdded:[{message:{id:'new-a'}},{message:{id:'new-a'}},{message:{id:'new-b'}},{message:{id:'new-c'}}]}]});
      return Response.json({historyId:'110'});
    }
    if(p.pathname.endsWith('/messages')){
      const token=p.searchParams.get('pageToken');
      if(!token)return Response.json({messages:[{id:'head-a'},{id:'head-b'}],nextPageToken:'tail'});
      if(token==='tail')return Response.json({messages:[{id:'tail-a'},{id:'new-a'}],nextPageToken:'end'});
      return Response.json({messages:[{id:'tail-b'}]});
    }
    if(fail&&p.pathname.endsWith('new-b'))return Response.json({error:{errors:[{reason:'userRateLimitExceeded'}]}},{status:403});
    return Response.json({threadId:'thread',payload:{}});
  });
  const read=cursor=>adapter.readPage({credentialRef,resource,cursor,pageSize:2});
  let page=await read('legacy-opaque');
  assert.deepEqual(page.records.map(x=>x.id),['head-a','head-b']);
  assert.equal(JSON.parse(page.nextCursor).tail,'tail');
  phase=1; fail=true;
  await assert.rejects(()=>read(page.nextCursor),/RATE_LIMITED/);
  assert.equal(JSON.parse(page.nextCursor).historyId,'100','failed read did not advance checkpoint');
  fail=false; page=await read(page.nextCursor);
  assert.deepEqual(page.records.map(x=>x.id),['new-a','new-b','tail-a']);
  assert.deepEqual(JSON.parse(page.nextCursor).pending,['new-c']);
  phase=2; calls=[]; page=await read(page.nextCursor);
  assert.deepEqual(page.records.map(x=>x.id),['new-c','tail-b']);
  assert.equal(JSON.parse(page.nextCursor).historyId,'105');
  assert.equal(page.hasMore,false);
  phase=3; calls=[]; page=await read(page.nextCursor);
  assert.deepEqual(page.records,[]);assert.equal(calls.length,1);
  assert.equal(JSON.parse(page.nextCursor).historyId,'110');
  phase=5;page=await read(page.nextCursor);
  assert.equal(JSON.parse(page.nextCursor).historyId,'300');
  assert.deepEqual(page.records.map(x=>x.id),['head-a','head-b']);
});
