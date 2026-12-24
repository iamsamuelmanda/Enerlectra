import test from 'node:test';
import assert from 'node:assert/strict';
import { getCapabilityInvocationForAction, hasCapabilityInvocationBinding, listRegisteredCapabilityInvocations, resolveCapabilityInvocation, validateCapabilityInvocationTarget, CapabilityInvocationError } from '../server/src/services/capabilityInvocationRegistry.ts';
test('registered capability operation resolves to the existing governed Action contract',()=>{
 const d=resolveCapabilityInvocation({capabilityKey:'enerlectra.work',operationKey:'create_follow_up'},['work.execute']);
 assert.equal(d.actionType,'CREATE_FOLLOW_UP_WORK_ITEM');assert.equal(d.consequenceClass,'OPERATIONAL');
 assert.equal(d.executionBoundary,'ACTION_LEDGER');assert.equal(getCapabilityInvocationForAction(d.actionType)?.operationKey,'create_follow_up');
});
test('unknown provider writes fail closed; a connection is not an invocation grant',()=>{
 assert.throws(()=>resolveCapabilityInvocation({capabilityKey:'google.drive',operationKey:'write_file'},['organization.read']),
 e=>e instanceof CapabilityInvocationError&&e.code==='CAPABILITY_OPERATION_UNAVAILABLE');
 assert.equal(listRegisteredCapabilityInvocations().some(x=>x.capabilityKey.startsWith('google.')),false);
});
test('invocation requires the registered operation permission',()=>{
 assert.throws(()=>resolveCapabilityInvocation({capabilityKey:'enerlectra.work',operationKey:'create_follow_up'},['work.read']),
 e=>e instanceof CapabilityInvocationError&&e.code==='CAPABILITY_PERMISSION_REQUIRED');
});
test('malformed invocation identifiers are rejected',()=>{
 assert.throws(()=>resolveCapabilityInvocation({capabilityKey:'../actions',operationKey:'create_follow_up'},['work.execute']),
 e=>e instanceof CapabilityInvocationError&&e.code==='CAPABILITY_INVOCATION_INVALID');
});

test('registered invocation validates a bounded follow-up target contract', () => {
 const definition=resolveCapabilityInvocation({capabilityKey:'enerlectra.work',operationKey:'create_follow_up'},['work.execute']);
 assert.deepEqual(validateCapabilityInvocationTarget(definition,{workType:'INVESTIGATE',priority:'HIGH',title:'Inspect inverter'}),{workType:'INVESTIGATE',priority:'HIGH',title:'Inspect inverter'});
 assert.throws(()=>validateCapabilityInvocationTarget(definition,{url:'https://example.invalid'}),e=>e instanceof CapabilityInvocationError&&e.code==='CAPABILITY_TARGET_INVALID');
 assert.throws(()=>validateCapabilityInvocationTarget(definition,{priority:'EXTREME'}),e=>e instanceof CapabilityInvocationError&&e.code==='CAPABILITY_TARGET_INVALID');
});
test('execution requires the exact persisted capability and operation binding', () => {
 const definition=resolveCapabilityInvocation({capabilityKey:'enerlectra.work',operationKey:'create_follow_up'},['work.execute']);
 assert.equal(hasCapabilityInvocationBinding({capabilityInvocation:{capabilityKey:'enerlectra.work',operationKey:'create_follow_up',contractVersion:1}},definition),true);
 assert.equal(hasCapabilityInvocationBinding({capabilityInvocation:{capabilityKey:'google.drive',operationKey:'write_file',contractVersion:1}},definition),false);
 assert.equal(hasCapabilityInvocationBinding({},definition),false);
});

test('native customer creation reuses the organisation capability and canonical customer fields',()=>{
 const d=resolveCapabilityInvocation({capabilityKey:'enerlectra.customers',operationKey:'create_customer'},['customer.write','customer.read']);
 assert.equal(d.nativeCapabilityKey,'CUSTOMER_MANAGEMENT');assert.equal(d.actionScope,'ORGANIZATION');
 assert.equal(d.organizationScopeKey,'CUSTOMER_MANAGEMENT');assert.equal(d.actionType,'CREATE_CUSTOMER');
 assert.deepEqual(validateCapabilityInvocationTarget(d,{name:' Acme ',email:' SALES@EXAMPLE.INVALID '}),
  {name:'Acme',email:'sales@example.invalid',phone:'',externalRef:''});
 for(const target of [null,undefined,{},[],{name:'A',organizationId:'foreign'},{name:'A',email:'invalid'},
  {name:'x'.repeat(201)},{name:'A',phone:1234567},{name:'A',externalRef:'x'.repeat(201)}]){
  assert.throws(()=>validateCapabilityInvocationTarget(d,target),e=>e instanceof CapabilityInvocationError&&e.code==='CAPABILITY_TARGET_INVALID');
 }
});
test('native customer creation requires read and write authority together',()=>{
 for(const permissions of [[],['customer.read'],['customer.write']])assert.throws(()=>resolveCapabilityInvocation(
  {capabilityKey:'enerlectra.customers',operationKey:'create_customer'},permissions),e=>e.code==='CAPABILITY_PERMISSION_REQUIRED');
});
test('native Support registration cannot be invoked through the generic action API',()=>{
 const d=getCapabilityInvocationForAction('ATTACH_SUPPORT_EVIDENCE');
 assert.equal(d?.actionScope,'ORGANIZATION');
 assert.equal(d?.internalAdmissionOnly,true);
 assert.equal(hasCapabilityInvocationBinding({capabilityInvocation:{capabilityKey:'enerlectra.support',operationKey:'attach_evidence',contractVersion:1}},d),true);
 assert.throws(()=>resolveCapabilityInvocation({capabilityKey:'enerlectra.support',operationKey:'attach_evidence'},
   ['customer.write','action.create','action.authorize']),{code:'CAPABILITY_OPERATION_UNAVAILABLE'});
});
