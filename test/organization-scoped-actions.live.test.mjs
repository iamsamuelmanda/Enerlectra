import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import { assertTestDatabase } from './support/test-database.mjs';

test('organisation actions retain tenant authority, immutable approval and event provenance without synthetic Work',{
  skip:process.env.REQUIRE_LIVE_INTEGRATION!=='true',
},async()=>{
  const url=process.env.SUPABASE_TEST_URL;
  assertTestDatabase(url);
  const base=process.env.ONBOARDING_TEST_API_URL;
  const admin=createClient(url,process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const users=[],orgs=[],sessions=[];
  let limitedRoleId,limitedMembershipId,fallbackRoleId;
  async function request(w,path,method='GET',body,expected=200) {
    const response=await fetch(base+'/api'+path,{method,headers:{Authorization:'Bearer '+w.token,'X-Organization-ID':w.org,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();
    assert.equal(response.status,expected,JSON.stringify({path,status:response.status,data}));
    return data;
  }
  async function workspace(label) {
    const email='ci-action-scope-'+crypto.randomUUID()+'@example.invalid',password='Scope!Aa9-'+crypto.randomUUID();
    const created=await admin.auth.admin.createUser({email,password,email_confirm:true});
    assert.ifError(created.error);users.push(created.data.user.id);
    const client=createClient(url,process.env.SUPABASE_TEST_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
    sessions.push(client);
    const signed=await client.auth.signInWithPassword({email,password});assert.ifError(signed.error);
    const w={token:signed.data.session.access_token,org:'',client};
    w.org=(await request(w,'/onboarding/organizations','POST',{name:'CI Action Scope '+label+' '+crypto.randomUUID(),intent:'OWNER'},201)).organization.id;
    orgs.push(w.org);
    const actor=await admin.from('actors').select('id').eq('auth_user_id',created.data.user.id).single();
    assert.ifError(actor.error);w.actor=actor.data.id;
    return w;
  }
  async function countWork(w) {
    const result=await admin.from('work_items').select('id',{count:'exact',head:true}).eq('organization_id',w.org);
    assert.ifError(result.error);return result.count;
  }
  try {
    const alpha=await workspace('Alpha'),beta=await workspace('Beta');
    const before=await countWork(alpha);
    const input={scope:{type:'ORGANIZATION',key:'customer-review:'+crypto.randomUUID()},actionType:'REVIEW_ORGANISATION_RECORD',consequenceClass:'OBSERVATIONAL',target:{purpose:'CI review'},idempotencyKey:crypto.randomUUID()};
    const simultaneous=await Promise.all(Array.from({length:3},()=>request(alpha,'/actions','POST',{...input,organizationId:beta.org,requestedByActorId:beta.actor},201)));
    assert.equal(new Set(simultaneous.map(result=>result.action.id)).size,1,'concurrent requests retain one ledger identity');
    const created=simultaneous[0];
    const action=created.action;
    assert.equal(action.scope_type,'ORGANIZATION');assert.equal(action.scope_key,input.scope.key);
    assert.equal(action.work_item_id,null);assert.equal(action.organization_id,alpha.org);
    assert.equal(action.requested_by_actor_id,alpha.actor);
    assert.equal(await countWork(alpha),before,'ledger activity must not manufacture Work');
    assert.equal((await request(alpha,'/actions','POST',input,201)).action.id,action.id);
    await request(alpha,'/actions','POST',{...input,target:{purpose:'different'}},409);
    await request(alpha,'/actions','POST',{...input,scope:{...input.scope,key:'different'}},409);
    await request(alpha,'/actions','POST',{...input,scope:{...input.scope,organizationId:beta.org}},422);
    await request({...beta,org:alpha.org},'/actions','POST',input,403);
    await request(beta,'/actions/'+action.id+'/authorize','POST',{},403);
    const foreignRead=await beta.client.from('actions').select('id').eq('id',action.id);
    assert.ifError(foreignRead.error);assert.deepEqual(foreignRead.data,[]);

    const forged=await alpha.client.from('actions').insert({organization_id:alpha.org,scope_type:'ORGANIZATION',scope_key:'forged',work_item_id:null,action_type:'REVIEW_ORGANISATION_RECORD',consequence_class:'OBSERVATIONAL',requested_by_actor_id:beta.actor,target:{}});
    assert.ok(forged.error);assert.match(forged.error.message,/ACTION_REQUESTER_MUST_BE_CURRENT_ACTOR/);

    // Retargeting during the same UPDATE as authorization must not inherit approval.
    const changedDuringApproval=await alpha.client.from('actions').update({status:'AUTHORIZED',scope_key:'retargeted',authorized_by_actor_id:alpha.actor}).eq('id',action.id);
    assert.ok(changedDuringApproval.error);assert.match(changedDuringApproval.error.message,/AUTHORIZED_ACTION_FIELDS_IMMUTABLE/);
    const unchanged=await alpha.client.from('actions').select('scope_key,status').eq('id',action.id).single();
    assert.ifError(unchanged.error);assert.equal(unchanged.data.status,'PROPOSED');assert.equal(unchanged.data.scope_key,input.scope.key);
    const approved=await request(alpha,'/actions/'+action.id+'/authorize','POST',{});
    assert.equal(approved.action.authorized_by_actor_id,alpha.actor);
    const changedAfterApproval=await alpha.client.from('actions').update({status:'EXECUTING',target:{purpose:'replaced'}}).eq('id',action.id);
    assert.ok(changedAfterApproval.error);assert.match(changedAfterApproval.error.message,/AUTHORIZED_ACTION_FIELDS_IMMUTABLE/);
    const forgedApproval=await alpha.client.from('actions').update({status:'EXECUTING',authorized_by_actor_id:beta.actor}).eq('id',action.id);
    assert.ok(forgedApproval.error);assert.match(forgedApproval.error.message,/AUTHORIZED_ACTION_FIELDS_IMMUTABLE/);
    await request(alpha,'/actions/'+action.id+'/transition','POST',{status:'CANCELLED'});
    const replay=await request(alpha,'/actions','POST',input,201);
    assert.equal(replay.action.id,action.id);assert.equal(replay.action.status,'CANCELLED');
    const history=await admin.from('action_history').select('event_type,actor_id').eq('organization_id',alpha.org).eq('action_id',action.id).order('occurred_at');
    assert.ifError(history.error);
    assert.deepEqual(history.data.map(row=>row.event_type),['ACTION_PROPOSED','ACTION_AUTHORIZED','ACTION_CANCELLED']);
    assert.ok(history.data.every(row=>row.actor_id===alpha.actor));
    const events=await admin.from('events').select('payload,provenance').eq('organization_id',alpha.org).eq('provenance->>action_id',action.id);
    assert.ifError(events.error);assert.equal(events.data.length,3);
    assert.ok(events.data.every(row=>row.payload.scopeType==='ORGANIZATION'&&row.payload.scopeKey===input.scope.key&&row.payload.workItemId===null));
    assert.equal(await countWork(alpha),before);

    const work=(await request(alpha,'/operations/work','POST',{title:'CI legitimate independent work',workType:'INVESTIGATE',priority:'NORMAL'},201)).work;
    const workInput={...input,scope:undefined,workItemId:work.id,idempotencyKey:crypto.randomUUID()};
    const workAction=(await request(alpha,'/actions','POST',workInput,201)).action;
    assert.equal(workAction.scope_type,'WORK_ITEM');assert.equal(workAction.work_item_id,work.id);assert.equal(workAction.scope_key,null);
    await request(alpha,'/actions','POST',{...input,scope:undefined,workItemId:work.id},409);
    const scopeMismatch=await request(alpha,'/actions','POST',{capabilityKey:'enerlectra.work',operationKey:'create_follow_up',scope:input.scope,target:{workType:'INVESTIGATE',priority:'NORMAL',title:'CI invalid scope'}},422);
    assert.equal(scopeMismatch.code,'CAPABILITY_ACTION_SCOPE_MISMATCH');
    const mixed=await alpha.client.from('actions').insert({organization_id:alpha.org,scope_type:'ORGANIZATION',scope_key:'mixed',work_item_id:work.id,action_type:'REVIEW_ORGANISATION_RECORD',consequence_class:'OBSERVATIONAL',requested_by_actor_id:alpha.actor});
    assert.ok(mixed.error);assert.match(mixed.error.message,/ACTION_SCOPE_TARGET_INVALID|actions_target_scope_ck/);

    // A routine originator has only action.create, with no Work or manager permission.
    const fallback=await admin.from('roles').select('id').eq('key','TECHNICIAN').single();assert.ifError(fallback.error);fallbackRoleId=fallback.data.id;
    const limited=await admin.from('roles').insert({key:'CI_ACTION_REQUESTER_'+crypto.randomUUID().replaceAll('-',''),name:'CI action requester'}).select('id').single();
    assert.ifError(limited.error);limitedRoleId=limited.data.id;
    const permission=await admin.from('permissions').select('id').eq('key','action.create').single();assert.ifError(permission.error);
    const grant=await admin.from('role_permissions').insert({role_id:limitedRoleId,permission_id:permission.data.id});assert.ifError(grant.error);
    const membership=await admin.from('memberships').insert({organization_id:alpha.org,actor_id:beta.actor,role_id:limitedRoleId,status:'ACTIVE'}).select('id').single();
    assert.ifError(membership.error);limitedMembershipId=membership.data.id;
    const assigned=await admin.from('membership_roles').upsert({membership_id:limitedMembershipId,role_id:limitedRoleId},{onConflict:'membership_id,role_id'});assert.ifError(assigned.error);
    const originator={...beta,org:alpha.org};
    await request(originator,'/operations/work','GET',undefined,403);
    const ownInput={...input,scope:{type:'ORGANIZATION',key:'originator:'+crypto.randomUUID()},idempotencyKey:crypto.randomUUID()};
    const own=(await request(originator,'/actions','POST',ownInput,201)).action;
    assert.equal(own.requested_by_actor_id,beta.actor);assert.equal(own.work_item_id,null);
    const ownRead=await beta.client.from('actions').select('id').eq('id',own.id);assert.ifError(ownRead.error);assert.equal(ownRead.data.length,1);
    const otherInput={...input,scope:{type:'ORGANIZATION',key:'private:'+crypto.randomUUID()},idempotencyKey:crypto.randomUUID()};
    const other=(await request(alpha,'/actions','POST',otherInput,201)).action;
    const hidden=await beta.client.from('actions').select('id').eq('id',other.id);assert.ifError(hidden.error);assert.deepEqual(hidden.data,[]);
    const deniedUpdate=await beta.client.from('actions').update({status:'CANCELLED'}).eq('id',other.id).select('id');assert.ifError(deniedUpdate.error);assert.deepEqual(deniedUpdate.data,[]);
    const intact=await admin.from('actions').select('status').eq('id',other.id).single();assert.ifError(intact.error);assert.equal(intact.data.status,'PROPOSED');
    await request(originator,'/actions','POST',otherInput,409);
    await request(originator,'/actions/'+own.id+'/authorize','POST',{},403);
    await request(originator,'/actions/'+own.id+'/transition','POST',{status:'CANCELLED'});
    const ownHistory=await beta.client.from('action_history').select('event_type').eq('action_id',own.id).order('occurred_at');
    assert.ifError(ownHistory.error);assert.deepEqual(ownHistory.data.map(row=>row.event_type),['ACTION_PROPOSED','ACTION_CANCELLED']);
    const hiddenHistory=await beta.client.from('action_history').select('id').eq('action_id',other.id);assert.ifError(hiddenHistory.error);assert.deepEqual(hiddenHistory.data,[]);
    assert.equal((await request(originator,'/actions','POST',ownInput,201)).action.id,own.id);
    const revoked=await admin.from('memberships').update({status:'REVOKED'}).eq('id',limitedMembershipId);assert.ifError(revoked.error);
    await request(originator,'/actions','POST',{...ownInput,idempotencyKey:crypto.randomUUID()},403);

    // Give the isolated ordinary member execution rights, without approval or
    // manager rights. Another executor must not finish Alpha's human attempt.
    const executionPermissions=await admin.from('permissions').select('id').in('key',['work.read','work.execute']);
    assert.ifError(executionPermissions.error);assert.equal(executionPermissions.data.length,2);
    const executionGrants=await admin.from('role_permissions').insert(executionPermissions.data.map(p=>({role_id:limitedRoleId,permission_id:p.id})));
    assert.ifError(executionGrants.error);
    const reactivated=await admin.from('memberships').update({status:'ACTIVE'}).eq('id',limitedMembershipId);assert.ifError(reactivated.error);
    await request(originator,'/operations/work');
    await request(alpha,'/actions/'+workAction.id+'/authorize','POST',{});
    const missingExecutor=await alpha.client.from('action_attempts').insert({organization_id:alpha.org,action_id:workAction.id,attempt_number:2,status:'CREATED',executor_type:'HUMAN',executor_actor_id:null,execution_idempotency_key:crypto.randomUUID()});
    assert.ok(missingExecutor.error);assert.match(missingExecutor.error.message,/HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR/);
    const attempt=(await request(alpha,'/actions/'+workAction.id+'/attempts','POST',{attemptNumber:1,executionIdempotencyKey:crypto.randomUUID()},201)).attempt;
    const attemptPath='/actions/'+workAction.id+'/attempts/'+attempt.id+'/transition';
    await request(alpha,attemptPath,'POST',{status:'EXECUTING'});
    const deniedApi=await request(originator,attemptPath,'POST',{status:'SUCCEEDED'},403);
    assert.equal(deniedApi.code,'HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR');
    const deniedDatabase=await beta.client.from('action_attempts').update({status:'SUCCEEDED',result_code:'FORGED_COMPLETION'}).eq('id',attempt.id).select('id');
    assert.ok(deniedDatabase.error);assert.match(deniedDatabase.error.message,/HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR/);
    const stillExecuting=await admin.from('action_attempts').select('status,executor_actor_id,result_code').eq('id',attempt.id).single();
    assert.ifError(stillExecuting.error);assert.equal(stillExecuting.data.status,'EXECUTING');
    assert.equal(stillExecuting.data.executor_actor_id,alpha.actor);assert.equal(stillExecuting.data.result_code,null);
    const completed=await alpha.client.from('action_attempts').update({status:'SUCCEEDED',result_code:'CI_EXECUTOR_CONFIRMED'}).eq('id',attempt.id).select('status,executor_actor_id').single();
    assert.ifError(completed.error);assert.equal(completed.data.status,'SUCCEEDED');assert.equal(completed.data.executor_actor_id,alpha.actor);
    const terminalEdit=await alpha.client.from('action_attempts').update({status:'FAILED'}).eq('id',attempt.id);
    assert.ok(terminalEdit.error);assert.match(terminalEdit.error.message,/ATTEMPT_TERMINAL_IMMUTABLE/);

  } finally {
    const errors=[];
    if(limitedMembershipId&&fallbackRoleId){
      const revoked=await admin.from('memberships').update({status:'REVOKED',role_id:fallbackRoleId}).eq('id',limitedMembershipId);if(revoked.error)errors.push(revoked.error.message);
      const removed=await admin.from('membership_roles').delete().eq('membership_id',limitedMembershipId).eq('role_id',limitedRoleId);if(removed.error)errors.push(removed.error.message);
    }
    if(limitedRoleId){const removed=await admin.from('roles').delete().eq('id',limitedRoleId);if(removed.error)errors.push(removed.error.message);}
    for(const session of sessions)await session.auth.signOut();
    for(const id of orgs){const result=await admin.from('organizations').update({status:'ARCHIVED'}).eq('id',id);if(result.error)errors.push(result.error.message);}
    for(const id of users){const result=await admin.auth.admin.deleteUser(id);if(result.error)errors.push(result.error.message);}
    assert.deepEqual(errors,[]);
  }
});
