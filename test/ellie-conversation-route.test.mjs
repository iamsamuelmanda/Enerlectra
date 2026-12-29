// Ellie conversation and explicit action flow.
//
// Ordinary conversation is read-only: it writes only the caller's own chat
// history and it never offers the model a mutation tool. A proposal is created
// only by the separate explicit action flow, and the caller's authority is
// re-checked immediately before any proposal can be saved.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createEllieRouter} from '../server/src/routes/ellie.ts';
import {conversationRecordLookup} from '../server/src/platform/intelligence/conversation-record-lookup.ts';

const org=crypto.randomUUID(),actor=crypto.randomUUID(),conversation=crypto.randomUUID();

function fixture(){
 const rows={actors:[{id:actor,auth_user_id:'user',status:'ACTIVE'}],memberships:[{id:'member',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'member',role_id:'role',roles:{key:'OPERATOR'}}],
  role_permissions:['recommendation.generate','customer.read','customer.write','action.create'].map(key=>({role_id:'role',permissions:{key}})),organization_capabilities:[{organization_id:org,capability_key:'CUSTOMER_MANAGEMENT',status:'ENABLED',configuration:{}}],
  ellie_conversations:[{id:conversation,organization_id:org,actor_id:actor,status:'ACTIVE',archived_at:null}],ellie_conversation_messages:[],actions:[]};
 let clock=0;
 const db={rows,writes:[],auth:{getUser:async()=>({data:{user:{id:'user'}},error:null})},from(table){
  const filters=[];let values=null,update=null,single=false,ordering=null,bound=null;
  const value=(r,k)=>k.includes('->>')?r[k.split('->>')[0]]?.[k.split('->>')[1]]:r[k];
  const matches=r=>filters.every(f=>f(r));
  const run=()=>{
   if(table==='integration_connections' && db.failConnectionLookup){db.failedConnectionReads++;return {data:null,error:{message:'Synthetic lookup failure'},count:null};}
   let data=(rows[table]??[]).filter(matches);
   if(values){assert.equal(table,'ellie_conversation_messages');const row={id:crypto.randomUUID(),created_at:new Date(Date.UTC(2026,11,4,10,0,clock++)).toISOString(),...values};(rows[table]??=[]).push(row);db.writes.push({table,row});data=[row];}
   if(update){for(const row of data)Object.assign(row,update);db.writes.push({table,update});}
   if(ordering){const [key,ascending]=ordering;data=data.slice().sort((a,b)=>String(a[key]).localeCompare(String(b[key]))*(ascending?1:-1));}
   if(bound!==null)data=data.slice(0,bound);
   return {data:single?(data[0]??null):data,error:null,count:data.length};
  };
  const q={select(){return q;},eq(k,v){filters.push(r=>value(r,k)===v);return q;},is(k,v){filters.push(r=>(value(r,k)??null)===v);return q;},in(k,v){filters.push(r=>v.includes(value(r,k)));return q;},
   or(value){
    const clauses=[...value.matchAll(/([a-z_]+)\.ilike\.("(?:[^"\\]|\\.)*")(?=,|$)/g)];
    assert.ok(clauses.length,'expected quoted case-insensitive search fields');
    filters.push(row=>clauses.some(([,key,pattern])=>{
      const searched=JSON.parse(pattern).toLowerCase(), stored=String(row[key]??'').toLowerCase();
      return searched.startsWith('%')&&searched.endsWith('%')?stored.includes(searched.slice(1,-1)):stored===searched;
    }));
    return q;
   },contains(k,v){filters.push(r=>Object.entries(v).every(([key,val])=>r[k]?.[key]===val));return q;},textSearch(){return q;},order(k,o={ascending:true}){ordering=[k,o.ascending!==false];return q;},limit(n){bound=n;return q;},
   insert(v){values=v;return q;},update(v){update=v;return q;},maybeSingle(){single=true;return Promise.resolve(run());},single(){single=true;return Promise.resolve(run());},then(resolve,reject){return Promise.resolve(run()).then(resolve,reject);}};return q;
 }};
 return db;
}

function request(db,url,body,infer,query={}){const headers={authorization:'Bearer fixture-token','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createEllieRouter(db,infer).handle({method:body===undefined?'GET':'POST',url,headers,body,query,header:k=>headers[k.toLowerCase()]},{set(){return this;},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}

async function transport(db,fn){
 const env={PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED:'true',SUPABASE_URL:'https://supabase.example.invalid',SUPABASE_ANON_KEY:'fixture-anon-key',PLATFORM_ELLIE_INFERENCE_PROVIDER:'openai_compatible',PLATFORM_ELLIE_INFERENCE_BASE_URL:'http://localhost:11434/v1/chat/completions',PLATFORM_ELLIE_MODEL:'test-model',PLATFORM_ELLIE_COUNCIL_ENABLED:'false',CF_ACCOUNT_ID:'fixture-account',CF_API_TOKEN:'fixture-only-non-secret'};
 const saved=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]])),original=globalThis.fetch;
 const state={calls:0,restWrites:0,toolResults:[],failReply:false,onModel:null,mode:'action'};
 Object.assign(process.env,env);
 const final={summary:'The details are ready for review.',rationale:'This is a proposal. No customer has been created.',recommendationType:'NO_ACTION',confidence:0.8,evidenceUsed:[],targetResourceIds:[]};
 globalThis.fetch=async(url,options={})=>{
  const uri=new URL(String(url));
  if(uri.host==='supabase.example.invalid'){
   assert.equal(uri.pathname,'/rest/v1/actions','only the shared Action ledger may be written by an explicit action flow');
   const headers=new Headers(options.headers);assert.equal(headers.get('authorization'),'Bearer fixture-token','writes must use the caller’s RLS identity');
   if(options.method==='POST'){
    const row=JSON.parse(options.body);assert.equal(row.organization_id,org);assert.equal(row.requested_by_actor_id,actor);
    const action={id:crypto.randomUUID(),status:'PROPOSED',created_at:new Date().toISOString(),...row};db.rows.actions.push(action);state.restWrites++;
    return Response.json(action,{status:201});
   }
   assert.equal(options.method,'GET');const key=uri.searchParams.get('idempotency_key').slice(3);assert.equal(uri.searchParams.get('organization_id'),'eq.'+org);
   return Response.json(db.rows.actions.find(a=>a.organization_id===org&&a.idempotency_key===key)??null);
  }
  const restricted=db.failConnectionLookup||(db.rows.integration_connections??[]).some(row=>row.organization_id===org&&row.provider_key==='GOOGLE_WORKSPACE');
  const expected=restricted?'https://api.cloudflare.com/client/v4/accounts/fixture-account/ai/v1/chat/completions':env.PLATFORM_ELLIE_INFERENCE_BASE_URL;
  assert.equal(String(url),expected,'unknown or Google-derived data must not reach the alternative endpoint');state.calls++;
  const body=JSON.parse(options.body),tool=body.messages.find(m=>m.role==='tool');
  if(tool){state.toolResults.push(JSON.parse(tool.content));if(state.failReply)throw Error('Simulated inference reply failure');return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(final)}}]});}
  if(state.onModel)state.onModel(body);
  if(state.mode==='chat'){
   assert.equal(body.tools,undefined,'ordinary conversation must not offer the model a mutation tool');
   return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(final)}}]});
  }
  assert.deepEqual(body.tools.map(t=>t.function.name),['create_customer']);
  return Response.json({choices:[{message:{role:'assistant',content:'',tool_calls:[{id:'call-native',type:'function',function:{name:'create_customer',arguments:JSON.stringify({name:' Acme ',email:' SALES@EXAMPLE.INVALID '})}}]}}]});
 };
 try{await fn(state);}finally{globalThis.fetch=original;for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}

test('ordinary conversation writes only chat history and offers no mutation tool',async()=>{
 const db=fixture();await transport(db,async state=>{
  state.mode='chat';
  const r=await request(db,'/ellie',{conversationId:conversation,message:'Prepare a customer named Acme.'});
  assert.equal(r.status,200,JSON.stringify(r.data));
  assert.equal(r.data.recommendation,null);
  assert.equal(r.data.nativeActionProposals,undefined,'ordinary conversation must not report proposals');
  assert.equal(state.restWrites,0,'ordinary conversation must not write the Action ledger');
  assert.equal(state.toolResults.length,0);
  assert.ok(db.writes.every(w=>['ellie_conversation_messages','ellie_conversations'].includes(w.table)));
 });
});

test('the explicit action flow records an RLS-bound proposal and restores its ledger reference without executing',async()=>{
 const db=fixture();await transport(db,async state=>{
  state.mode='chat';const chat=await request(db,'/ellie',{conversationId:conversation,message:'Prepare a customer named Acme.'});
  assert.equal(chat.status,200,JSON.stringify(chat.data));state.mode='action';
  const messageId=db.rows.ellie_conversation_messages[0].id;
  assert.equal(state.restWrites,0,'the conversation turn must not write the Action ledger');

  const r=await request(db,'/ellie/proposals',{conversationId:conversation,messageId});
  assert.equal(r.status,200,JSON.stringify(r.data));
  assert.equal(r.data.nativeActionProposals.length,1);
  assert.equal(state.toolResults[0].status,'APPROVAL_REQUIRED');
  assert.equal(state.restWrites,1,'exactly one Action may be recorded');

  const action=db.rows.actions[0];
  assert.equal(action.status,'PROPOSED');assert.equal(action.work_item_id,null);
  assert.deepEqual(action.target,{name:'Acme',email:'sales@example.invalid',phone:'',externalRef:''});
  assert.equal(action.metadata.sourceMessageId,messageId);
  assert.equal(action.metadata.sourceConversationId,conversation);

  // Read permission is a separate condition from the ability to ask a new question.
  db.rows.role_permissions.push({role_id:'role',permissions:{key:'recommendation.read'}});
  const history=await request(db,`/ellie/conversations/${conversation}/messages`);
  assert.equal(history.status,200);
  assert.deepEqual(history.data.messages[0].metadata.nativeActionIds,[action.id]);
  assert.deepEqual(history.data.messages[1].metadata.nativeActionIds,[],'render one review card at the originating message');
 });
});

test('the explicit action flow rechecks activation and generation authority before writing',async()=>{
 for(const change of [db=>{db.rows.organization_capabilities[0].status='DISABLED';},db=>{db.rows.role_permissions=db.rows.role_permissions.filter(p=>p.permissions.key!=='recommendation.generate');}]){
  const db=fixture();await transport(db,async state=>{
   state.mode='chat';const chat=await request(db,'/ellie',{conversationId:conversation,message:'Prepare Acme.'});
   assert.equal(chat.status,200,JSON.stringify(chat.data));state.mode='action';
   const messageId=db.rows.ellie_conversation_messages[0].id;
   state.onModel=()=>change(db);
   const r=await request(db,'/ellie/proposals',{conversationId:conversation,messageId});
   assert.equal(r.status,200,JSON.stringify(r.data));
   assert.equal(state.toolResults[0].status,'DENIED');
   assert.deepEqual(r.data.nativeActionProposals,[]);
   assert.equal(state.restWrites,0,'a denied proposal must not be recorded');
  });
 }
});

test('the explicit action flow refuses a foreign conversation, a foreign message and an unanswered message',async()=>{
 const db=fixture();await transport(db,async state=>{
  state.mode='chat';const chat=await request(db,'/ellie',{conversationId:conversation,message:'Prepare Acme.'});
  assert.equal(chat.status,200,JSON.stringify(chat.data));state.mode='action';
  const messageId=db.rows.ellie_conversation_messages[0].id;

  const foreignConversation=await request(db,'/ellie/proposals',{conversationId:crypto.randomUUID(),messageId});
  assert.equal(foreignConversation.status,404);
  assert.equal(foreignConversation.data.code,'ELLIE_CONVERSATION_NOT_FOUND');

  const foreignMessage=await request(db,'/ellie/proposals',{conversationId:conversation,messageId:crypto.randomUUID()});
  assert.equal(foreignMessage.status,404);
  assert.equal(foreignMessage.data.code,'ELLIE_MESSAGE_NOT_FOUND');

  db.rows.ellie_conversation_messages[0].metadata.deliveryStatus='PENDING';
  const unanswered=await request(db,'/ellie/proposals',{conversationId:conversation,messageId});
  assert.equal(unanswered.status,409);
  assert.equal(unanswered.data.code,'ELLIE_MESSAGE_NOT_READY');

  assert.equal(state.restWrites,0);
 });
});

test('archiving a conversation during reasoning prevents a new proposal',async()=>{
 const db=fixture();await transport(db,async state=>{
  state.mode='chat';const chat=await request(db,'/ellie',{conversationId:conversation,message:'Prepare Acme.'});
  assert.equal(chat.status,200,JSON.stringify(chat.data));state.mode='action';
  const messageId=db.rows.ellie_conversation_messages[0].id;
  state.onModel=()=>{db.rows.ellie_conversations[0].archived_at=new Date().toISOString();};
  const r=await request(db,'/ellie/proposals',{conversationId:conversation,messageId});
  assert.equal(r.status,200,JSON.stringify(r.data));
  assert.equal(state.toolResults[0].status,'DENIED');
  assert.equal(state.restWrites,0);
 });
});

test('ordinary conversation does not require a mutation client at all',async()=>{
 const db=fixture();db.rows.organization_capabilities[0].status='DISABLED';
 await transport(db,async state=>{
  state.mode='chat';
  delete process.env.SUPABASE_URL;delete process.env.SUPABASE_ANON_KEY;
  const r=await request(db,'/ellie',{conversationId:conversation,message:'What can we work on today?'});
  assert.equal(r.status,200,JSON.stringify(r.data));
  assert.equal(r.data.recommendation,null);
  assert.equal(state.restWrites,0);
 },'chat');
});

test('reload returns the latest 200 messages and excludes stale or foreign proposal references',async()=>{
 const db=fixture();db.rows.role_permissions.push({role_id:'role',permissions:{key:'recommendation.read'}});
 for(let i=0;i<205;i++)db.rows.ellie_conversation_messages.push({id:crypto.randomUUID(),organization_id:org,conversation_id:conversation,role:'USER',content:String(i),created_at:new Date(1700000000000+i*1000).toISOString(),metadata:{nativeActionIds:['forged-stale-id']}});
 const recent=db.rows.ellie_conversation_messages.at(-1),binding={capabilityInvocation:{capabilityKey:'enerlectra.customers',operationKey:'create_customer',contractVersion:1},proposalSource:'ELLIE_CONVERSATION',sourceConversationId:conversation,sourceMessageId:recent.id};
 const action={id:crypto.randomUUID(),organization_id:org,requested_by_actor_id:actor,action_type:'CREATE_CUSTOMER',scope_type:'ORGANIZATION',scope_key:'CUSTOMER_MANAGEMENT',work_item_id:null,consequence_class:'OPERATIONAL',metadata:binding};
 db.rows.actions.push(action,{...action,id:'foreign-actor',requested_by_actor_id:'foreign'},{...action,id:'foreign-org',organization_id:'foreign'},{...action,id:'wrong-conversation',metadata:{...binding,sourceConversationId:crypto.randomUUID()}});
 db.rows.organization_capabilities[0].status='DISABLED';
 const r=await request(db,`/ellie/conversations/${conversation}/messages`);assert.equal(r.status,200);assert.equal(r.data.messages.length,200);assert.equal(r.data.messages[0].content,'5');assert.equal(r.data.messages.at(-1).content,'204');assert.deepEqual(r.data.messages.at(-1).metadata.nativeActionIds,[action.id]);assert.deepEqual(r.data.messages[0].metadata.nativeActionIds,[]);
 db.rows.role_permissions=db.rows.role_permissions.filter(p=>p.permissions.key!=='customer.read');const revoked=await request(db,`/ellie/conversations/${conversation}/messages`);assert.deepEqual(revoked.data.messages.at(-1).metadata.nativeActionIds,[]);
});


test('rollout off leaves normal chat usable and refuses proposal before model or Action writes',async()=>{
 const db=fixture();await transport(db,async state=>{
  delete process.env.PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED;
  state.mode='chat';
  const chat=await request(db,'/ellie',{conversationId:conversation,message:'What can I do in this workspace?'});
  assert.equal(chat.status,200,JSON.stringify(chat.data));assert.ok(state.calls>0);
  const modelCalls=state.calls;
  const r=await request(db,'/ellie/proposals',{conversationId:conversation,messageId:db.rows.ellie_conversation_messages[0].id});
  assert.equal(r.status,503);assert.equal(r.data.code,'ELLIE_REQUEST_ROLLOUT_PAUSED');
  assert.equal(state.calls,modelCalls);assert.equal(state.restWrites,0);
  db.rows.role_permissions.push({role_id:'role',permissions:{key:'recommendation.read'}});
  const history=await request(db,`/ellie/conversations/${conversation}/messages`);
  assert.equal(history.status,200);assert.equal(history.data.canProposeNative,false);
 });
});

test('conversation still answers without a readiness claim when connection reads fail',async()=>{
 const db=fixture();db.failConnectionLookup=true;db.failedConnectionReads=0;
 db.rows.role_permissions.push({role_id:'role',permissions:{key:'communication.read'}});
 await transport(db,async state=>{
  state.mode='chat';
  state.onModel=body=>{
   const prompt=body.messages.map(message=>message.content).join('\n');
   assert.match(prompt,/"connectedToolGuidance"\s*:\s*\{/);
   assert.match(prompt,/"status"\s*:\s*"UNAVAILABLE"/);
   assert.match(prompt,/Connection readiness could not be checked/);
  };
  const r=await request(db,'/ellie',{conversationId:conversation,message:'Can I use WhatsApp to help with this customer?'});
  assert.equal(r.status,200,JSON.stringify(r.data));
  assert.ok(db.failedConnectionReads>=1);
  assert.equal(state.calls,1);
  assert.equal(state.restWrites,0);
 });
});

test('a Google-connected workspace sends conversation inference only to the reviewed direct endpoint',async()=>{
 const db=fixture();db.rows.integration_connections=[{id:crypto.randomUUID(),organization_id:org,provider_key:'GOOGLE_WORKSPACE',status:'REVOKED'}];
 await transport(db,async state=>{
  state.mode='chat';
  const r=await request(db,'/ellie',{conversationId:conversation,message:'What work is outstanding?'});
  assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(state.calls,1);
 });
});

test('unknown connection provenance fails closed when the reviewed inference service is unavailable',async()=>{
 const db=fixture();db.failConnectionLookup=true;db.failedConnectionReads=0;
 await transport(db,async state=>{
  state.mode='chat';delete process.env.CF_API_TOKEN;
  const r=await request(db,'/ellie',{conversationId:conversation,message:'What work is outstanding?'});
  assert.equal(r.status,503);assert.equal(r.data.code,'ELLIE_PROVIDER_NOT_CONFIGURED');assert.equal(state.calls,0);
 });
});

test('explicit record phrases do not turn action or analysis requests into lookups',()=>{
 assert.deepEqual(conversationRecordLookup('Can you find the asset serial number INV-180, please?'),{kind:'asset',query:'INV-180'});
 assert.deepEqual(conversationRecordLookup('Look up site: “Kabwe North”'),{kind:'site',query:'Kabwe North'});
 assert.deepEqual(conversationRecordLookup('Show me payment reference PAY-301?'),{kind:'payment',query:'PAY-301'});
 assert.deepEqual(conversationRecordLookup('Show me recent workspace activity'),{kind:'activity',query:''});
 assert.equal(conversationRecordLookup('Create a customer named Acme'),null);
 assert.equal(conversationRecordLookup('The customer needs help'),null);
 assert.equal(conversationRecordLookup('How many payments were missed this month?'),null);
 assert.equal(conversationRecordLookup('Show me payment totals for this month'),null);
 assert.equal(conversationRecordLookup('Show me customer activity for Acme'),null);
 assert.equal(conversationRecordLookup('Show customer Acme’s payment history'),null);
 assert.equal(conversationRecordLookup('What happened to customer Acme?'),null);
 assert.deepEqual(conversationRecordLookup('Find customer: "Total Solar"'),{kind:'customer',query:'Total Solar'});
});

test('signed-in Ellie route uses authoritative record search and rechecks exact saved links',async()=>{
 const db=fixture();
 const NOW='2026-12-11T18:05:00.000Z';
 const otherOrg=crypto.randomUUID();
 const ids={asset:crypto.randomUUID(),site:crypto.randomUUID(),customer:crypto.randomUUID(),payment:crypto.randomUUID(),activity:crypto.randomUUID()};
 for(const key of ['recommendation.read','asset.read','site.read','organization.manage'])db.rows.role_permissions.push({role_id:'role',permissions:{key}});
 for(const capability_key of ['SITE_MANAGEMENT','PAYMENT_RECONCILIATION'])db.rows.organization_capabilities.push({organization_id:org,capability_key,status:'ENABLED',configuration:{}});
 db.rows.assets=[{id:crypto.randomUUID(),organization_id:otherOrg,serial_number:'INV-180',manufacturer:'Other tenant'},
   ...Array.from({length:110},(_,i)=>({id:crypto.randomUUID(),organization_id:org,serial_number:'FRESH-'+i,created_at:NOW})),
   {id:ids.asset,organization_id:org,serial_number:'INV-180',manufacturer:'Older inverter',created_at:'2025-12-11T00:00:00.000Z',status:'ACTIVE'}];
 db.rows.sites=[{id:ids.site,organization_id:org,name:'Kabwe North',created_at:NOW,status:'ACTIVE'}];
 db.rows.customers=[{id:ids.customer,organization_id:org,name:'Acme Solar',created_at:NOW,email:'ops@example.invalid',status:'ACTIVE'}];
 db.rows.payment_reconciliation_cases=[{id:ids.payment,organization_id:org,title:'Local payment check',provider_transaction_reference:'PAY-301',created_at:NOW,status:'OPEN'}];
 db.rows.capability_operation_events=[{id:ids.activity,organization_id:org,capability_key:'PAYMENT_RECONCILIATION',record_id:ids.payment,event_type:'CASE_OPENED',occurred_at:NOW,payload:{privateNotes:'Never return event payload'}}];
 const infer=async()=>{throw Error('Explicit record lookup must not call the model');};
 const messages=[
  ['Find asset serial INV-180','asset','/workspace/capabilities/SITE_MANAGEMENT?assetId='+ids.asset],
  ['Find site named Kabwe North','site','/workspace/capabilities/SITE_MANAGEMENT?siteId='+ids.site],
  ['Look up customer email ops@example.invalid','customer','/workspace/customers/'+ids.customer],
  ['Show payment reference PAY-301','payment','/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+ids.payment],
  ['What changed recently?','activity','/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+ids.payment],
 ];
 for(const [message,kind,href] of messages){
  const {status,data}=await request(db,'/ellie',{conversationId:conversation,message,recordLinks:true},infer);
  assert.equal(status,200,JSON.stringify(data));
  assert.equal(data.recommendation,null);
  assert.equal(data.sources.length,1);
  assert.equal(data.sources[0].id,ids[kind]);
  assert.equal(data.sources[0].href,href);
  assert.doesNotMatch(JSON.stringify(data),/Other tenant|Never return event payload/);
  if(kind==='payment')assert.match(data.inference.rationale,/not independent confirmation/);
 }
 // An ordinary model answer cannot turn arbitrary IDs into visibility lookups.
 db.rows.ellie_conversation_messages.push({id:crypto.randomUUID(),organization_id:org,conversation_id:conversation,
  role:'ASSISTANT',content:'Unverified model citation',metadata:{evidenceUsed:['visibility:asset:'+ids.asset]},created_at:NOW});
 const historyUrl='/ellie/conversations/'+conversation+'/messages';
 const legacy=await request(db,historyUrl);
 assert.equal(legacy.status,200);assert.equal(legacy.data.messages.flatMap(m=>m.sources).length,0);
 const readable=await request(db,historyUrl,undefined,undefined,{recordLinks:'1'});
 assert.equal(readable.status,200);
 assert.equal(readable.data.messages.filter(m=>m.role==='ASSISTANT').flatMap(m=>m.sources).length,5);
 assert.equal(readable.data.messages.filter(m=>m.role==='USER'&&m.metadata.recordLookup===true).length,5);
 await transport(db,async state=>{
  const messageId=readable.data.messages.find(m=>m.role==='USER'&&m.metadata.recordLookup===true).id;
  const proposal=await request(db,'/ellie/proposals',{conversationId:conversation,messageId},infer);
  assert.equal(proposal.status,409);
  assert.equal(proposal.data.code,'ELLIE_LOOKUP_READ_ONLY');
  assert.equal(state.calls,0);
  assert.equal(state.restWrites,0);
 });
 assert.ok(db.rows.ellie_conversation_messages.filter(row=>row.role==='ASSISTANT').every(row=>!/Older inverter|Kabwe North|Acme Solar|PAY-301|Local payment check/.test(JSON.stringify(row))));
 db.rows.role_permissions=db.rows.role_permissions.filter(row=>!['asset.read','organization.manage'].includes(row.permissions.key));
 const revoked=await request(db,historyUrl,undefined,undefined,{recordLinks:'1'});
 assert.equal(revoked.status,200);
 assert.deepEqual(revoked.data.messages.filter(m=>m.role==='ASSISTANT').flatMap(m=>m.sources.map(x=>x.kind)),['site','customer']);
 assert.equal(revoked.data.messages.filter(m=>m.sourcesUnavailable).length,3);
 assert.equal(db.rows.actions.length,0);
});


test('bare serial lookup cites authoritative exact asset ahead of six customer substrings',async()=>{
 const db=fixture(), asset=crypto.randomUUID();
 db.rows.role_permissions.push({role_id:'role',permissions:{key:'asset.read'}});
 db.rows.customers=Array.from({length:6},(_,i)=>({id:crypto.randomUUID(),organization_id:org,name:'Customer with SN-98 case '+i}));
 db.rows.assets=[{id:asset,organization_id:org,serial_number:'SN-98',manufacturer:'Exact inverter'}];
 const infer=async()=>{throw Error('Exact lookup must not call the model');};
 const {status,data}=await request(db,'/ellie',{message:'Find sn-98',recordLinks:true},infer);
 assert.equal(status,200);
 assert.equal(data.sources.length,6);
 assert.equal(data.sources[0].id,asset);
 assert.equal(data.inference.evidenceUsed[0],'visibility:asset:'+asset);
});

test('aggregate and customer history questions reach ordinary Ellie inference',async()=>{
 const db=fixture();
 const normal=[];
 const infer=async message=>{
  normal.push(message);
  return {summary:'Ordinary reply',rationale:'Uses the regular conversation context.',recommendationType:'NO_ACTION',confidence:0.8,evidenceUsed:[],targetResourceIds:[]};
 };
 for(const message of ['Show me payment totals for this month','Show me customer activity for Acme']){
  const {status,data}=await request(db,'/ellie',{message,recordLinks:true},infer);
  assert.equal(status,200);
  assert.equal(data.inference.summary,'Ordinary reply');
 }
 assert.deepEqual(normal,['Show me payment totals for this month','Show me customer activity for Acme']);
});

test('a named alert status question reads only the exact native record and keeps fresh guidance outside history prose',async()=>{
 const db=fixture(), alert=crypto.randomUUID(), stale=crypto.randomUUID();
 const title='QA reported inverter alert';
 const question='What is the current status and next step for '+title+'?';
 for(const key of ['recommendation.read','situation.read','work.read','work.execute','work.assign'])db.rows.role_permissions.push({role_id:'role',permissions:{key}});
 db.rows.organization_capabilities.push({organization_id:org,capability_key:'MONITORING',status:'ENABLED',configuration:{}});
 db.rows.work_items=[{id:stale,organization_id:org,title:'Old completed inverter follow-up',status:'COMPLETED'}];
 db.rows.monitoring_alerts=[{id:alert,organization_id:org,title,status:'OPEN',owner_id:null},
  {id:crypto.randomUUID(),organization_id:org,title:title+' – older',status:'CLOSED',owner_id:null},
  {id:crypto.randomUUID(),organization_id:crypto.randomUUID(),title,status:'CLOSED',owner_id:null}];
 const infer=async()=>{throw Error('Exact Monitoring lookup must never use the generic Work context');};
 for(const message of [question,'For the '+title+', what is its status and next step?','Is the '+title+' still open, and what should I do next?']){
  const {status,data}=await request(db,'/ellie',{conversationId:conversation,message,recordLinks:true},infer);
  assert.equal(status,200,JSON.stringify(data));
  assert.equal(data.recommendation,null);
  assert.deepEqual(data.inference.evidenceUsed,['visibility:alert:'+alert]);
  assert.deepEqual(data.sources.map(({id,kind,status,nextStep,href})=>({id,kind,status,nextStep,href})),[{
   id:alert,kind:'alert',status:'OPEN',nextStep:'Assign this alert to someone who can investigate it.',
   href:'/workspace/capabilities/MONITORING?recordId='+alert,
  }]);
  assert.doesNotMatch(JSON.stringify(data),/Old completed inverter follow-up|older/);
 }
 const history='/ellie/conversations/'+conversation+'/messages';
 assert.ok(db.rows.ellie_conversation_messages.filter(r=>r.role==='ASSISTANT').every(r=>!r.content.includes(title)&&!r.content.includes('Assign')));
 db.rows.monitoring_alerts[0].status='CLOSED';
 const fresh=await request(db,history,undefined,undefined,{recordLinks:'1'});
 assert.deepEqual(fresh.data.messages.filter(m=>m.role==='ASSISTANT').flatMap(m=>m.sources.map(s=>[s.status,s.nextStep])),
  [['CLOSED',null],['CLOSED',null],['CLOSED',null]]);
 db.rows.monitoring_alerts.push({id:crypto.randomUUID(),organization_id:org,title,status:'OPEN',owner_id:null});
 const ambiguous=await request(db,'/ellie',{message:question,recordLinks:true},infer);
 assert.match(ambiguous.data.inference.summary,/More than one alert/);
 assert.equal(ambiguous.data.sources.length,2);
 const unmatched=await request(db,'/ellie',{message:'Status and next step for inverter alert?',recordLinks:true},infer);
 assert.equal(unmatched.data.sources.length,0);
 db.rows.role_permissions=db.rows.role_permissions.filter(row=>row.permissions.key!=='situation.read');
 const revoked=await request(db,history,undefined,undefined,{recordLinks:'1'});
 assert.ok(revoked.data.messages.filter(m=>m.role==='ASSISTANT').every(m=>m.sources.length===0&&m.sourcesUnavailable));
 assert.equal(db.rows.actions.length,0);
 assert.equal(conversationRecordLookup('What is the status and next step for the supplier invoice?'),null);
});

test('only a stalled final question can be retried, using its existing message',async()=>{
 const db=fixture();
 db.rows.role_permissions.push({role_id:'role',permissions:{key:'recommendation.read'}});
 const id=crypto.randomUUID();
 const row={id,organization_id:org,actor_id:actor,conversation_id:conversation,role:'USER',content:'What is a site visit?',created_at:new Date().toISOString(),metadata:{deliveryStatus:'PENDING'}};
 const rows=db.rows.ellie_conversation_messages;
 rows.push(row);
 const retry=()=>request(db,'/ellie',{conversationId:conversation,retryMessageId:id});
 const available=async()=> (await request(db,'/ellie/conversations/'+conversation+'/messages')).data.messages[0].metadata.retryStalled;
 assert.equal(await available(),false);
 assert.equal((await retry()).status,409);
 row.created_at='2025-01-01T00:00:00Z';
 row.metadata.retryStartedAt=new Date().toISOString();
 assert.equal((await retry()).status,409);
 delete row.metadata.retryStartedAt;
 rows.push({...row,id:crypto.randomUUID(),role:'ASSISTANT',created_at:new Date().toISOString()});
 assert.equal((await retry()).status,409);
 rows.pop();
 assert.equal(await available(),true);
 await transport(db,async state=>{
  state.mode='chat';
  const answer=await retry();
  assert.equal(answer.status,200,JSON.stringify(answer.data));
  assert.equal(rows.length,2);
  assert.equal(rows[0].id,id);
  assert.equal(rows[0].metadata.deliveryStatus,'COMPLETED');
  assert.equal(rows[1].role,'ASSISTANT');
  assert.equal((await retry()).status,409);
  assert.equal(state.restWrites,0);
 });
});

test('ordinary Ellie financing request retrieves exact current native quote, payment and installation evidence; no model or external write',async()=>{
 const db=fixture(),qid=crypto.randomUUID(),customer=crypto.randomUUID(),site=crypto.randomUUID(),inv=crypto.randomUUID(),due=crypto.randomUUID(),contract=crypto.randomUUID(),po=crypto.randomUUID(),install=crypto.randomUUID(),run=crypto.randomUUID(),a=crypto.randomUUID(),b=crypto.randomUUID(),c=crypto.randomUUID(),foreign=crypto.randomUUID();
 db.rows.role_permissions.push(...['organization.manage','sales.read','work.read','site.read','purchasing.read','observation.read'].map(key=>({role_id:'role',permissions:{key}})));
 db.rows.organization_capabilities.push(...['SALES','STOCK','CONTRACT_MANAGEMENT','COLLECTIONS','PAYMENT_RECONCILIATION','INSTALLATION','COMMISSIONING'].map(capability_key=>({organization_id:org,capability_key,status:'ENABLED',configuration:{}})));
 const row=o=>({organization_id:org,...o});
 Object.assign(db.rows,{
  quotes:[row({id:qid,quote_number:'Q-0007',customer_id:customer,site_id:site,status:'ACCEPTED',currency:'ZMW',total:1750000,acceptance_reference:'Signed 42'}),{organization_id:foreign,id:crypto.randomUUID(),quote_number:'Q-0007',status:'ACCEPTED',currency:'ZMW',total:2999999}],
  invoices:[row({id:inv,invoice_number:'INV-0009',quote_id:qid,status:'ISSUED',currency:'ZMW',total:1750000,due_date:'2027-02-01',customer_id:customer,site_id:site,collection_obligation_id:due})],
  quote_project_finance_links:[row({id:crypto.randomUUID(),quote_id:qid,contract_id:contract,removed_at:null}),row({id:crypto.randomUUID(),quote_id:qid,purchase_order_id:po,removed_at:null})],
  contracts:[row({id:contract,contract_reference:'AGREEMENT-42',customer_id:customer,site_id:site,status:'ACTIVE'})],
  contract_payment_terms:[row({id:crypto.randomUUID(),contract_id:contract,title:'Milestone 1',status:'AGREED',amount_due:1750000,currency:'ZMW',due_at:'2027-02-01'})],
  purchase_orders:[row({id:po,po_number:'PO-7',status:'RECEIVED',total:600000,currency:'ZMW'})],purchase_receipts:[row({id:crypto.randomUUID(),purchase_order_id:po,created_at:'2026-12-26T00:00:00Z'})],
  market_purchase_cost_evidence:[row({id:crypto.randomUUID(),purchase_order_id:po,actual_total:595000,currency:'ZMW',reference:'Actual cost invoice'})],
  collection_obligations:[row({id:due,customer_id:customer,currency:'ZMW',status:'PARTIALLY_PAID',amount_due:1750000,amount_allocated:40000})],
  collection_allocations:[row({id:a,obligation_id:due,amount:20000,currency:'ZMW'}),row({id:b,obligation_id:due,amount:10000,currency:'ZMW'}),row({id:c,obligation_id:due,amount:10000,currency:'ZMW',reversed_at:'2026-12-25'})],
  payment_reconciliation_cases:[row({id:crypto.randomUUID(),collection_allocation_id:a,collection_obligation_id:due,status:'MATCHED',currency:'ZMW',settlement_amount:20000,details:{statementEvidence:{status:'CONFIRMED'},bankAccount:'NEVER_EXPOSE'}}),row({id:crypto.randomUUID(),collection_allocation_id:c,collection_obligation_id:due,currency:'ZMW',status:'DISPUTED',details:{statementEvidence:{status:'REVERSED'}}})],
  native_quote_installation_handoffs:[row({quote_id:qid,installation_id:install})],
  installation_orders:[row({id:install,title:'Installation',customer_id:customer,site_id:site,status:'COMPLETED'})],
  quote_installation_deliveries:[row({installation_id:install,asset_ids:[crypto.randomUUID()],installed_at:'2026-12-26'})],
  commissioning_runs:[row({id:run,title:'Commissioning',site_id:site,installation_order_id:install,status:'COMPLETED'})],
  commissioning_acceptances:[row({commissioning_run_id:run,accepted_at:'2026-12-26T08:00:00Z'})]
 });
 const infer=()=>{throw new Error('Do not send private funding evidence to a model');};
 const r=await request(db,'/ellie',{message:'Prepare funding evidence for Q-0007',conversationId:conversation},infer);
 assert.equal(r.status,200);const text=r.data.inference.rationale;
 assert.match(text,/1,750,000/);assert.match(text,/PO-7/);assert.match(text,/595,000/);
 assert.match(text,/20,000.00 statement-matched/);assert.match(text,/10,000.00 recorded without provider verification/);assert.match(text,/10,000.00 reversed\/reported reversal/);assert.match(text,/Independent commissioning acceptance recorded/);assert.match(text,/do not add them together/);
 assert.doesNotMatch(JSON.stringify(r),/2,999,999|NEVER_EXPOSE/);assert.ok(db.writes.every(w=>['ellie_conversations','ellie_conversation_messages'].includes(w.table)));
 assert.ok(!db.rows.ellie_conversation_messages.some(m=>m.role==='ASSISTANT'&&m.content.includes('1,750,000')),'financial totals not persisted in chat history');
 db.rows.role_permissions=db.rows.role_permissions.filter(p=>p.permissions.key!=='organization.manage');
 const denied=await request(db,'/ellie',{message:'Funding for Q-0007'},infer);assert.equal(denied.status,200);assert.match(denied.data.inference.summary,/restricted/);
 assert.doesNotMatch(JSON.stringify(denied),/1,750,000/);
});
