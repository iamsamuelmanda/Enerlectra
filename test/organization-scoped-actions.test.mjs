import test from 'node:test';
import assert from 'node:assert/strict';
import {createAction, normalizeActionScope, transitionAction} from '../server/src/services/actions.ts';
import {database} from './helpers/action-ledger-fixture.mjs';

const tenant = {organizationId:'organisation-a', actorId:'actor-a'};
const input = {
  scope:{type:'ORGANIZATION',key:'customer:review'},
  actionType:'REVIEW_CUSTOMER_RECORD', consequenceClass:'OBSERVATIONAL',
  target:{customerId:'customer-a'}, idempotencyKey:'review-request',
};

test('organisation actions use the shared ledger without creating or loading Work',async()=>{
  const db=database();
  const action=await createAction(db,tenant,{...input,organizationId:'forged',requestedByActorId:'forged'});
  assert.equal(action.organization_id,tenant.organizationId);
  assert.equal(action.requested_by_actor_id,tenant.actorId);
  assert.equal(action.scope_type,'ORGANIZATION');
  assert.equal(action.scope_key,'customer:review');
  assert.equal(action.work_item_id,null);
  assert.ok(db.calls.every(call=>call.table==='actions'));
});

test('action targets require one explicit scope and cannot carry forged identity fields',()=>{
  for(const value of [
    {}, {scope:null}, {scope:[]}, {scope:{type:'WORK_ITEM',key:'x'}},
    {scope:{type:'ORGANIZATION',key:''}}, {scope:{type:'ORGANIZATION',key:'x'.repeat(121)}},
    {workItemId:'work',scope:input.scope},
    {scope:{...input.scope,organizationId:'foreign'}},
    {scope:{...input.scope,actorId:'foreign'}},
  ]) assert.throws(()=>normalizeActionScope(value),/ACTION_SCOPE_TARGET_INVALID/);
  assert.deepEqual(normalizeActionScope({scope:{type:'ORGANIZATION',key:' customer:review '}}),input.scope);
  assert.deepEqual(normalizeActionScope({workItemId:' work-a '}),{type:'WORK_ITEM',workItemId:'work-a'});
});

test('new Work-scoped actions retain tenant and current responsibility checks',async()=>{
  for(const work of [
    {id:'work-a',organization_id:'foreign',status:'OPEN'},
    {id:'work-a',organization_id:tenant.organizationId,status:'COMPLETED'},
    {id:'work-a',organization_id:tenant.organizationId,status:'OPEN',assigned_actor_id:'someone-else'},
  ]) {
    const db=database();db.work.push(work);
    await assert.rejects(createAction(db,tenant,{...input,scope:undefined,workItemId:'work-a'}),/WORK_ITEM_/);
    assert.equal(db.actions.length,0);
  }
  const db=database();db.work.push({id:'work-a',organization_id:tenant.organizationId,status:'OPEN',assigned_actor_id:tenant.actorId});
  const action=await createAction(db,tenant,{...input,scope:undefined,workItemId:'work-a'});
  assert.equal(action.scope_type,'WORK_ITEM');assert.equal(action.scope_key,null);
  assert.equal(action.work_item_id,'work-a');
});

test('exact retries recover the same action without repeating effects',async()=>{
  const db=database();const first=await createAction(db,tenant,input);
  db.actions[0].status='SUCCEEDED';
  const retry=await createAction(db,tenant,{...input,target:{customerId:'customer-a'}});
  assert.equal(retry.id,first.id);assert.equal(retry.status,'SUCCEEDED');
  assert.equal(db.actions.length,1);
  assert.equal(db.calls.filter(call=>call.insert).length,1);
  assert.equal(retry.target,undefined,'internal comparison fields are not added to the receipt');
});

test('a key cannot silently identify a different actor, target, scope or operation',async()=>{
  for(const change of [
    {target:{customerId:'customer-b'}}, {actionType:'ANOTHER_OPERATION'},
    {consequenceClass:'FINANCIAL'}, {scope:{type:'ORGANIZATION',key:'another-resource'}},
    {scope:undefined,workItemId:'work-a'},
    {metadata:{capabilityInvocation:{capabilityKey:'other',contractVersion:2}}},
    {metadata:{sourceConversationId:'changed-origin'}},
  ]) {
    const db=database();await createAction(db,tenant,input);
    await assert.rejects(createAction(db,tenant,{...input,...change}),/ACTION_IDEMPOTENCY_CONFLICT/);
    assert.equal(db.actions.length,1);
  }
  const db=database();await createAction(db,tenant,input);
  await assert.rejects(createAction(db,{...tenant,actorId:'another-actor'},input),/ACTION_IDEMPOTENCY_CONFLICT/);
});

test('idempotency recovery stays scoped to the verified organisation',async()=>{
  const db=database();await createAction(db,tenant,input);
  const other=await createAction(db,{...tenant,organizationId:'organisation-b'},input);
  assert.equal(other.organization_id,'organisation-b');assert.equal(db.actions.length,2);
  assert.ok(db.calls.filter(call=>!call.insert).every(call=>call.filters.some(([key])=>key==='organization_id')));
});

test('concurrent insertion recovery applies the same semantic identity checks',async()=>{
  for(const different of [false,true]) {
    const db=database();
    db.race=state=>state.actions.push({id:'race',status:'PROPOSED',organization_id:tenant.organizationId,
      requested_by_actor_id:tenant.actorId,scope_type:'ORGANIZATION',scope_key:input.scope.key,
      work_item_id:null,action_type:input.actionType,consequence_class:input.consequenceClass,
      target:different?{customerId:'different'}:input.target,metadata:{},idempotency_key:input.idempotencyKey});
    if(different) await assert.rejects(createAction(db,tenant,input),/ACTION_IDEMPOTENCY_CONFLICT/);
    else assert.equal((await createAction(db,tenant,input)).id,'race');
    assert.equal(db.actions.length,1);
  }
});

test('invalid scope and request keys stop before persistence',async()=>{
  for(const change of [{scope:{type:'ORGANIZATION',key:''}},{idempotencyKey:123},{idempotencyKey:''},{idempotencyKey:'x'.repeat(201)}]) {
    const db=database();await assert.rejects(createAction(db,tenant,{...input,...change}),/ACTION_.*INVALID/);
    assert.equal(db.calls.length,0);
  }
});


test('requesters can cancel their own organisation proposals without Work execution permission',async()=>{
  const db=database();const action=await createAction(db,tenant,input);
  const result=await transitionAction(db,{...tenant,permissions:['action.create']},action.id,'CANCELLED');
  assert.equal(result.status,'CANCELLED');
});

test('proposal cancellation does not grant execution or Work-scoped transition authority',async()=>{
  for(const change of [{scope_type:'WORK_ITEM',work_item_id:'work-a',scope_key:null},{status:'AUTHORIZED'}]) {
    const db=database();const action=await createAction(db,tenant,input);Object.assign(db.actions[0],change);
    await assert.rejects(transitionAction(db,{...tenant,permissions:['action.create']},action.id,'CANCELLED'),/MISSING_PERMISSION:work.execute/);
    assert.equal(db.calls.filter(call=>call.update).length,0);
  }
  const db=database();const action=await createAction(db,tenant,input);
  await assert.rejects(transitionAction(db,{...tenant,permissions:['action.create']},action.id,'EXECUTING'),/MISSING_PERMISSION:work.execute/);
  assert.equal(db.calls.filter(call=>call.update).length,0);
});


test('an unreadable competing request key returns a conflict without disclosing its action',async()=>{
  const db=database();db.readVisible=row=>row.requested_by_actor_id===tenant.actorId;
  db.race=state=>state.actions.push({id:'private-action',organization_id:tenant.organizationId,
    requested_by_actor_id:'someone-else',idempotency_key:input.idempotencyKey});
  await assert.rejects(createAction(db,tenant,input),/ACTION_IDEMPOTENCY_CONFLICT/);
  assert.equal(db.actions.length,1);
});

test('a Work-linked receipt can be recovered after the source responsibility is complete',async()=>{
  const db=database();db.work.push({id:'work-a',organization_id:tenant.organizationId,status:'OPEN',assigned_actor_id:tenant.actorId});
  const request={...input,scope:undefined,workItemId:'work-a'};
  const first=await createAction(db,tenant,request);db.work[0].status='COMPLETED';
  const before=db.calls.length;
  assert.equal((await createAction(db,tenant,request)).id,first.id);
  assert.ok(db.calls.slice(before).every(call=>call.table==='actions'));
  assert.equal(db.actions.length,1);
});
