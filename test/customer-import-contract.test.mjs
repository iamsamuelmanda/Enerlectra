import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const migration = await readFile(new URL('../supabase/v2/migrations/113_resumable_customer_import.sql', import.meta.url), 'utf8');
const route = await readFile(new URL('../server/src/routes/resources.ts', import.meta.url), 'utf8');
test('customer import is tenant-authorized, resumable and duplicate-aware', () => {
 assert.match(migration,/customer_import_records/); assert.match(migration,/pg_advisory_xact_lock/); assert.match(migration,/CUSTOMER_WRITE_PERMISSION_REQUIRED/); assert.match(migration,/DUPLICATE_SKIPPED/); assert.match(route,/customers\/import\/preview/); assert.match(route,/import_customer_record/);
});

import {createClient} from '@supabase/supabase-js';
import {countImportRows} from './helpers/customer-import-count.mjs';

test('customer import count keeps exact tenant scope and retries only a confirmed statement timeout once', async () => {
 const responses = [
  new Response(JSON.stringify({code:'57014',message:'canceling statement due to statement timeout'}),{status:500,headers:{'Content-Type':'application/json'}}),
  new Response(JSON.stringify([{id:'fixture'}]),{status:206,headers:{'Content-Type':'application/json','Content-Range':'0-0/3'}}),
 ];
 const requests = [];
 const admin = createClient('https://example.invalid','not-a-real-key',{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:async(url,options)=>{
  requests.push({url:new URL(url),method:options.method,prefer:new Headers(options.headers).get('prefer')});
  return responses.shift();
 }}});
 const waits=[];
 assert.equal(await countImportRows(admin,'test-org','work_items',async ms=>waits.push(ms)),3);
 assert.deepEqual(waits,[1500]);
 assert.equal(requests.length,2);
 for (const request of requests) {
  assert.equal(request.method,'GET');
  assert.equal(request.url.pathname,'/rest/v1/work_items');
  assert.equal(request.url.searchParams.get('organization_id'),'eq.test-org');
  assert.equal(request.url.searchParams.get('limit'),'1');
  assert.equal(request.prefer,'count=exact');
 }
});

test('customer import count never accepts a failed or missing count or retries a permission failure', async () => {
 for(const scenario of [
  {payload:{code:'42501',message:'permission denied'},status:403,attempts:1,expected:/42501/},
  {payload:{code:'57014',message:'canceling statement due to user request'},status:500,attempts:1,expected:/57014/},
  {payload:{code:'57014',message:'canceling statement due to statement timeout'},status:500,attempts:2,expected:/57014/},
  {payload:[],status:200,attempts:1,expected:/exact nonnegative integer/},
 ]){
  let calls=0;
  const admin=createClient('https://example.invalid','not-a-real-key',{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:async()=>{
   calls++;return new Response(JSON.stringify(scenario.payload),{status:scenario.status,headers:{'Content-Type':'application/json'}});
  }}});
  await assert.rejects(countImportRows(admin,'test-org','work_items',async()=>{}),scenario.expected);
  assert.equal(calls,scenario.attempts);
 }
});
