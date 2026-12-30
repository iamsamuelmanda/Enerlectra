import test from 'node:test';import assert from 'node:assert/strict';import crypto from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {ORGANIZATION_CAPABILITY_KEYS} from '../server/src/services/organizationCapabilityRegistry.ts';
import { assertTestDatabase } from './support/test-database.mjs';
test('maintenance occurrences retain exact deadlines, atomic retry identity, one-time work and shared task state',{skip:process.env.REQUIRE_LIVE_INTEGRATION!=='true'},async()=>{
 const url=process.env.SUPABASE_TEST_URL;assertTestDatabase(url);
 const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}}),base=process.env.ONBOARDING_TEST_API_URL,users=[],orgs=[],sessions=[];
 async function request(w,path,method='GET',body,expected=200){const r=await fetch(base+'/api'+path,{method,headers:{Authorization:'Bearer '+w.token,'X-Organization-ID':w.org,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await r.json();assert.ok((Array.isArray(expected)?expected:[expected]).includes(r.status),JSON.stringify({status:r.status,data}));return data;}
 async function workspace(label){const email='ci-maintenance-'+crypto.randomUUID()+'@example.invalid',password='Maintenance!Aa9-'+crypto.randomUUID();const created=await admin.auth.admin.createUser({email,password,email_confirm:true});assert.ifError(created.error);users.push(created.data.user.id);const client=createClient(url,process.env.SUPABASE_TEST_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});sessions.push(client);const signed=await client.auth.signInWithPassword({email,password});assert.ifError(signed.error);const w={token:signed.data.session.access_token,org:''};w.org=(await request(w,'/onboarding/organizations','POST',{name:'CI Maintenance '+label+' '+crypto.randomUUID(),intent:'OWNER'},201)).organization.id;orgs.push(w.org);return w;}
 const settings=enabled=>({profileName:'Maintenance occurrence acceptance',profileConfiguration:{},capabilities:ORGANIZATION_CAPABILITY_KEYS.map(key=>({key,status:key==='MAINTENANCE'&&!enabled?'DISABLED':'ENABLED',configuration:{}}))});
 const evidence=[{type:'SERVICE_NOTE',reference:'CI maintenance lifecycle evidence'}];
 const progress=(w,id,status)=>request(w,'/capability-operations/MAINTENANCE/records/'+id+'/outcome','PATCH',{status,outcome:'CI recorded maintenance '+status,evidence});
 try{
  const alpha=await workspace('Alpha'),beta=await workspace('Beta');for(const w of [alpha,beta])await request(w,'/organization/context','PUT',settings(true));
  const actorResult=await admin.from('actors').select('id').eq('auth_user_id',users[0]).single();assert.ifError(actorResult.error);assert.ok(actorResult.data);const actor=actorResult.data.id;
  const betaResult=await admin.from('actors').select('id').eq('auth_user_id',users[1]).single();assert.ifError(betaResult.error);assert.ok(betaResult.data);const betaActor=betaResult.data.id;
  const customer=(await request(alpha,'/resources/customers','POST',{name:'CI maintenance customer'},201)).customer;
  const site=(await request(alpha,'/resources/sites','POST',{name:'CI maintenance location',address:'21 Market Road',customerId:customer.id},201)).site;
  const createPlan=async(title,recurrence)=>{const plan=(await request(alpha,'/capability-operations/MAINTENANCE/records','POST',{title,siteId:site.id,maintenanceType:'PREVENTIVE',ownerId:actor,dueAt:'2026-01-01T10:15:00.123456Z',recurrence},201)).record;await progress(alpha,plan.id,'ACTIVE');return plan;};
  const plan=await createPlan('CI recurring inspection',{intervalDays:30}),root='/capability-operations/maintenance/'+plan.id;
  assert.ok(plan.due_at.includes('.123456'),'Creating a plan retains timestamp microseconds');
  await request(beta,root+'/work-occurrences','GET',undefined,404);await request({...beta,org:alpha.org},root+'/work-occurrences','GET',undefined,403);
  const role=(await admin.from('roles').select('id').eq('key','TECHNICIAN').single()).data.id;
  const member=await admin.from('memberships').insert({organization_id:alpha.org,actor_id:betaActor,role_id:role,status:'ACTIVE'}).select('id').single();assert.ifError(member.error);
  const assigned=await admin.from('membership_roles').upsert({membership_id:member.data.id,role_id:role},{onConflict:'membership_id,role_id'});assert.ifError(assigned.error);
  const colleague={...beta,org:alpha.org};
  await request(colleague,root+'/generate-work','POST',{scheduledFor:plan.due_at},403);
  await request(alpha,root+'/generate-work','POST',{},422);
  await request(alpha,root+'/generate-work','POST',{scheduledFor:plan.due_at,actorId:betaActor},422);
  const receipts=await Promise.all(Array.from({length:3},()=>request(alpha,root+'/generate-work','POST',{scheduledFor:plan.due_at},[200,201])));
  const scheduled=receipts[0];assert.equal(new Set(receipts.map(r=>r.work.id)).size,1);assert.equal(receipts.filter(r=>r.created).length,1);
  assert.equal(scheduled.work.due_at,plan.due_at);assert.equal(scheduled.work.assigned_actor_id,actor);assert.equal(scheduled.work.customer_id,customer.id);assert.equal(scheduled.work.priority,'HIGH');
  assert.equal(Date.parse(scheduled.maintenancePlan.due_at)-Date.parse(plan.due_at),30*86400000);assert.ok(Date.parse(scheduled.maintenancePlan.due_at)<Date.now(),'Missed dates stay overdue');
  const replay=await request(colleague,root+'/generate-work','POST',{scheduledFor:plan.due_at});assert.equal(replay.work.id,scheduled.work.id);assert.equal(replay.created,false);
  const count=await admin.from('maintenance_work_occurrences').select('work_item_id',{count:'exact'}).eq('organization_id',alpha.org).eq('maintenance_plan_id',plan.id);assert.ifError(count.error);assert.equal(count.count,1);
  let work=(await request(alpha,'/operations/work?recordId='+scheduled.work.id)).work[0];assert.equal(work.site.name,site.name);assert.equal(work.site.address,'21 Market Road');assert.equal(work.maintenanceSource.planId,plan.id);assert.equal(work.maintenanceSource.scheduledFor,plan.due_at);
  await request(alpha,'/operations/work/'+work.id+'/transition','POST',{status:'IN_PROGRESS'});
  await request(alpha,'/operations/work/'+work.id+'/transition','POST',{status:'COMPLETED',reason:'CI technician recorded the maintenance outcome.'});
  let history=await request(alpha,root+'/work-occurrences');assert.equal(history.occurrences[0].work.status,'COMPLETED');assert.equal(history.plan.status,'ACTIVE');
  let intel=await request(alpha,'/intelligence/ellie/organization');let entry=intel.evidence.find(row=>row.id==='native:MAINTENANCE:'+plan.id);assert.equal(entry.metadata.status,'ACTIVE');assert.equal(entry.metadata.maintenanceWork[0].status,'COMPLETED');assert.equal(entry.metadata.maintenanceWork[0].scheduledFor,plan.due_at);assert.equal(entry.provenance.notAnExecutionReceipt,true);
  await request(alpha,'/organization/context','PUT',settings(false));await request(alpha,root+'/work-occurrences','GET',undefined,409);await request(alpha,root+'/generate-work','POST',{scheduledFor:plan.due_at},409);
  work=(await request(alpha,'/operations/work?recordId='+scheduled.work.id)).work[0];assert.equal(work.maintenanceSource,null);
  intel=await request(alpha,'/intelligence/ellie/organization');assert.ok(!intel.evidence.some(row=>row.id==='native:MAINTENANCE:'+plan.id));
  await request(alpha,'/organization/context','PUT',settings(true));history=await request(alpha,root+'/work-occurrences');assert.equal(history.total,1);
  const current=(await request(alpha,'/capability-operations/MAINTENANCE/records?recordId='+plan.id)).records[0];
  const edited=(await request(alpha,'/capability-operations/MAINTENANCE/records/'+plan.id,'PATCH',{title:'CI updated inspection',recurrence:{intervalDays:7},expectedUpdatedAt:current.updated_at})).record;assert.equal(edited.due_at,current.due_at);
  const next=await request(alpha,root+'/generate-work','POST',{scheduledFor:edited.due_at},201);assert.notEqual(next.work.id,scheduled.work.id);assert.equal(Date.parse(next.maintenancePlan.due_at)-Date.parse(edited.due_at),7*86400000);
  assert.equal((await request(alpha,root+'/generate-work','POST',{scheduledFor:plan.due_at})).work.id,scheduled.work.id);
  await request(alpha,'/capability-operations/MAINTENANCE/records/'+plan.id,'PATCH',{recurrence:{intervalDays:1.5}},422);
  const single=await createPlan('CI one-time repair',{}),singleRoot='/capability-operations/maintenance/'+single.id;
  const once=await request(alpha,singleRoot+'/generate-work','POST',{scheduledFor:single.due_at},201);assert.equal(once.maintenancePlan.due_at,single.due_at);assert.equal(once.occurrence.next_due_at,null);
  const rangeProbe=await admin.from('maintenance_work_occurrences').select('work_item_id',{count:'exact'}).eq('organization_id',alpha.org).eq('maintenance_plan_id',single.id).range(20,39);console.log('[maintenance-range]',JSON.stringify({status:rangeProbe.status,count:rangeProbe.count,errorCode:rangeProbe.error?.code??null}));
  const beyondPage=await request(alpha,singleRoot+'/work-occurrences?page=2');assert.equal(beyondPage.occurrences.length,0);assert.equal(beyondPage.total,1);assert.equal(beyondPage.currentOccurrence.work.id,once.work.id);
  assert.equal((await request(alpha,singleRoot+'/generate-work','POST',{scheduledFor:single.due_at})).work.id,once.work.id);
  assert.ok((await sessions[0].rpc('schedule_maintenance_occurrence',{p_organization_id:alpha.org,p_actor_id:actor,p_plan_id:plan.id,p_scheduled_for:plan.due_at})).error);
  const beforeOwnerChange=(await request(alpha,'/capability-operations/MAINTENANCE/records?recordId='+plan.id)).records[0];await request(alpha,'/capability-operations/MAINTENANCE/records/'+plan.id,'PATCH',{ownerId:betaActor,expectedUpdatedAt:beforeOwnerChange.updated_at});
  const suspended=await admin.from('memberships').update({status:'SUSPENDED'}).eq('id',member.data.id);assert.ifError(suspended.error);const ownerSetup=await request(alpha,root+'/work-occurrences');assert.equal(ownerSetup.canSchedule,false);assert.equal(ownerSetup.setupRequired,'OWNER_UNAVAILABLE');assert.equal((await request(alpha,root+'/generate-work','POST',{scheduledFor:plan.due_at})).work.id,scheduled.work.id);await request(colleague,root+'/generate-work','POST',{scheduledFor:plan.due_at},403);
 }finally{const errors=[];for(const client of sessions)await client.auth.signOut();for(const id of orgs){const r=await admin.from('organizations').update({status:'ARCHIVED'}).eq('id',id);if(r.error)errors.push(r.error.message);}for(const id of users){const r=await admin.auth.admin.deleteUser(id);if(r.error)errors.push(r.error.message);}assert.deepEqual(errors,[]);}
});
