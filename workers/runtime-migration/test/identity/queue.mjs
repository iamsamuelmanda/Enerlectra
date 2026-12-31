import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';import assert from 'node:assert/strict';
const db=new PGlite(),q=(s,p=[])=>db.query(s,p),id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
let n=0;const check=(name,ok)=>{assert.ok(ok,name);n++;console.log('PASS',name);};
const org=id(1),org2=id(2),conn=id(3),conn2=id(4),s1=id(5),s2=id(6),customer=id(7),other=id(8),hash='a'.repeat(64);
const reject=async(fn,code)=>{try{await fn();return false}catch(e){return e.message.includes(code)||e.code===code}};
try{
 await db.exec(`create role service_role;create role anon;create role authenticated;
 create table public.organizations(id uuid primary key);
 create table public.integration_connections(id uuid primary key,organization_id uuid,unique(organization_id,id));
 create table public.customers(id uuid primary key,organization_id uuid,email text,phone text);
 create table public.assets(id uuid primary key,organization_id uuid,serial_number text);
 create table public.sites(id uuid primary key,organization_id uuid,name text,address text);
 grant all on public.organizations,public.integration_connections,public.customers,public.assets,public.sites to service_role;`);
 for(const f of ['120_byoc_sync_identity_provenance','127_durable_integration_identity_resolution','130_extend_identity_matching_to_assets_sites','131_fence_identity_job_payloads'])await db.exec(await readFile(new URL('../../../../supabase/v2/migrations/'+f+'.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../../sql/identity_lease.sql',import.meta.url),'utf8'));
 for(const [o,c,s,p] of [[org,conn,s1,customer],[org2,conn2,s2,other]]){
 await q('insert into public.organizations values($1)',[o]);await q('insert into public.integration_connections values($1,$2)',[c,o]);
 await q('insert into public.customers(id,organization_id) values($1,$2)',[p,o]);
 await q("insert into public.integration_source_records(id,organization_id,connection_id,resource_key,external_record_id,entity_type,current_payload_hash,adapter_key,adapter_version,transformation_version) values($1,$2,$3,'customers','synthetic','CUSTOMER',$4,'a','1','1')",[s,o,c,hash]);}
 await db.exec('set role service_role');
 const claim=async()=>(await q('select * from public.claim_identity_jobs_fenced(null,1)')).rows;
 const old=async()=>(await q('select * from public.claim_integration_identity_resolution_jobs(null,1)')).rows;
 const [a,b]=(await Promise.all([claim(),claim()])).flat();const j=a.organization_id===org?a:b;
 check('concurrent jobs separate tenants',a.organization_id!==b.organization_id);
 check('active job cannot be reclaimed',(await claim()).length===0&&(await old()).length===0);
 const write=(j,action,value={},orgOverride=j.organization_id)=>q('select public.identity_job_write_fenced($1,$2,$3,$4,$5,$6,$7) ok',[j.id,orgOverride,j.source_record_id,j.source_payload_hash,j.lease_token,action,JSON.stringify(value)]);
 const prop={entityType:'CUSTOMER',canonicalEntityId:customer,method:'VERIFIED_EMAIL',confidence:.99,evidence:{}};
 check('wrong tenant blocked',await reject(()=>write(j,'PROPOSE',prop,org2),'IDENTITY_LEASE_LOST'));
 check('other tenant target blocked',await reject(()=>write(j,'PROPOSE',{...prop,canonicalEntityId:other}),'IDENTITY_TARGET_INVALID'));
 check('proposal saved',(await write(j,'PROPOSE',prop)).rows[0].ok);
 await q("update public.integration_identity_links set status='CONFIRMED' where organization_id=$1",[org]);
 check('human confirmation preserved after stale proposal',(await write(j,'PROPOSE',prop)).rows[0].ok&&(await q("select status from public.integration_identity_links where organization_id=$1",[org])).rows[0].status==='CONFIRMED');
 const payload={entityType:'CUSTOMER',conflictKey:'customer.email',conflictKind:'FIELD_VALUE_MISMATCH',canonicalEntityId:customer,sourceValue:{email:'a'},canonicalValue:{email:'b'},evidence:{}};
 await write(j,'CASE',payload);await write(j,'CASE',payload);
 check('case deduplicated',(await q('select count(*)::int n from public.integration_reconciliation_cases')).rows[0].n===1);
 await q("update public.integration_identity_resolution_jobs set lease_expires_at=now()-interval '1 second' where id=$1",[j.id]);
 check('legacy claim skips expired fenced job',(await old()).length===0);
 const recovered=(await claim())[0];check('expired lease recovered with new token',recovered.id===j.id&&recovered.lease_token!==j.lease_token);
 check('stale case denied',await reject(()=>write(j,'CASE',payload),'IDENTITY_LEASE_LOST'));
 check('stale completion denied',await reject(()=>write(j,'COMPLETE'),'IDENTITY_LEASE_LOST'));
 await q('update public.integration_source_records set current_payload_hash=$1 where id=$2',['b'.repeat(64),s1]);
 check('source update invalidates current lease',await reject(()=>write(recovered,'CASE',payload),'IDENTITY_LEASE_LOST'));
 const next=(await claim())[0];check('source update creates fresh claim',next.source_payload_hash==='b'.repeat(64)&&next.attempt_count===1);
 check('complete once',(await write(next,'COMPLETE')).rows[0].ok&&await reject(()=>write(next,'COMPLETE'),'IDENTITY_LEASE_LOST'));
 const fresh=id(9);
 await q("update public.customers set email='synthetic@example.invalid' where id=$1",[customer]);
 await q("insert into public.integration_source_records(id,organization_id,connection_id,resource_key,external_record_id,entity_type,current_payload_hash,current_normalized,adapter_key,adapter_version,transformation_version) values($1,$2,$3,'customers','fresh','CUSTOMER',$4,$5,'a','1','1')",[fresh,org,conn,hash,JSON.stringify({email:"synthetic@example.invalid"})]);
 const calls=[];let finalized=0;const response=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'workers/runtime-migration/dist/identity.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:{SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_SERVICE_ROLE_KEY:'only-synthetic-fixture-key',ENABLE_INTEGRATION_IDENTITY_WORKER:'true'},queueProducers:{WAKE:'identity-proof'},queueConsumers:{'identity-proof':{maxBatchSize:1,maxBatchTimeout:0.1,maxRetries:1}},outboundService:async(req)=>{
 const url=new URL(req.url);assert.equal(url.hostname,'synthetic-db.invalid');const path=url.pathname;calls.push(path);const tenant=url.searchParams.get('organization_id')?.slice(3);const source=url.searchParams.get('id')?.slice(3)??url.searchParams.get('source_record_id')?.slice(3);
 if(path.endsWith('/claim_identity_jobs_fenced')){const b=await req.json();return response((await q('select * from public.claim_identity_jobs_fenced($1,$2)',[b.p_organization_id,b.p_limit])).rows)}
 if(path.endsWith('/integration_source_records'))return response((await q('select id,entity_type,current_normalized,current_payload_hash,connection_id from public.integration_source_records where organization_id=$1 and id=$2',[tenant,source])).rows[0]);
 if(path.endsWith('/integration_identity_links'))return response((await q('select id,canonical_entity_type,canonical_entity_id,status,evidence from public.integration_identity_links where organization_id=$1 and source_record_id=$2',[tenant,source])).rows);
 if(path.endsWith('/find_customer_identity_candidates')){const b=await req.json();return response((await q('select * from public.find_customer_identity_candidates($1,$2,$3)',[b.p_organization_id,b.p_email,b.p_phone])).rows);}
 if(path.endsWith('/identity_job_write_fenced')){const b=await req.json();const out=(await q('select public.identity_job_write_fenced($1,$2,$3,$4,$5,$6,$7) result',[b.p_job_id,b.p_organization_id,b.p_source_record_id,b.p_payload_hash,b.p_lease_token,b.p_action,JSON.stringify(b.p_value)])).rows[0].result;if(b.p_action==='COMPLETE')finalized++;return response(out);}
 throw Error('unexpected '+path);
 }}));
 try{await mf.ready;const queue=await mf.getQueueProducer('WAKE');await queue.send({version:1,kind:'identity-job'});await queue.send({version:1,kind:'identity-job'});await queue.send({version:1,kind:'identity-job',organizationId:org2});
 for(let i=0;i<50;i++){if(finalized===1&&calls.filter(x=>x.endsWith('/claim_identity_jobs_fenced')).length===2)break;await new Promise(r=>setTimeout(r,100));}
 const links=(await q('select status,canonical_entity_id from public.integration_identity_links where source_record_id=$1',[fresh])).rows;
 check('actual Worker canonical matching proposes once, no auto confirm',finalized===1&&links.length===1&&links[0].status==='PROPOSED'&&links[0].canonical_entity_id===customer);
 check('forged wake does not call database',calls.filter(x=>x.endsWith('/claim_identity_jobs_fenced')).length===2);
 console.log('Outbound requests',calls.length,JSON.stringify(calls));
 }finally{await mf.dispose().catch(()=>{});}
 await db.exec('reset role;set role authenticated');check('browser role refused',await reject(()=>write(next,'COMPLETE'),'42501'));
 console.log('PASS',n);
}finally{await db.close()}
