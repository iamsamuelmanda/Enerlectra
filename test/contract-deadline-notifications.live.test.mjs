import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {ORGANIZATION_CAPABILITY_KEYS} from '../server/src/services/organizationCapabilityRegistry.ts';
import { assertTestDatabase } from './support/test-database.mjs';

test('assigned contract owners receive private actionable deadline reminders and complete their own actions',{
 skip:process.env.REQUIRE_LIVE_INTEGRATION!=='true',
},async()=>{
 const url=process.env.SUPABASE_TEST_URL;
 assertTestDatabase(url);
 const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const base=process.env.ONBOARDING_TEST_API_URL,users=[],orgs=[],sessions=[];
 let customRole,membership,operatorRole;
 async function request(identity,path,method='GET',body,expected=200){
  const response=await fetch(base+'/api'+path,{method,headers:{Authorization:'Bearer '+identity.token,'X-Organization-ID':identity.organizationId,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();assert.equal(response.status,expected,JSON.stringify(result));return result;
 }
 async function workspace(label){
  const email='contract-reminder-'+crypto.randomUUID()+'@example.invalid',password='Reminder!Aa9-'+crypto.randomUUID();
  const user=await admin.auth.admin.createUser({email,password,email_confirm:true});assert.ifError(user.error);users.push(user.data.user.id);
  const client=createClient(url,process.env.SUPABASE_TEST_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});sessions.push(client);
  const signed=await client.auth.signInWithPassword({email,password});assert.ifError(signed.error);
  const identity={token:signed.data.session.access_token,organizationId:'',actorId:''};
  const created=await request(identity,'/onboarding/organizations','POST',{name:'CI Contract reminder '+label+' '+crypto.randomUUID(),intent:'OWNER'},201);
  identity.organizationId=created.organization.id;orgs.push(identity.organizationId);
  const actor=await admin.from('actors').select('id').eq('auth_user_id',user.data.user.id).single();assert.ifError(actor.error);identity.actorId=actor.data.id;return identity;
 }
 const settings=status=>({profileName:'Contract reminder verification',profileConfiguration:{},capabilities:ORGANIZATION_CAPABILITY_KEYS.map(key=>({key,status:key==='CONTRACT_MANAGEMENT'?status:'DISABLED',configuration:{}}))});
 const materialize=async()=>{const result=await admin.rpc('materialize_contract_deadline_notifications',{p_limit:100});assert.ifError(result.error);return result.data;};
 try{
  const alpha=await workspace('Alpha'),beta=await workspace('Beta');
  await request(alpha,'/organization/context','PUT',settings('ENABLED'));await request(beta,'/organization/context','PUT',settings('ENABLED'));
  const role=await admin.from('roles').insert({key:'CI_CONTRACT_OWNER_'+crypto.randomUUID(),name:'CI assigned contract owner'}).select('id').single();assert.ifError(role.error);customRole=role.data.id;
  const permissions=await admin.from('permissions').select('id,key').in('key',['customer.read','work.execute']);assert.ifError(permissions.error);assert.equal(permissions.data.length,2);
  const granted=await admin.from('role_permissions').insert(permissions.data.map(p=>({role_id:customRole,permission_id:p.id})));assert.ifError(granted.error);
  const member=await admin.from('memberships').insert({organization_id:alpha.organizationId,actor_id:beta.actorId,role_id:customRole,status:'ACTIVE'}).select('id').single();assert.ifError(member.error);membership=member.data.id;
  assert.ifError((await admin.from('membership_roles').upsert({membership_id:membership,role_id:customRole},{onConflict:'membership_id,role_id'})).error);
  const assignee={...beta,organizationId:alpha.organizationId};
  const context=await request(assignee,'/organization/context');assert.equal(context.permissions.includes('recommendation.read'),false);assert.equal(context.permissions.includes('organization.manage'),false);
  const created=(await request(alpha,'/capability-operations/CONTRACT_MANAGEMENT/records','POST',{title:'CI service agreement',contractType:'SERVICE'},201)).record;
  const recordPath='/capability-operations/CONTRACT_MANAGEMENT/records/'+created.id;
  const evidence=[{type:'CONTRACT_ACTION',reference:'CI completion evidence'}];
  for(const status of ['IN_REVIEW','ACTIVE'])await request(alpha,recordPath+'/outcome','PATCH',{status,outcome:'CI '+status,evidence});
  const actions='/capability-operations/contracts/records/'+created.id+'/obligations';
  const today=new Date().toISOString().slice(0,10),future=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
  const action=(await request(alpha,actions,'POST',{title:'Provide the agreed service report',ownerId:beta.actorId,dueAt:today},201)).action;
  await request(alpha,actions,'POST',{title:'Future work',ownerId:beta.actorId,dueAt:future},201);
  await request(alpha,actions,'POST',{title:'Unassigned work',dueAt:today},201);
  const legacy=await request(alpha,recordPath);const duplicateId=crypto.randomUUID();
  const malformed=[{id:crypto.randomUUID(),title:'Invalid old date',status:'OPEN',ownerId:beta.actorId,dueAt:'2026-02-30'},
   {id:duplicateId,title:'Ambiguous old action',status:'OPEN',ownerId:beta.actorId,dueAt:today},
   {id:duplicateId,title:'Duplicate identity',status:'OPEN',ownerId:beta.actorId,dueAt:today},
   {id:crypto.randomUUID(),title:'Owner outside this organisation',status:'OPEN',ownerId:crypto.randomUUID(),dueAt:today}];
  assert.ifError((await admin.from('contracts').update({obligations:[...legacy.record.obligations,...malformed]}).eq('organization_id',alpha.organizationId).eq('id',created.id)).error);
  await Promise.all([materialize(),materialize()]);
  const feedPath='/intelligence/ellie/notifications';
  const native=body=>body.notifications.filter(row=>row.notification_type==='CONTRACT_ACTION_DUE');
  const feed=native(await request(assignee,feedPath));assert.equal(feed.length,1);
  const reminder=feed[0];assert.equal(reminder.contract_action_id,action.id);assert.equal(reminder.active,true);assert.equal(reminder.agent_run_id,null);
  assert.equal(reminder.deliveryChannel,'IN_APP');assert.equal(reminder.deliveryStatus,'AVAILABLE_IN_APP');
  assert.equal(reminder.readAt,null,'availability is not a read receipt');
  assert.equal(reminder.href,'/workspace/capabilities/CONTRACT_MANAGEMENT?recordId='+created.id+'&actionId='+action.id);
  assert.equal(native(await request(alpha,feedPath)).some(row=>row.id===reminder.id),false,'manager cannot read someone else’s private reminder');
  await request(alpha,feedPath+'/'+reminder.id+'/read','POST',{},404);
  await request(beta,feedPath+'/'+reminder.id+'/read','POST',{},404);
  const raw=await admin.from('organization_notifications').select('id').eq('organization_id',alpha.organizationId).eq('contract_action_id',action.id);assert.ifError(raw.error);assert.equal(raw.data.length,1,'concurrent scans must not duplicate delivery');
  const preferences=await request(assignee,feedPath+'/preferences');assert.deepEqual(preferences.preferences.map(p=>p.notificationType),['CONTRACT_ACTION_DUE']);
  await request(assignee,feedPath+'/preferences','PUT',{preferences:[{notificationType:'CONTRACT_ACTION_DUE',enabled:false}]});assert.equal(native(await request(assignee,feedPath)).length,0);
  await request(assignee,feedPath+'/'+reminder.id+'/read','POST',{},404);
  await request(assignee,feedPath+'/preferences','PUT',{preferences:[{notificationType:'CONTRACT_ACTION_DUE',enabled:true}]});
  const [read,replayed]=await Promise.all([request(assignee,feedPath+'/'+reminder.id+'/read','POST',{}),request(assignee,feedPath+'/'+reminder.id+'/read','POST',{})]);
  assert.ok(read.readAt);assert.equal(replayed.readAt,read.readAt,'replay must preserve the first read receipt');
  const readReminder=native(await request(assignee,feedPath))[0];assert.equal(readReminder.readAt,read.readAt);
  assert.equal(readReminder.deliveryStatus,'AVAILABLE_IN_APP','reading does not change channel delivery evidence');
  assert.equal(readReminder.active,true,'reading must not resolve or acknowledge the related action');
  const focused=await request(assignee,'/capability-operations/CONTRACT_MANAGEMENT/records?recordId='+created.id);assert.equal(focused.actorId,beta.actorId);assert.deepEqual(focused.records.map(r=>r.id),[created.id]);
  await request(assignee,'/capability-operations/CONTRACT_MANAGEMENT/records?recordId=invalid','GET',undefined,400);
  await request(beta,recordPath,'GET',undefined,404);
  await request(assignee,actions+'/'+action.id,'PATCH',{title:'Change agreement'},403);
  await request(assignee,actions+'/'+action.id,'PATCH',{status:'CANCELLED'},403);
  await request(assignee,actions+'/'+action.id,'PATCH',{status:'IN_PROGRESS'});
  await request(assignee,actions+'/'+action.id,'PATCH',{status:'COMPLETED'},422);
  await request(assignee,actions+'/'+action.id,'PATCH',{status:'COMPLETED',outcome:'Report provided',evidence});
  const stale=native(await request(assignee,feedPath)).find(row=>row.id===reminder.id);assert.equal(stale.active,false);
  const events=await request(alpha,recordPath+'/events');assert.ok(events.events.some(event=>event.actor_id===beta.actorId&&event.after_state.obligations.some(item=>item.id===action.id&&item.status==='COMPLETED')));
  const changing=(await request(alpha,actions,'POST',{title:'Review the agreed milestone',ownerId:beta.actorId,dueAt:today},201)).action;
  await materialize();const previous=native(await request(assignee,feedPath)).find(row=>row.contract_action_id===changing.id);assert.ok(previous?.active);
  await request(alpha,actions+'/'+changing.id,'PATCH',{dueAt:future});assert.equal(native(await request(assignee,feedPath)).find(row=>row.id===previous.id).active,false);
  await request(alpha,actions+'/'+changing.id,'PATCH',{dueAt:today,ownerId:alpha.actorId});await materialize();
  const reassigned=native(await request(alpha,feedPath)).find(row=>row.contract_action_id===changing.id);assert.ok(reassigned?.active);
  assert.equal(native(await request(assignee,feedPath)).find(row=>row.id===previous.id).active,false);
  await request(assignee,feedPath+'/'+reassigned.id+'/read','POST',{},404);
  await request(assignee,actions+'/'+changing.id,'PATCH',{status:'IN_PROGRESS'},403);
  await request(alpha,'/organization/context','PUT',settings('DISABLED'));await request(assignee,feedPath,'GET',undefined,403);
  const denied=await admin.rpc('read_contract_deadline_notifications',{p_organization_id:alpha.organizationId,p_actor_id:beta.actorId});assert.ifError(denied.error);assert.deepEqual(denied.data,[]);
  await request(alpha,'/organization/context','PUT',settings('ENABLED'));
  await request(alpha,recordPath+'/outcome','PATCH',{status:'TERMINATED',outcome:'Agreement ended',evidence});
  assert.equal(native(await request(alpha,feedPath)).find(row=>row.id===reassigned.id).active,false);
  const revoked=permissions.data.find(p=>p.key==='customer.read');assert.ifError((await admin.from('role_permissions').delete().eq('role_id',customRole).eq('permission_id',revoked.id)).error);
  await request(assignee,feedPath,'GET',undefined,403);
  const dbDenied=await admin.rpc('read_contract_deadline_notifications',{p_organization_id:alpha.organizationId,p_actor_id:beta.actorId});assert.ifError(dbDenied.error);assert.deepEqual(dbDenied.data,[]);
  const deniedRpc=await sessions[1].rpc('materialize_contract_deadline_notifications',{p_limit:1});assert.ok(deniedRpc.error,'authenticated clients must not invoke the service-only scanner');
 }finally{
  const errors=[];
  for(const client of sessions)await client.auth.signOut();
  for(const id of orgs){const r=await admin.from('organizations').update({status:'ARCHIVED'}).eq('id',id);if(r.error)errors.push(r.error.message);}
  if(membership&&customRole){
   const role=await admin.from('roles').select('id').eq('key','OPERATOR').single();if(role.error)errors.push(role.error.message);else{
    operatorRole=role.data.id;
    for(const result of [await admin.from('membership_roles').update({role_id:operatorRole}).eq('membership_id',membership).eq('role_id',customRole),await admin.from('memberships').update({role_id:operatorRole}).eq('id',membership)])if(result.error)errors.push(result.error.message);
   }
  }
  if(customRole){for(const result of [await admin.from('role_permissions').delete().eq('role_id',customRole),await admin.from('roles').delete().eq('id',customRole)])if(result.error)errors.push(result.error.message);}
  for(const id of users){const result=await admin.auth.admin.deleteUser(id);if(result.error)errors.push(result.error.message);}
  assert.deepEqual(errors,[],'Contract reminder fixture cleanup failed');
 }
});
