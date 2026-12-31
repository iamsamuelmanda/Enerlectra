import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';import assert from 'node:assert/strict';
const db=new PGlite(),q=(s,p=[])=>db.query(s,p),id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
let n=0;const check=(name,ok)=>{assert.ok(ok,name);n++;console.log('PASS',name);};
const org=id(1),org2=id(2),account=id(3),customer=id(4),payment=id(5),actor=id(6);
const reject=async(fn,code)=>{try{await fn();return false}catch(e){return e.message.includes(code)||e.code===code}};
try{
 await db.exec(`create role service_role;create role anon;create role authenticated;create schema private;
 create table public.organizations(id uuid primary key,status text);
 create table public.paygo_payments(id uuid primary key,organization_id uuid,account_id uuid,amount numeric,currency text,received_at timestamptz,created_at timestamptz,recorded_by_actor_id uuid);
 create table public.paygo_accounts(id uuid primary key,organization_id uuid,account_number text,customer_id uuid,site_id uuid,asset_id uuid);
 create table public.customers(id uuid primary key,organization_id uuid,name text);
 create table public.paygo_tokens(id uuid primary key,organization_id uuid,payment_id uuid,delivery_status text,issued_by_actor_id uuid,token_hint text,delivered_via text);
 create table public.customer_support_cases(id uuid default gen_random_uuid() primary key,organization_id uuid,customer_id uuid,site_id uuid,asset_id uuid,category text,priority text,title text,details jsonb,status text,created_by uuid,owner_id uuid,due_at timestamptz,last_actor_id uuid,resolved_at timestamptz,updated_at timestamptz,outcome text,evidence jsonb default '[]');
 create table public.ellie_learning_runs(id uuid default gen_random_uuid() primary key,organization_id uuid,started_at timestamptz default now());
 -- Test-only stand-ins for expensive dependencies of 247; actual 247 orchestration used below.
 create function private.ellie_learn_for_organization(p_org uuid,p_trigger text) returns jsonb language plpgsql as $$begin insert into public.ellie_learning_runs(organization_id) values(p_org);return '{"learned":1}'::jsonb;end$$;
 create function private.ellie_pulse_watch(p_org uuid) returns jsonb language sql as $$select '[]'::jsonb$$;
 grant all on all tables in schema public to service_role;`);
 await db.exec(await readFile(new URL('../../../../supabase/v2/migrations/252_paygo_paid_no_token_watch.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../../sql/scheduler.sql',import.meta.url),'utf8'));
 await q("insert into public.organizations values($1,'ACTIVE'),($2,'ACTIVE')",[org,org2]);
 await q("insert into public.customers values($1,$2,'Synthetic')",[customer,org]);
 await q("insert into public.paygo_accounts values($1,$2,'TEST',$3,null,null)",[account,org,customer]);
 await q("insert into public.paygo_payments values($1,$2,$3,10,'ZMW',now()-interval '30 minutes',now(),$4)",[payment,org,account,actor]);
 await db.exec('set role service_role');
 const run=job=>q('select public.run_runtime_schedule($1,15,5) result',[job]).then(r=>r.rows[0].result);
 const [a,b]=await Promise.all([run('PAYGO_TOKEN_WATCH'),run('PAYGO_TOKEN_WATCH')]);
 check('duplicate scheduler wake creates only one real canonical case',[a,b].filter(x=>x.ran).length===1&&(await q('select count(*)::int n from public.customer_support_cases')).rows[0].n===1);
 check('legacy RPC stays compatible and creates no duplicate',(await q('select public.paygo_watch_unserved_payments(15) n')).rows[0].n===0);
 await q("insert into public.paygo_tokens values($1,$2,$3,'SENT',$4,'1234','SMS')",[id(7),org,payment,actor]);
 check('actual canonical token trigger resolves case',(await q('select status from public.customer_support_cases')).rows[0].status==='RESOLVED');
 const [l1,l2]=await Promise.all([run('ELLIE_OPERATIONAL_LEARNING'),run('ELLIE_OPERATIONAL_LEARNING')]);
 check('one scheduled learning dispatch, actual 247 loop on fixture dependencies',[l1,l2].filter(x=>x.ran).length===1&&(await q('select count(*)::int n from public.ellie_learning_runs')).rows[0].n===2);
 check('legacy learning skips recently processed tenants',(await q('select public.ellie_learn_from_operations(5) n')).rows[0].n.length===0);
 check('unknown job refused',await reject(()=>run('MARKET_SEND'),'SCHEDULE_JOB_INVALID'));
 await db.exec("reset role;update private.runtime_schedule set due_at=now()-interval '1 second';set role service_role");
 check('recovery after due time can run again without duplicate case',(await run('PAYGO_TOKEN_WATCH')).ran&&(await q('select count(*)::int n from public.customer_support_cases')).rows[0].n===1);
 await db.exec("reset role;update private.runtime_schedule set due_at=now()-interval '1 second';set role service_role");
 const calls=[];const completed=[];const started=performance.now();
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'workers/runtime-migration/dist/database-schedule.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:{SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_SERVICE_ROLE_KEY:'only-synthetic-fixture-key'},queueProducers:{WAKE:'scheduler-proof'},queueConsumers:{'scheduler-proof':{maxBatchSize:1,maxBatchTimeout:0.1,maxRetries:1}},outboundService:async(req)=>{
 const url=new URL(req.url);assert.equal(url.hostname,'synthetic-db.invalid');assert.ok(url.pathname.endsWith('/run_runtime_schedule'));const b=await req.json();calls.push(b.p_job);
 const r=(await q('select public.run_runtime_schedule($1,$2,$3) result',[b.p_job,b.p_minutes,b.p_limit])).rows[0].result;
 completed.push({job:b.p_job,result:r,elapsedMs:Math.round(performance.now()-started)});
 return new Response(JSON.stringify(r),{headers:{'content-type':'application/json'}});
 }}));
 try{await mf.ready;const queue=await mf.getQueueProducer('WAKE');await queue.send({version:1,kind:'database-schedule'});await queue.send({version:1,kind:'database-schedule'});await queue.send({version:1,kind:'database-schedule',job:'malicious'});
 for(let i=0;i<50;i++){if(completed.length===4)break;await new Promise(r=>setTimeout(r,100));}
 check('actual workerd duplicate wakes four RPCs total; no forged action',calls.length===4&&completed.length===4);
 check('each job due once under duplicate wakes',completed.filter(x=>x.result.ran).length===2);
 console.log('LOCAL wall elapsed (includes Worker startup/queue dispatch/database mock latency)',JSON.stringify(completed));
 }finally{await mf.dispose().catch(()=>{});}
 await db.exec('reset role;set role authenticated');check('browser role refused',await reject(()=>run('PAYGO_TOKEN_WATCH'),'42501'));
 console.log('PASS',n);
}finally{await db.close()}
