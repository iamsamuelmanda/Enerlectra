import test from 'node:test';
import assert from 'node:assert/strict';
import { initiateWhatsAppCoexistenceSync, recordWhatsAppCoexistenceSyncWebhook } from '../server/src/services/whatsappCoexistenceSync.ts';

function fakeDb() {
  const rows = new Map();
  const calls = [];
  return {
    calls, rows,
    async rpc(name, args) { calls.push(['rpc', name, args]); return { data: true, error: null }; },
    from(table) {
      return {
        insert(row) {
          const key = row.organization_id + ':' + row.connection_id + ':' + row.sync_type;
          if (rows.has(key)) return Promise.resolve({ error: { code: '23505' } });
          rows.set(key, { ...row }); calls.push(['insert', table, row]);
          return Promise.resolve({ error: null });
        },
        update(values) {
          return { eq(_a, org) { return { eq(_b, conn) { return { eq(_c, type) {
            const key = org + ':' + conn + ':' + type;
            rows.set(key, { ...rows.get(key), ...values }); calls.push(['update', table, key, values]);
            return Promise.resolve({ error: null });
          } }; } }; } };
        },
      };
    },
  };
}

test('initial Coexistence contact and history syncs are requested once and request IDs are retained', async () => {
  const db = fakeDb();
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ request_id: 'req-' + requests.length }), { status: 200 });
  };
  try {
    const input = { organizationId: 'org', connectionId: 'conn', phoneNumberId: '123456', accessToken: 'token', graphApiVersion: 'v24.0' };
    const first = await initiateWhatsAppCoexistenceSync(db, input);
    const second = await initiateWhatsAppCoexistenceSync(db, input);
    assert.deepEqual(first.map(x => x.status), ['ACCEPTED', 'ACCEPTED']);
    assert.deepEqual(second.map(x => x.status), ['ALREADY_REQUESTED', 'ALREADY_REQUESTED']);
    assert.equal(requests.length, 2);
    assert.equal(db.rows.get('org:conn:history').provider_request_id, 'req-2');
    assert.equal(db.rows.get('org:conn:smb_app_state_sync').provider_request_id, 'req-1');
  } finally { globalThis.fetch = originalFetch; }
});

test('Meta rejection is persisted and does not falsely report accepted sync', async () => {
  const db = fakeDb();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 135000 } }), { status: 400 });
  try {
    const result = await initiateWhatsAppCoexistenceSync(db, {
      organizationId: 'org', connectionId: 'conn', phoneNumberId: '123456', accessToken: 'token', graphApiVersion: 'v24.0',
    });
    assert.deepEqual(result.map(x => x.status), ['FAILED', 'FAILED']);
    assert.equal(db.rows.get('org:conn:history').status, 'FAILED');
    assert.match(db.rows.get('org:conn:history').error_code, /135000/);
  } finally { globalThis.fetch = originalFetch; }
});

test('expired onboarding window is recorded and Meta is not called',async()=>{
 const db=fakeDb(),original=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('unexpected');};
 try{const result=await initiateWhatsAppCoexistenceSync(db,{organizationId:'org',connectionId:'conn',phoneNumberId:'123456',accessToken:'token',graphApiVersion:'v24.0',onboardedAt:new Date(Date.now()-25*60*60*1000).toISOString()});assert.deepEqual(result.map(x=>x.errorCode),['WHATSAPP_SYNC_WINDOW_EXPIRED','WHATSAPP_SYNC_WINDOW_EXPIRED']);assert.equal(calls,0);assert.equal(db.rows.get('org:conn:history').status,'EXPIRED');}finally{globalThis.fetch=original;}
});
test('history phase 0 at 100 percent is not completion',async()=>{
 const db=fakeDb();await recordWhatsAppCoexistenceSyncWebhook(db,{organizationId:'org',connectionId:'conn',field:'history',value:{history:[{metadata:{phase:0,chunk_order:9,progress:100},threads:[]}]}});
 const rpc=db.calls.find(x=>x[0]==='rpc');assert.equal(rpc[2].p_phase,0);assert.equal(rpc[2].p_progress,'100');assert.equal(rpc[2].p_declined,false);
});
test('history final phase completion and declined history are distinguished',async()=>{
 const db=fakeDb();await recordWhatsAppCoexistenceSyncWebhook(db,{organizationId:'org',connectionId:'conn',field:'history',value:{history:[{metadata:{phase:2,chunk_order:3,progress:100},threads:[]}]}});
 await recordWhatsAppCoexistenceSyncWebhook(db,{organizationId:'org',connectionId:'conn',field:'history',value:{history:[{errors:[{code:2593109}]}]}});
 const calls=db.calls.filter(x=>x[0]==='rpc');assert.equal(calls[0][2].p_phase,2);assert.equal(calls[1][2].p_declined,true);
});

test('migration keeps history phase progress monotonic and preserves terminal sync states', async () => {
  const { readFile } = await import('node:fs/promises');
  const migration = await readFile(new URL('../supabase/v2/migrations/136_whatsapp_coexistence_sync_requests.sql', import.meta.url), 'utf8');
  assert.match(migration, /status in \('COMPLETED',\s*'DECLINED'\) then status/);
  assert.match(migration, /p_phase\s*>\s*last_phase/);
  assert.match(migration, /greatest\(last_progress::numeric,\s*p_progress::numeric\)/);
});
