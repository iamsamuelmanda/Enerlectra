import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeOperationPlanner, supportReferenceFromConnectedEvent } from '../server/src/services/nativeOperationPlanner.ts';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const tenant = { actorId:id(1),organizationId:id(2),permissions:['action.create','customer.read','customer.write','communication.read'],
  operatingContext:{capabilities:['CUSTOMER_SUPPORT']} };
const selection = {schemaVersion:1,capabilityKey:'CUSTOMER_SUPPORT',operationKey:'attach_evidence',targetId:id(3)};
const event = {status:'AVAILABLE',event:{id:id(4)},sourceKind:'connected_provider_activity',
  sourceActivity:{occurrence:{source_table:'communication_messages',source_record_id:id(5)},
    record:{id:id(5),direction:'INBOUND',text_body:'untrusted text'}}};
const build = () => createNativeOperationPlanner(new Map([['CUSTOMER_SUPPORT/attach_evidence',{
  prepare: async (context,caseId,input)=>({caseId,organizationId:context.organizationId,evidence:supportReferenceFromConnectedEvent(input)}),
}]]));

test('native planning requires neither Work nor Situation permissions and cannot authorize itself',async()=>{
  const result = await build()(tenant,selection,event);
  assert.deepEqual(result,{sourceEventId:id(4),executionPermitted:false,
    intent:{caseId:id(3),organizationId:id(2),evidence:{kind:'communication.message',id:id(5)}}});
});
test('native targets cannot smuggle Work ids, plug-in fields, or a preauthorized action',async()=>{
  for(const extra of [{workItemId:id(6)},{providerKey:'WHATSAPP'},{approved:true},{evidence:{id:id(7)}}]){
    await assert.rejects(build()(tenant,{...selection,...extra},event),/NATIVE_PLAN_REQUEST_INVALID/);
  }
  await assert.rejects(build()(tenant,{...selection,operationKey:'unregistered'},event),/NATIVE_PLAN_OPERATION_UNAVAILABLE/);
});
test('current grants, capability, and resolved event are required before planning',async()=>{
  await assert.rejects(build()({...tenant,permissions:['work.read']},selection,event),/NATIVE_PLAN_PERMISSION_REQUIRED/);
  await assert.rejects(build()({...tenant,operatingContext:{capabilities:[]}},selection,event),/NATIVE_PLAN_CAPABILITY_NOT_ENABLED/);
  await assert.rejects(build()(tenant,selection,{...event,status:'PROVENANCE_MISMATCH'}),/NATIVE_PLAN_EVENT_REQUIRED/);
  const record = event.sourceActivity.record;
  for(const changed of [{...record,id:id(6)},{...record,direction:'OUTBOUND'}]){
    const changedEvent={...event,sourceActivity:{...event.sourceActivity,record:changed}};
    await assert.rejects(build()(tenant,selection,changedEvent),/NATIVE_PLAN_COMMUNICATION_EVENT_REQUIRED/);
  }
});
