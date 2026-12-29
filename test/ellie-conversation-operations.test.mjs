import test from 'node:test';
import assert from 'node:assert/strict';
import {createEllieConversationOperationRegistry,createConversationActionProposalWriter} from '../server/src/services/ellieConversationOperations.ts';
test.beforeEach(() => { process.env.PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED='true'; });
test.afterEach(() => { delete process.env.PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED; });
import {database} from './helpers/action-ledger-fixture.mjs';
import {listRegisteredCapabilityInvocations} from '../server/src/services/capabilityInvocationRegistry.ts';
import {askEllieStructured} from '../enerlectra-core/src/ai/ellie.ts';
const tenant=()=>({organizationId:'org-a',actorId:'actor-a',permissions:['action.create','customer.read','customer.write'],
 operatingContext:{capabilityStatuses:{CUSTOMER_MANAGEMENT:'ENABLED'},policies:{}}});
const context=t=>({organizationId:t.organizationId,actorId:t.actorId,permissions:new Set(t.permissions)});
const source=()=>({organizationId:'org-a',actorId:'actor-a',conversationId:'123e4567-e89b-42d3-a456-426614174000',messageId:'123e4567-e89b-42d3-a456-426614174001'});
const customerDefinition=()=>listRegisteredCapabilityInvocations().find(d=>d.actionType==='CREATE_CUSTOMER');
test('conversation tools project implemented contracts from the existing invocation registry',()=>{
 const t=tenant(),registry=createEllieConversationOperationRegistry(t,async()=>t,async()=>{throw Error('No proposal expected');});
 const tools=registry.toolDefinitions(context(t));assert.deepEqual(tools.map(t=>t.function.name),['create_customer']);
 const canonical=listRegisteredCapabilityInvocations().find(d=>d.actionType==='CREATE_CUSTOMER');
 assert.strictEqual(tools[0].function.parameters,canonical.inputSchema);assert.match(tools[0].function.description,/proposal is not an execution result/i);
 assert.match(tools[0].function.description,/Approval: ALWAYS/);
});
test('a model can propose normalized fields without executing or granting approval',async()=>{
 const t=tenant();let saved;
 const registry=createEllieConversationOperationRegistry(t,async()=>t,async(d,target,current)=>{saved={d,target,current};return {actionId:'proposal-only'};});
 const result=await registry.invoke('create_customer',{name:' Acme ',email:' SALES@EXAMPLE.INVALID '},context(t));
 assert.equal(result.status,'APPROVAL_REQUIRED');assert.equal(result.output.executionOccurred,false);assert.equal(result.output.reviewRequired,true);
 assert.deepEqual(saved.target,{name:'Acme',email:'sales@example.invalid',phone:'',externalRef:''});assert.strictEqual(saved.current,t);
 assert.equal(saved.d.nativeCapabilityKey,'CUSTOMER_MANAGEMENT');
});
test('disabled, unauthorized and policy-blocked operations are absent from model discovery',()=>{
 for(const change of [t=>{t.permissions=['customer.read','customer.write'];},t=>{t.permissions=['action.create','customer.write'];},
  t=>{t.operatingContext.capabilityStatuses.CUSTOMER_MANAGEMENT='DISABLED';},
  t=>{t.operatingContext.policies.ellie_governance={blockedConsequenceClasses:['OPERATIONAL']};}]){
  const t=tenant();change(t);assert.deepEqual(createEllieConversationOperationRegistry(t,async()=>t,async()=>({actionId:'never'})).toolDefinitions(context(t)),[]);
 }
});
test('authority is reloaded after reasoning and before a proposal write',async()=>{
 for(const change of [t=>{t.actorId='other';},t=>{t.organizationId='other';},t=>{t.permissions=['action.create','customer.read'];},
  t=>{t.operatingContext.capabilityStatuses.CUSTOMER_MANAGEMENT='DISABLED';},
  t=>{t.operatingContext.policies.ellie_governance={blockedConsequenceClasses:['OPERATIONAL']};}]){
  const initial=tenant(),current=tenant();change(current);let writes=0;
  const registry=createEllieConversationOperationRegistry(initial,async()=>current,async()=>{writes++;return {actionId:'never'};});
  assert.equal((await registry.invoke('create_customer',{name:'Customer'},context(initial))).status,'DENIED');assert.equal(writes,0);
 }
});
test('model-supplied identity, authority, provider calls and invalid customer fields fail before writes',async()=>{
 const t=tenant();let writes=0;const registry=createEllieConversationOperationRegistry(t,async()=>t,async()=>{writes++;return {actionId:'never'};});
 for(const input of [{name:'Customer',organizationId:'foreign'},{name:'Customer',approved:true},{name:''},{name:'Customer',email:'invalid'},
  {name:'Customer',phone:'-------'},{name:'Customer',url:'https://example.invalid'}])assert.notEqual((await registry.invoke('create_customer',input,context(t))).status,'APPROVAL_REQUIRED');
 assert.equal((await registry.invoke('send_customer_message',{name:'Customer'},context(t))).status,'DENIED');assert.equal(writes,0);
});
test('proposal persistence failure cannot be presented as successful execution',async()=>{
 const t=tenant(),registry=createEllieConversationOperationRegistry(t,async()=>t,async()=>{throw Error('lost proposal response');});
 const r=await registry.invoke('create_customer',{name:'Customer'},context(t));assert.equal(r.status,'FAILED');assert.equal(r.errorCode,'ELLIE_OPERATION_PROPOSAL_NOT_CONFIRMED');
});
test('conversation proposals persist in the shared Action ledger with trusted origin and no Work',async()=>{
 const db=database(),writer=createConversationActionProposalWriter(db,source());
 const r=await writer.writeProposal(customerDefinition(),{name:' Acme ',email:' SALES@EXAMPLE.INVALID '},tenant());
 assert.equal(r.actionId,db.actions[0].id);assert.equal(db.actions[0].scope_type,'ORGANIZATION');assert.equal(db.actions[0].scope_key,'CUSTOMER_MANAGEMENT');assert.equal(db.actions[0].work_item_id,null);
 assert.equal(db.actions[0].requested_by_actor_id,'actor-a');assert.equal(db.actions[0].metadata.sourceConversationId,source().conversationId);assert.equal(db.actions[0].metadata.sourceMessageId,source().messageId);
 assert.deepEqual(db.actions[0].target,{name:'Acme',email:'sales@example.invalid',phone:'',externalRef:''});assert.ok(db.calls.every(c=>c.table==='actions'));
 assert.equal(writer.getProposals()[0].executionOccurred,false);assert.equal(db.actions[0].status,'PROPOSED');
});
test('duplicate tool calls and a restarted request recover one immutable proposal',async()=>{
 const db=database(),writer=createConversationActionProposalWriter(db,source());
 const a=await writer.writeProposal(customerDefinition(),{name:' Customer '},tenant());
 const b=await writer.writeProposal(customerDefinition(),{name:'Customer'},tenant());
 const c=await createConversationActionProposalWriter(db,source()).writeProposal(customerDefinition(),{name:'Customer'},tenant());
 const upper=source();upper.conversationId=upper.conversationId.toUpperCase();upper.messageId=upper.messageId.toUpperCase();
 const d=await createConversationActionProposalWriter(db,upper).writeProposal(customerDefinition(),{name:'Customer'},tenant());assert.equal(d.actionId,a.actionId);
 assert.equal(a.actionId,b.actionId);assert.equal(b.actionId,c.actionId);assert.equal(db.actions.length,1);assert.equal(writer.getProposals().length,1);
});
test('changed retry targets and conversation origins cannot repurpose an existing Action',async()=>{
 const db=database();await createConversationActionProposalWriter(db,source()).writeProposal(customerDefinition(),{name:'Customer'},tenant());
 const retry=createConversationActionProposalWriter(db,source());
 await assert.rejects(retry.writeProposal(customerDefinition(),{name:'Different'},tenant()),/ACTION_IDEMPOTENCY_CONFLICT/);
 await assert.rejects(retry.writeProposal(customerDefinition(),{name:'Third'},tenant()),/ACTION_IDEMPOTENCY_CONFLICT/);
 await assert.rejects(createConversationActionProposalWriter(db,{...source(),conversationId:'123e4567-e89b-42d3-a456-426614174002'}).writeProposal(customerDefinition(),{name:'Customer'},tenant()),/ACTION_IDEMPOTENCY_CONFLICT/);
 assert.equal(db.actions.length,1);assert.equal(db.actions[0].target.name,'Customer');
});
test('proposal writer remains bounded and rejects a mismatched source identity before writes',async()=>{
 const db=database(),writer=createConversationActionProposalWriter(db,source());
 await assert.rejects(writer.writeProposal(customerDefinition(),{name:'Customer'},{...tenant(),actorId:'foreign'}),/AUTHORITY_CHANGED/);
 for(let i=0;i<8;i++)await writer.writeProposal(customerDefinition(),{name:'Customer '+i},tenant());
 await assert.rejects(writer.writeProposal(customerDefinition(),{name:'Customer 9'},tenant()),/PROPOSAL_LIMIT_REACHED/);assert.equal(db.actions.length,8);
});
test('the existing structured Ellie entry uses the existing reasoning loop for native proposals',async()=>{
 const changes={PLATFORM_ELLIE_INFERENCE_PROVIDER:'openai_compatible',PLATFORM_ELLIE_INFERENCE_BASE_URL:'http://localhost:11434/v1/chat/completions',PLATFORM_ELLIE_MODEL:'local-test-model',PLATFORM_ELLIE_COUNCIL_ENABLED:'false'};
 const saved=new Map(Object.keys(changes).map(k=>[k,process.env[k]]));const originalFetch=globalThis.fetch;
 let requests=0,proposals=0;const t=tenant(),db=database(),writer=createConversationActionProposalWriter(db,source());
 const registry=createEllieConversationOperationRegistry(t,async()=>t,async(d,input,current)=>{proposals++;return writer.writeProposal(d,input,current);});
 const final={summary:'The customer details are ready for review.',rationale:'A proposal was recorded. Approval and execution have not happened.',recommendationType:'NO_ACTION',confidence:0.8,evidenceUsed:[],targetResourceIds:[]};
 try{
  Object.assign(process.env,changes);
  globalThis.fetch=async(url,options)=>{
   assert.equal(String(url),changes.PLATFORM_ELLIE_INFERENCE_BASE_URL);const body=JSON.parse(options.body);requests++;
   if(requests===1){assert.equal(body.tools[0].function.name,'create_customer');return Response.json({choices:[{message:{role:'assistant',content:'',tool_calls:[{id:'call-1',type:'function',function:{name:'create_customer',arguments:JSON.stringify({name:'Customer'})}}]}}]});}
   const result=JSON.parse(body.messages.find(m=>m.role==='tool').content);assert.equal(result.status,'APPROVAL_REQUIRED');assert.equal(result.output.executionOccurred,false);
   return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(final)}}]});
  };
  const result=await askEllieStructured('Prepare a customer called Customer.','{}',{registry,context:context(t)});
  assert.equal(result.summary,final.summary);assert.equal(requests,2);assert.equal(proposals,1);
  assert.equal(db.actions.length,1);assert.equal(db.actions[0].status,'PROPOSED');assert.equal(db.actions[0].metadata.sourceMessageId,source().messageId);
  assert.ok(db.calls.every(c=>c.table==='actions'),'the reasoning loop cannot create customer or Work records');
 }finally{globalThis.fetch=originalFetch;for(const [key,value] of saved){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});

test('with rollout unset, ordinary conversation exposes no unlaunchable write tools',()=>{
 delete process.env.PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED;
 const t=tenant(), registry=createEllieConversationOperationRegistry(t,async()=>{throw Error('Do not reload authority when disabled');},async()=>{throw Error('Do not write when disabled');});
 assert.deepEqual(registry.toolDefinitions(context(t)),[]);
});

test('ordinary conversation may ask a connected app to read, and is never offered a change',async()=>{
 const t=tenant();t.permissions=[...new Set([...t.permissions,'recommendation.generate'])];let reads=0;
 const registry=createEllieConversationOperationRegistry(t,async()=>t,async()=>{throw Error('Nothing may be proposed');},
  [{appName:'Site notes',toolName:'find_note',description:'Find a note.',inputSchema:{type:'object'},run:async()=>{reads++;return {text:'Gate code changed'};}}],{readOnly:true});
 const offered=registry.toolDefinitions(context(t)).map(tool=>tool.function.name);
 assert.equal(offered.length,1);assert.match(offered[0],/find_note/);
 assert.equal((await registry.invoke(offered[0],{},context(t))).status,'SUCCEEDED');assert.equal(reads,1);
 assert.equal((await registry.invoke('create_customer',{name:'Acme'},context(t))).status,'DENIED');
});
