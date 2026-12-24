import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE ?? '@electric-sql/pglite');
const db=await PGlite.create();
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const org=id(1),actor=id(2),auth=id(3),owner2=id(4),auth2=id(5),customer=id(10),source=id(20),connection=id(30),contact=id(40),message=id(50),caseId=id(60),otherCase=id(61),later=id(51);
const insert=async(table,row)=>{
 const k=Object.keys(row);
 await db.query(`insert into ${table} (${k.join(',')}) values (${k.map((_,i)=>'$'+(i+1)).join(',')})`,k.map(key=>row[key]));
};
const same=(table,row)=>insert(table,{organization_id:org,...row});
try{
 // Disposable database shaped like the real baseline. The actor helper is a
 // small fixture enforcing active membership and grant; real 204 is untouched.
 await db.exec(`
 create schema private;create schema auth;
 create role anon;create role authenticated;create role service_role;
 create table organizations(id uuid primary key,status text);
 create table private.agent_system_principals(principal_key text primary key,actor_id uuid not null);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('role',current_setting('request.jwt.claim.role',true))$$;
 create table actors(id uuid primary key,auth_user_id uuid,actor_type text,status text);
 create table memberships(id uuid,organization_id uuid,actor_id uuid,status text);
 create table membership_roles(membership_id uuid,role_id uuid);
 create table permissions(id uuid,key text);
 create table role_permissions(role_id uuid,permission_id uuid);
 create table integration_connections(organization_id uuid,id uuid,provider_key text,status text,access_scopes jsonb,credential_ciphertext text,unique(organization_id,id));
 create table integration_source_records(organization_id uuid,id uuid,connection_id uuid,resource_key text,external_record_id text,current_normalized jsonb,transformation_version text,unique(organization_id,id));
 create table communication_messages(organization_id uuid,id uuid,connection_id uuid,contact_id uuid,channel text,direction text,provider_message_id text,occurred_at timestamptz,provenance jsonb,unique(organization_id,id));
 create table communication_contacts(organization_id uuid,id uuid,connection_id uuid,channel text,customer_id uuid,verification_status text,verified_by_actor_id uuid,verified_at timestamptz);
 create table customer_support_cases(organization_id uuid,id uuid,customer_id uuid,owner_id uuid,status text,updated_at timestamptz,title text default 'Fixture Support case',unique(organization_id,id));
 create table organization_capabilities(organization_id uuid,capability_key text,status text);
 create table organization_policies(organization_id uuid,policy_key text,status text,value jsonb,effective_from timestamptz,effective_to timestamptz);
 create table events(organization_id uuid,id uuid,event_type text,source text,source_observation_id uuid,provenance jsonb);
 create table observations(organization_id uuid,id uuid,source text,observation_type text,provenance jsonb);
 create table connected_activity_occurrences(organization_id uuid,id uuid,connection_id uuid,source_table text,source_record_id uuid,provider_key text,activity_type text,created_at timestamptz not null default clock_timestamp());
 `);
 const helper=await readFile(new URL('../../../supabase/v2/migrations/204_native_customer_atomic_execution.sql',import.meta.url),'utf8');
 await db.exec(helper.slice(helper.indexOf('create or replace function private.assert_native_customer_actor'),helper.indexOf('create or replace function public.execute_ellie_create_customer')));
 const writer=(await readFile(new URL('../../../supabase/v2/migrations/217_native_support_evidence_review.sql',import.meta.url),'utf8'));
 await db.exec(writer.slice(writer.indexOf('create table private.support_case_evidence_links'),writer.indexOf('-- A single-use private row')));
 await db.exec(await readFile(new URL('../../../supabase/v2/migrations/231_gmail_support_followup_routing.sql',import.meta.url),'utf8'));
 await insert('organizations',{id:org,status:'ACTIVE'});
 const seedDate='2025-01-01Z',thread='gmail-fixture-thread',type='COMMUNICATION_MESSAGE_RECEIVED';
 const permissions=['action.create','customer.read','customer.write','communication.read','event.read','work.execute'];
 const role=id(101);
 for(const [i,key] of permissions.entries()){
  await insert('permissions',{id:id(110+i),key});
  await insert('role_permissions',{role_id:role,permission_id:id(110+i)});
 }
 for(const [i,[aid,uid]] of [[actor,auth],[owner2,auth2]].entries()){
  await insert('actors',{id:aid,auth_user_id:uid,actor_type:'HUMAN',status:'ACTIVE'});
  await same('memberships',{id:id(130+i),actor_id:aid,status:'ACTIVE'});
  await insert('membership_roles',{membership_id:id(130+i),role_id:role});
 }
 await same('organization_capabilities',{capability_key:'CUSTOMER_SUPPORT',status:'ENABLED'});
 await same('organization_policies',{policy_key:'support_evidence_attachment_enabled',status:'ACTIVE',value:true,effective_from:seedDate});
 await same('integration_connections',{id:connection,provider_key:'GOOGLE_WORKSPACE',status:'ACTIVE',access_scopes:{read:true},credential_ciphertext:'non-usable-fixture'});
 await same('communication_contacts',{id:contact,connection_id:connection,channel:'EMAIL',customer_id:customer,
   verification_status:'VERIFIED',verified_by_actor_id:actor,verified_at:seedDate});
 for(const cid of [caseId,otherCase])await same('customer_support_cases',{id:cid,customer_id:customer,owner_id:actor,status:'OPEN',updated_at:seedDate});
 async function makeEvidence({mid,sid,occ,obs,event,when,threadKey=thread,contactId=contact}){
  const provider='GOOGLE_WORKSPACE',external='message-'+mid;
  await same('integration_source_records',{id:sid,connection_id:connection,resource_key:'gmail_messages',external_record_id:external,
   current_normalized:{threadId:threadKey,direction:'INBOUND'},transformation_version:'google-gmail-v2'});
  await same('communication_messages',{id:mid,connection_id:connection,contact_id:contactId,channel:'EMAIL',direction:'INBOUND',
   provider_message_id:external,occurred_at:when,provenance:{source_record_id:sid,thread_id:threadKey,provider}});
  await same('connected_activity_occurrences',{id:occ,connection_id:connection,source_table:'communication_messages',
   source_record_id:mid,provider_key:provider,activity_type:type});
  const provenance={kind:'connected_provider_activity',source_record_id:occ};
  await same('observations',{id:obs,source:provider,observation_type:type,provenance});
  await same('events',{id:event,event_type:type,source:provider,source_observation_id:obs,provenance});
 }
 const seed=id(53),arrival=id(57);
 await makeEvidence({mid:message,sid:source,occ:id(52),obs:id(54),event:seed,when:seedDate});
 async function human(uid,statement,params,role='authenticated'){
  await db.exec('set role '+role);
  try {
   await db.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role',$2,false)",[uid,role]);
   return (await db.query(statement,params)).rows[0].result;
  } finally {await db.exec('reset role');}
 }
 const confirm=(uid,cid,explicit=true,role='authenticated',seedMessage=message)=>human(uid,
  'select public.confirm_support_gmail_thread($1,$2,$3,$4) result',[org,cid,seedMessage,explicit],role);
 const attach=(cid,seedMessage=message)=>human(auth,
  "select public.attach_native_support_evidence($1,$2,$3,'communication.message',$4) result",[org,cid,customer,seedMessage]);
 const readBinding=(uid,mid)=>human(uid,'select public.read_support_gmail_thread_binding($1,$2) result',[org,mid]);
 const revoke=(uid,bid)=>human(uid,'select public.revoke_support_gmail_thread($1,$2) result',[org,bid]);
 const read=(uid=auth,mid=null,conn=null)=>human(uid,'select public.read_support_gmail_thread_cues($1,$2,$3) result',[org,mid,conn]);
 await assert.rejects(confirm(auth,caseId,false),/SUPPORT_THREAD_CONFIRMATION_REQUIRED/);
 await assert.rejects(confirm(auth,caseId),/SUPPORT_THREAD_RECEIPT_REQUIRED/);
 await attach(caseId);await attach(otherCase);
 await assert.rejects(confirm(auth2,caseId),/SUPPORT_THREAD_NOT_OWNED_OR_MATCHED/);
 await assert.rejects(confirm(auth,caseId,true,'service_role'),/permission denied/);
 const binding=await confirm(auth,caseId);
 assert.equal(await confirm(auth,caseId),binding);
 await assert.rejects(confirm(auth,otherCase),/SUPPORT_THREAD_ALREADY_BOUND/);
 assert.deepEqual(await read(),[],'A seed is not an automatic follow-up');
 await new Promise(done=>setTimeout(done,20));
 const when=new Date().toISOString();
 await makeEvidence({mid:later,sid:id(21),occ:id(55),obs:id(56),event:arrival,when});
 const [cue]=await read(auth,later,connection);
 assert.equal(cue.caseId,caseId);assert.equal(cue.messageId,later);assert.equal(cue.bindingId,binding);
 assert.deepEqual(await readBinding(auth,later),null,'Unattached reply is a cue, not a seed or management link');
 await attach(caseId,later);
 assert.equal(await confirm(auth,caseId,true,'authenticated',later),binding);
 assert.deepEqual(await readBinding(auth,later),{bindingId:binding,caseId});
 assert.deepEqual(await read(auth,later,id(888)),[]);assert.deepEqual(await read(auth2),[]);
 await same('events',{id:id(58),event_type:type,source:'GOOGLE_WORKSPACE',source_observation_id:id(56),provenance:{kind:'connected_provider_activity',source_record_id:id(55)}});
 const count=async()=>(await db.query('select count(*) n from private.support_gmail_followup_cues')).rows[0].n;
 assert.equal(await count(),1);
 const contact2=id(999);
 await same('communication_contacts',{id:contact2,connection_id:connection,channel:'EMAIL',customer_id:customer,
  verification_status:'VERIFIED',verified_by_actor_id:actor,verified_at:seedDate});
 await makeEvidence({mid:id(150),sid:id(151),occ:id(152),obs:id(153),event:id(154),when,contactId:contact2});
 await makeEvidence({mid:id(160),sid:id(161),occ:id(162),obs:id(163),event:id(164),when,threadKey:'unlinked-thread'});
 await makeEvidence({mid:id(140),sid:id(141),occ:id(142),obs:id(143),event:id(144),when:seedDate});
 assert.equal(await count(),1,'Different sender, unrelated thread and old backfill cannot create cues');
 await db.query('update customer_support_cases set owner_id=$1 where id=$2',[owner2,caseId]);
 assert.deepEqual(await read(),[]);assert.deepEqual(await read(auth2),[]);
 await makeEvidence({mid:id(170),sid:id(171),occ:id(172),obs:id(173),event:id(174),when});
 assert.equal(await count(),1,'Owner change requires renewed consent');
 await db.query('update customer_support_cases set owner_id=$1,status=$2 where id=$3',[actor,'CLOSED',caseId]);
 assert.deepEqual(await read(),[]);
 await db.query('update customer_support_cases set status=$1 where id=$2',['OPEN',caseId]);
 await db.query('update integration_connections set status=$1 where id=$2',['REVOKED',connection]);
 assert.deepEqual(await read(),[]);
 await db.query('update integration_connections set status=$1 where id=$2',['ACTIVE',connection]);
 const otherSeed=id(205);
 await makeEvidence({mid:otherSeed,sid:id(206),occ:id(207),obs:id(208),event:id(209),when:seedDate,threadKey:'second-thread'});
 await attach(otherCase,otherSeed);
 const otherBinding=await confirm(auth,otherCase,true,'authenticated',otherSeed);
 await new Promise(done=>setTimeout(done,20));
 const newer=new Date().toISOString();
 for(let i=0;i<21;i++){
  const n=300+5*i;
  await makeEvidence({mid:id(n),sid:id(n+1),occ:id(n+2),obs:id(n+3),event:id(n+4),when:newer,threadKey:'second-thread'});
 }
 assert.equal((await read()).length,20);
 assert.equal(await revoke(auth,otherBinding),true);
 assert.deepEqual((await read()).map(item=>item.messageId),[later],'Newer revoked cues do not hide an older valid reply');
 const managerRole=id(881),managerPerm=id(882);
 await insert('permissions',{id:managerPerm,key:'organization.manage'});
 await insert('role_permissions',{role_id:managerRole,permission_id:managerPerm});
 await insert('membership_roles',{membership_id:id(131),role_id:managerRole});
 assert.deepEqual(await readBinding(auth2,message),{bindingId:binding,caseId});
 assert.deepEqual(await read(auth2),[],'Manager does not get owner cues');
 assert.equal(await revoke(auth2,binding),true);

 assert.deepEqual(await read(),[]);
 const attachCount=(await db.query('select count(*) n from private.support_case_evidence_links')).rows[0].n;
 assert.equal(attachCount,4,'Only explicit seed attachments exist; routing never writes case evidence');
 console.log('Gmail routing: exact saved consent, event delivery, duplicate/backfill/source/owner gates, current read access and revocation passed.');
}finally{await db.close();}
