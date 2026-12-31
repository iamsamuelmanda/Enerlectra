import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const db = new PGlite();
const org='10000000-0000-4000-8000-000000000001';
const event='10000000-0000-4000-8000-000000000002';
const q=(sql, params=[])=>db.query(sql,params);
let passed=0;
function check(name, condition) {assert.ok(condition,name);passed++;console.log('PASS',name);}
try {
 await db.exec('create role service_role; create role authenticated; create role anon; create table public.organizations(id uuid primary key);');
 for(const f of ['../../../../supabase/v2/migrations/067_connector_neutral_durable_integration_event_inbox.sql','../../../../supabase/v2/migrations/068_atomic_integration_event_worker_lifecycle.sql']) await db.exec(await readFile(new URL(f,import.meta.url),'utf8'));
 await q('insert into public.organizations values($1)',[org]);
 await db.exec('set role service_role');
 await q(`insert into public.integration_event_inbox(id,organization_id,connector_key,source_event_id,event_type,occurred_at) values($1,$2,'TEST','synthetic-1','TEST',now())`,[event,org]);
 const claim=async()=> (await q('select id,lease_token,attempt_count from public.claim_integration_events(1,60,2)')).rows;
 const old=(await claim())[0]; check('initial batch claims synthetic event',old?.id===event&&old.attempt_count===1);
 check('repeated queue wake cannot claim an active lease',(await claim()).length===0);
 const stale=await q('select public.acknowledge_integration_event($1,$2) as ok',[event,'10000000-0000-4000-8000-000000000099']);check('wrong lease cannot acknowledge',stale.rows[0].ok===false);
 await q("update public.integration_event_inbox set lease_expires_at=now()-interval '1 second' where id=$1",[event]);
 const renewed=(await claim())[0];check('expired lease recovered with new token',renewed?.id===event&&renewed.lease_token!==old.lease_token&&renewed.attempt_count===2);
 check('superseded worker cannot acknowledge',(await q('select public.acknowledge_integration_event($1,$2) as ok',[event,old.lease_token])).rows[0].ok===false);
 const retry=await q("select public.retry_integration_event($1,$2,'SYNTHETIC',1,2) as outcome",[event,renewed.lease_token]);check('attempt limit produces dead letter',retry.rows[0].outcome==='DEAD_LETTER');
 check('dead letters are not reclaimed',(await claim()).length===0);
 await db.exec('reset role; set role authenticated;');let refused=false;try{await q('select * from public.claim_integration_events(1,60,2)')}catch(e){refused=e.code==='42501'}check('authenticated user cannot execute claim',refused);
 console.log('PASS',passed,'/ 8');
} finally { await db.close(); }
