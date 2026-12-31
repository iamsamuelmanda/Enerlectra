import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {makeDb} from './fixture.mjs';
import assert from 'node:assert/strict';
const db=await makeDb(),q=(s,p=[])=>db.query(s,p);
const uuid=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const org=uuid(1),run=uuid(2),step=uuid(3),staleRun=uuid(4),staleStep=uuid(5);
await q('insert into public.organizations values($1)',[org]);
async function add(r,s){
 await q("insert into public.agent_runs(id,organization_id,agent_key,objective) values($1,$2,'ellie','synthetic')",[r,org]);
 await q("insert into public.agent_steps(id,organization_id,agent_run_id,step_key,sequence_number,step_type) values($1,$2,$3,'safe',0,'TEST_SAFE')",[s,org,r]);
}
await add(run,step);
const calls=[],response=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
let expireStale=false;
const functions={
 claim_agent_wakeups:{args:['p_limit','p_lease_seconds','p_max_attempts'],rows:true},
 claim_agent_runs:{args:['p_limit','p_lease_seconds'],rows:true},
 cancel_agent_run_if_requested:{args:['p_run_id','p_lease_token']},
 claim_agent_steps:{args:['p_run_id','p_run_lease_token','p_limit','p_lease_seconds'],rows:true},
 start_agent_step:{args:['p_run_id','p_run_lease_token','p_step_id','p_step_lease_token']},
 renew_agent_run_lease:{args:['p_run_id','p_lease_token','p_extend_seconds']},
 renew_agent_step_lease:{args:['p_run_id','p_run_lease_token','p_step_id','p_step_lease_token','p_extend_seconds']},
 finish_agent_step:{args:['p_run_id','p_run_lease_token','p_step_id','p_step_lease_token','p_status','p_output','p_error_code','p_retry_after_seconds']},
 release_agent_run:{args:['p_run_id','p_lease_token','p_status','p_available_at','p_result','p_error_code']}
};
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'workers/runtime-migration/dist/agent-test.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:{SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_SERVICE_ROLE_KEY:'only-synthetic-fixture-key'},queueProducers:{WAKE:'ellie-proof'},queueConsumers:{'ellie-proof':{maxBatchSize:1,maxBatchTimeout:0.1,maxRetries:1}},outboundService:async(req)=>{
 const url=new URL(req.url);assert.equal(url.hostname,'synthetic-db.invalid');const method=url.pathname.split('/').pop();calls.push(method);
 if(method==='agent_steps'){const r=url.searchParams.get('agent_run_id').replace('eq.','');return response((await q('select status,available_at,lease_expires_at from public.agent_steps where organization_id=$1 and agent_run_id=$2',[org,r])).rows);}
 const f=functions[method];if(!f)throw Error('unexpected RPC '+method);
 const b=await req.json();
 // Deliberately terminate lease before heartbeat. Explicit effect-boundary
 // renewal must reject the stale owner, even though cancel RPC said false.
 if(method==='renew_agent_run_lease'&&b.p_run_id===staleRun&&expireStale){expireStale=false;await q("update public.agent_runs set lease_expires_at=now()-interval '1 second' where id=$1",[staleRun]);}
 const args=f.args.map(k=>b[k]!=null&&typeof b[k]==='object'?JSON.stringify(b[k]):b[k]??null);
 const sql='select '+(f.rows?'* from ':'')+'public.'+method+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')'+(f.rows?'':' as value');
 const rows=(await q(sql,args)).rows;return response(f.rows?rows:rows[0].value);
}}));
const until=async predicate=>{for(let i=0;i<70;i++){if(await predicate())return;await new Promise(r=>setTimeout(r,100));}throw Error('timeout '+JSON.stringify(calls));};
const runStatus=async id=>(await q('select status from public.agent_runs where id=$1',[id])).rows[0].status;
try{
 await mf.ready;const queue=await mf.getQueueProducer('WAKE');
 // First delivery executes the safe synthetic step, second finalizes the run.
 await queue.send({version:1,kind:'agent-work'});
 await until(async()=>((await q('select status from public.agent_steps where id=$1',[step])).rows[0].status==='SUCCEEDED'));
 await queue.send({version:1,kind:'agent-work'});await until(async()=>await runStatus(run)==='SUCCEEDED');
 await queue.send({version:1,kind:'agent-work'});await until(()=>calls.filter(x=>x==='claim_agent_runs').length===3);
 assert.equal(calls.filter(x=>x==='finish_agent_step').length,1);
 console.log('PASS actual queue -> canonical run/step SQL -> exactly one synthetic step completion; duplicate wake harmless');
 await add(staleRun,staleStep);expireStale=true;await queue.send({version:1,kind:'agent-work'});
 await until(()=>!expireStale);
 await new Promise(r=>setTimeout(r,250));
 assert.equal(calls.filter(x=>x==='finish_agent_step').length,1);
 const staleState=(await q('select status,output from public.agent_steps where id=$1',[staleStep])).rows[0];
 assert.equal(staleState.status,'RUNNING');assert.equal(staleState.output,null);
 console.log('PASS stale owner blocked by explicit paired lease validation before synthetic handler effect');
 await q("update public.agent_steps set lease_expires_at=now()-interval '1 second' where id=$1",[staleStep]);
 await queue.send({version:1,kind:'agent-work'});await until(async()=>((await q('select status from public.agent_steps where id=$1',[staleStep])).rows[0].status==='SUCCEEDED'));
 await queue.send({version:1,kind:'agent-work'});await until(async()=>await runStatus(staleRun)==='SUCCEEDED');
 assert.equal(calls.filter(x=>x==='finish_agent_step').length,2);
 console.log('PASS expired stale run recovered and completed once');
}finally{await mf.dispose().catch(()=>{});await db.close();}
