import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {createCipheriv} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';import assert from 'node:assert/strict';
const db=new PGlite(),q=(s,p=[])=>db.query(s,p),id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
let n=0;const check=(name,ok)=>{assert.ok(ok,name);n++;console.log('PASS',name);};
const org=id(1),org2=id(2),conn=id(3),conn2=id(4);
const reject=async(fn,code)=>{try{await fn();return false}catch(e){return e.message.includes(code)||e.code===code}};
try{
 await db.exec(`create role service_role;create role anon;create role authenticated;create schema private;grant usage on schema private to service_role;
 create table public.actors(id uuid primary key);
 create table public.assets(id uuid primary key,organization_id uuid,manufacturer text,serial_number text,site_id uuid,unique(organization_id,id));
 create table public.integration_connections(id uuid primary key,organization_id uuid,provider_key text,status text,credential_ciphertext text,sync_status text,access_scopes jsonb,last_error_code text,last_sync_at timestamptz,updated_at timestamptz,unique(organization_id,id));
 create table public.monitoring_alerts(id uuid primary key,organization_id uuid,source_connection_id uuid,details jsonb,alert_code text,source_event_id text,status text,observed_at timestamptz,updated_at timestamptz,asset_id uuid,site_id uuid,last_actor_id uuid);
 grant all on public.assets,public.integration_connections,public.monitoring_alerts to service_role;`);
 await db.exec(await readFile(new URL('../../../../supabase/v2/migrations/291_equipment_connections.sql',import.meta.url),'utf8'));
 await db.exec(await readFile(new URL('../../sql/equipment_lease.sql',import.meta.url),'utf8'));
 for(const [c,o] of [[conn,org],[conn2,org2]])await q("insert into public.integration_connections values($1,$2,'VICTRON','ACTIVE','credential-old','HEALTHY','{\"read\":true}',null,null,now())",[c,o]);
 await db.exec('set role service_role');
 const claim=async()=>(await q("select * from public.claim_equipment_connections(array['VICTRON'],1,900)")).rows;
 const [a,b]=(await Promise.all([claim(),claim()])).flat();
 check('concurrent claims separate tenants',a.organization_id!==b.organization_id);
 check('active check not claimed twice',(await claim()).length===0);
 const l=a.connection_id===conn?a:b;
 const device=[{external_device_id:'synthetic-device',manufacturer:'Victron',model:'synthetic',serial_number:'SYNTHETIC',device_kind:'INVERTER',online:true,last_reported_at:new Date().toISOString()}];
 const save=(r,credential='credential-old',orgOverride=r.organization_id)=>(q('select public.save_equipment_devices_fenced($1,$2,$3,$4,$5) n',[orgOverride,r.connection_id,r.lease_token,credential,JSON.stringify(device)]));
 check('wrong tenant refused',await reject(()=>save(l,'credential-old',org2),'EQUIPMENT_CHECK_LEASE_LOST'));
 check('valid fence saves exact canonical device row',Number((await save(l)).rows[0].n)===1);
 await q("update public.equipment_connection_checks set lease_expires_at=now()-interval '1 second' where connection_id=$1",[conn]);
 const renewed=(await claim())[0];check('expired lease recoverable with new token',renewed.connection_id===conn&&renewed.lease_token!==l.lease_token);
 check('stale owner cannot update device',await reject(()=>save(l),'EQUIPMENT_CHECK_LEASE_LOST'));
 const d=(await q("select id from public.equipment_connection_devices where connection_id=$1",[conn])).rows[0].id;
 const t=new Date(Date.now()-1000).toISOString();
 await q("insert into public.monitoring_alerts(id,organization_id,source_connection_id,details,alert_code,source_event_id,status,observed_at) values($1,$2,$3,$4,'fault','event','OPEN',$5)",[id(9),org,conn,JSON.stringify({deviceId:d}),t]);
 const fault=(r,cred='credential-old')=>q("select public.record_connected_fault_fenced($1,$2,$3,$4,'synthetic-device','event','fault','test','HIGH',$5,null,'{}') result",[org,conn,r.lease_token,cred,new Date().toISOString()]);
 check('stale fault report rejected',await reject(()=>fault(l),'EQUIPMENT_CHECK_LEASE_LOST'));
 check('current lease updates canonical existing alert', (await fault(renewed)).rows[0].result.changed===true);
 check('credential refresh fenced', (await q("select public.refresh_equipment_credential_fenced($1,$2,$3,'credential-old','credential-new') ok",[org,conn,renewed.lease_token])).rows[0].ok===true);
 check('old credential cannot write after refresh',await reject(()=>save(renewed),'EQUIPMENT_SIGN_IN_CHANGED'));
 check('current refresh credential can save',Number((await save(renewed,'credential-new')).rows[0].n)===1);
 const close=(r,cred)=>q("select public.finish_equipment_check($1,$2,$3,null,now()+interval '1 hour',now(),true,false) ok",[conn,r.lease_token,cred]);
 check('stale finish and rotated credential cannot advance cursor',!(await close(l,'credential-old')).rows[0].ok&&!(await close(renewed,'credential-old')).rows[0].ok);
 check('valid current owner finishes once',(await close(renewed,'credential-new')).rows[0].ok===true&&!(await close(renewed,'credential-new')).rows[0].ok);
 const key=Buffer.alloc(32,7),iv=Buffer.alloc(12,8),enc=createCipheriv('aes-256-gcm',key,iv);
 const encrypted=Buffer.concat([enc.update(JSON.stringify({token:'synthetic-victron-token-123',userId:'1'}),'utf8'),enc.final()]);
 const cipher=['v1',iv.toString('base64url'),enc.getAuthTag().toString('base64url'),encrypted.toString('base64url')].join('.');
 const vc=id(20),vc2=id(21);
 for(const [c,o] of [[vc,org],[vc2,org2]])await q("insert into public.integration_connections values($1,$2,'VICTRON_VRM','ACTIVE',$3,'HEALTHY','{\"read\":true}',null,null,now())",[c,o,cipher]);
 // The first actual adapter fixture returns only device readings and no faults; existing-alert update is covered above.
 const calls=[];let finalized=0;const response=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'workers/runtime-migration/dist/equipment.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:{SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_SERVICE_ROLE_KEY:'only-synthetic-fixture-key',BYOC_CREDENTIAL_ENCRYPTION_KEY:key.toString('base64'),EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID:org},queueProducers:{WAKE:'equipment-proof'},queueConsumers:{'equipment-proof':{maxBatchSize:1,maxBatchTimeout:0.1,maxRetries:1}},outboundService:async(req)=>{
 const url=new URL(req.url);const path=url.pathname;calls.push(url.hostname+path);
 if(url.hostname==='vrmapi.victronenergy.com'){
 assert.equal(req.method,'GET');assert.equal(req.headers.get('x-authorization'),'Token synthetic-victron-token-123');
 if(path.endsWith('/users/1/installations'))return response({success:true,records:[{idSite:99,name:'Synthetic site'}]});
 if(path.endsWith('/installations/99/system-overview'))return response({success:true,records:{devices:[{name:'Inverter',instance:0,productName:'Synthetic inverter',serialNumber:'SYN-123'}]}});
 if(path.endsWith('/installations/99/alarm-log'))return response({success:true,records:[]});
 }
 assert.equal(url.hostname,'synthetic-db.invalid');const b=await req.json();
 if(path.endsWith('/claim_equipment_connections_fenced')){assert.equal(b.p_organization_id,org);return response((await q('select * from public.claim_equipment_connections_fenced($1,$2,$3,$4)',[b.p_provider_keys,b.p_limit,b.p_lease_seconds,b.p_organization_id])).rows);}
 if(path.endsWith('/save_equipment_devices_fenced')){assert.equal(b.p_connection_id,vc);return response((await q('select public.save_equipment_devices_fenced($1,$2,$3,$4,$5) result',[b.p_organization_id,b.p_connection_id,b.p_lease_token,b.p_credential_used,JSON.stringify(b.p_devices)])).rows[0].result);}
 if(path.endsWith('/finish_equipment_check')){const result=(await q('select public.finish_equipment_check($1,$2,$3,$4,$5,$6,$7,$8) result',[b.p_connection_id,b.p_lease_token,b.p_credential_used,b.p_error_code,b.p_next_check_at,b.p_faults_since,b.p_devices_checked,b.p_sign_in_ended])).rows[0].result;finalized++;return response(result);}
 throw Error('unexpected '+path);
 }}));
 try{await mf.ready;const queue=await mf.getQueueProducer('WAKE');await queue.send({version:1,kind:'equipment-check'});await queue.send({version:1,kind:'equipment-check'});await queue.send({version:1,kind:'equipment-check',organizationId:org2});
 for(let i=0;i<80;i++){if(finalized===1&&calls.filter(x=>x.endsWith('/claim_equipment_connections_fenced')).length===2)break;await new Promise(r=>setTimeout(r,100));}
 const actual=(await q('select external_device_id,serial_number from public.equipment_connection_devices where connection_id=$1',[vc])).rows;
 check('actual Victron read-only adapter saved one scoped device',finalized===1&&actual.length===1&&actual[0].serial_number==='SYN-123');
 check('other tenant and forged wake not read',calls.filter(x=>x.startsWith('vrmapi')).length===3&&(await q('select count(*)::int n from public.equipment_connection_devices where connection_id=$1',[vc2])).rows[0].n===0);
 console.log('Outbound requests',calls.length,JSON.stringify(calls));
 }finally{await mf.dispose().catch(()=>{});}
 await db.exec('reset role;set role authenticated');check('browser roles denied fenced RPC',await reject(()=>save(renewed,'credential-new'),'42501'));
 console.log('PASS',n);
}finally{await db.close()}
