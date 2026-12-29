import { isEquipmentSearchAlias, workspaceSearchOperationAliases } from '../client/src/lib/workspace-search-operation-aliases.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {searchWorkspaceRecords} from '../server/src/services/workspaceRecordSearch.ts';
import {createWorkspaceRecordSearchRouter} from '../server/src/routes/workspaceRecordSearch.ts';

import {conversationRecordLookup,parseRecordLookupReference} from '../server/src/platform/intelligence/conversation-record-lookup.ts';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const [org, foreign, customer, site, asset, payment, event, orphan, actor, alert, foreignAlert] = [1,2,3,4,5,6,7,8,9,45,46].map(id);
const t = {organizationId:org,permissions:['customer.read','site.read','asset.read','organization.manage','payments.manage','situation.read'],operatingContext:{capabilities:['SITE_MANAGEMENT','PAYMENT_RECONCILIATION','MONITORING']}};
const at = '2026-12-01T10:00:00Z';
function fixture() {
  const data = {
    actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],
    membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'OPERATOR'}}],role_permissions:t.permissions.map(key=>({role_id:'r',permissions:{key}})),
    organization_capabilities:[{organization_id:org,capability_key:'MONITORING',status:'ENABLED',configuration:{}}],organization_policies:[],operating_model_profiles:[],
    customers:[{id:customer,organization_id:org,name:'ACME, West',external_ref:'CRM-030'},{id:id(10),organization_id:foreign,name:'ACME, West',external_ref:'CRM-030'}],
    sites:[{id:site,organization_id:org,name:'North yard',address:'Main Road'}],
    assets:[...Array.from({length:150},(_,i)=>({id:id(100+i),organization_id:org,serial_number:'XX-'+i,created_at:'2026-12-10'})),
      {id:asset,organization_id:org,manufacturer:'Acme',model:'Inverter',serial_number:'SN-98',created_at:'2024-12-01'}],
    payment_reconciliation_cases:[...Array.from({length:10},(_,i)=>({id:id(400+i),organization_id:org,provider_transaction_reference:'TX-73'+i,created_at:'2026-12-10'})),
      {id:payment,organization_id:org,title:'December reconciliation',provider_transaction_reference:'TX-73',settlement_reference:'SET-08',status:'OPEN',created_at:'2024-12-01'}],
    monitoring_alerts:[
      ...Array.from({length:10},(_,i)=>({id:id(800+i),organization_id:org,title:'Inverter offline sample '+i,status:'OPEN',created_at:'2026-12-10'})),
      {id:alert,organization_id:org,title:'Inverter offline',status:'OPEN',created_at:'2024-10-10',details:{private:'not a search field'}},
      {id:foreignAlert,organization_id:foreign,title:'Inverter offline',status:'OPEN',created_at:'2026-12-11'},
    ],
    capability_operation_events:[
      {id:event,organization_id:org,capability_key:'PAYMENT_RECONCILIATION',record_id:payment,event_type:'UPDATED',occurred_at:at,after_state:{hidden:'never exposed'}},
      {id:id(11),organization_id:org,capability_key:'PAYMENT_RECONCILIATION',record_id:orphan,event_type:'CREATED',occurred_at:at},
      {id:id(12),organization_id:foreign,capability_key:'PAYMENT_RECONCILIATION',record_id:payment,event_type:'CREATED',occurred_at:at}
    ]
  };
  const db={data, queries:[], auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})}, from(table){
    const spec={table,filters:[],order:[],limit:Infinity}; db.queries.push(spec);
    function rows() {
      let r=(data[table]??[]).filter(row=>spec.filters.every(([k,v])=>Array.isArray(v)?v.includes(row[k]):row[k]===v));
      if(spec.or) r=r.filter(row=>spec.or.split(/,(?=[a-z_]+\.ilike\.)/i).some(part=>{
        const [field, pattern]=part.split('.ilike.');const searched=JSON.parse(pattern).toLowerCase(), stored=String(row[field]??'').toLowerCase();return searched.startsWith('%')&&searched.endsWith('%')?stored.includes(searched.slice(1,-1)):stored===searched;
      }));
      for(const key of [...spec.order].reverse()) r.sort((a,b)=>String(b[key]??'').localeCompare(String(a[key]??'')));
      return {data:r.slice(0,spec.limit),error:table===db.fail?new Error('unavailable'):null};
    }
    return {select(columns){spec.columns=columns;return this;},eq(k,v){spec.filters.push([k,v]);return this;},in(k,v){return this.eq(k,v);},is(k,v){return this.eq(k,v);},or(v){spec.or=v;return this;},order(k){spec.order.push(k);return this;},limit(n){spec.limit=n;return this;},maybeSingle(){const r=rows();return Promise.resolve({...r,data:r.data[0]??null});},then(a,b){return Promise.resolve(rows()).then(a,b);}};
  }};
  return db;
}
test('search finds an older serial and exact routes in all four record types',async()=>{
 const db=fixture();
 for(const [query,kind,key,link] of [
  ['CRM-030','customer',customer,'/workspace/customers/'+customer],['Main Road','site',site,'/workspace/capabilities/SITE_MANAGEMENT?siteId='+site],
  ['SN-98','asset',asset,'/workspace/capabilities/SITE_MANAGEMENT?assetId='+asset],
  ['tx-73','payment',payment,'/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+payment],
  ['SET-08','payment',payment,'/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+payment],
 ]) {
   const {results,partial}=await searchWorkspaceRecords(db,t,{query});
   assert.equal(partial,false);assert.equal(results[0].kind,kind);assert.equal(results[0].id,key);assert.equal(results[0].href,link);
 }
 assert.ok(db.queries.every(q=>q.filters.some(([k,v])=>k==='organization_id'&&v===org)));
});
test('read permission and enabled native operation control lookup; exact rehydration uses the current workspace',async()=>{
 const db=fixture();
 assert.equal((await searchWorkspaceRecords(db,{...t,permissions:['customer.read']},{query:'TX-73'})).results.length,0);
 assert.ok(!db.queries.some(q=>q.table==='payment_reconciliation_cases'));
 assert.equal((await searchWorkspaceRecords(db,{...t,operatingContext:{capabilities:[]}},{query:'TX-73'})).results.length,0);
 assert.equal((await searchWorkspaceRecords(db,t,{query:'',kind:'payment',recordId:payment})).results[0].id,payment);
 assert.equal((await searchWorkspaceRecords(db,{...t,organizationId:foreign},{query:'',kind:'payment',recordId:payment})).results.length,0);
});
test('recent activity links existing readable records and does not return raw evidence',async()=>{
 const db=fixture();const {results,partial}=await searchWorkspaceRecords(db,t,{query:''});
 assert.equal(partial,false);assert.equal(results.length,1);assert.equal(results[0].id,event);
 assert.equal(results[0].href,'/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+payment);assert.equal(results[0].occurredAt,at);
 assert.equal((await searchWorkspaceRecords(db,t,{query:'',kind:'activity',recordId:event})).results[0].id,event);
 assert.equal((await searchWorkspaceRecords(db,t,{query:'',kind:'activity',recordId:id(11)})).results.length,0);
 assert.ok(db.queries.every(q=>!q.columns.includes('after_state')));
 assert.equal((await searchWorkspaceRecords(db,{...t,permissions:['site.read']},{query:''})).results.length,0);
});
test('one unavailable source leaves other results and marks coverage incomplete',async()=>{
 const db=fixture();db.fail='sites';const r=await searchWorkspaceRecords(db,t,{query:'SN-98'});
 assert.equal(r.partial,true);assert.equal(r.results[0].id,asset);
});
function route(db, { organization=org, query={q:'CRM-030'}, auth='Bearer fixture' }={}) {
 return new Promise((resolve,reject)=>{
   const headers={authorization:auth,'x-organization-id':organization};let status=200,cache;
   createWorkspaceRecordSearchRouter(db).handle({method:'GET',url:'/',headers,query,header:k=>headers[k.toLowerCase()]},{
    set(k,v){if(k==='Cache-Control')cache=v;return this;},status(n){status=n;return this;},json(data){resolve({status,data,cache});}
   },reject);
 });
}
test('authenticated route shares the reader and prevents private response caching',async()=>{
 const result=await route(fixture());
 assert.equal(result.status,200);assert.equal(result.data.results[0].id,customer);assert.equal(result.cache,'private, no-store');
});

test('workspace switch without membership, unsigned request and malformed search never query record tables',async()=>{
 for(const [args,status] of [[{organization:foreign},403],[{auth:''},401],[{query:{q:['CRM-030','North']}},400],[{query:{q:'x'.repeat(121)}},400]]) {
  const db=fixture();const res=await route(db,args);assert.equal(res.status,status);assert.equal(res.cache,'private, no-store');
  assert.ok(!db.queries.some(q=>['customers','assets','sites','payment_reconciliation_cases','monitoring_alerts','capability_operation_events'].includes(q.table)));
 }
});


test('shared search ranks exact asset serial and payment reference before other-domain substrings',async()=>{
 const db=fixture();
 db.data.customers.push(...Array.from({length:8},(_,i)=>({id:id(600+i),organization_id:org,name:'IDs SN-98 and TX-73 '+i,external_ref:'OTHER-'+i})));
 for(const [query,target,kind] of [['sn-98',asset,'asset'],['tx-73',payment,'payment']]){
  const found=await searchWorkspaceRecords(db,t,{query});
  assert.equal(found.results[0].id,target);
  assert.equal(found.results[0].kind,kind);
  assert.ok(found.results.some(row=>row.kind==='customer'));
 }
});

test('Monitoring title search ranks the older exact alert and opens only a readable record',async()=>{
 const db=fixture();
 const res=await route(db,{query:{q:'Inverter offline'}});
 assert.equal(res.status,200);
 assert.deepEqual(res.data.results[0],{id:alert,kind:'alert',title:'Inverter offline',detail:'Monitoring alert',nextStep:'Review the alert in Monitoring. Ask an authorised team member to update it.',href:'/workspace/capabilities/MONITORING?recordId='+alert,status:'OPEN'});
 assert.ok(!res.data.results.some(row=>row.id===foreignAlert));
 const alertReads=db.queries.filter(x=>x.table==='monitoring_alerts');
 assert.ok(alertReads.every(read=>read.columns==='id,title,status,owner_id'&&read.filters.some(([key,value])=>key==='organization_id'&&value===org)));
 const reread=await searchWorkspaceRecords(db,t,{kind:'alert',query:'',recordId:alert});
 assert.equal(reread.results[0].id,alert);
 const cross=await searchWorkspaceRecords(db,t,{kind:'alert',query:'',recordId:foreignAlert});
 assert.deepEqual(cross.results,[]);
 for(const change of [
   db=>{db.data.organization_capabilities[0].status='DISABLED';},
   db=>{db.data.role_permissions=db.data.role_permissions.filter(role=>role.permissions.key!=='situation.read');},
 ]){
   const blocked=fixture();change(blocked);
   const result=await route(blocked,{query:{q:'Inverter offline'}});
   assert.equal(result.status,200);assert.deepEqual(result.data.results,[]);
   assert.ok(!blocked.queries.some(x=>x.table==='monitoring_alerts'));
 }
});

test('explicit Ellie alert lookup uses a rehydratable citation and is never an action',()=>{
 assert.deepEqual(conversationRecordLookup('Look up the Monitoring alert “Inverter offline”'),{kind:'alert',query:'Inverter offline'});
 assert.equal(conversationRecordLookup('Close alert Inverter offline'),null);
 assert.deepEqual(parseRecordLookupReference('visibility:alert:'+alert),{kind:'alert',id:alert});
});


const operation = (key, overrides={}) => ({key,kind:'NATIVE',enabled:true,authorized:true,...overrides});
test('everyday phrases map only to the intended enabled workspace operations',()=>{
 const inventory=['PAYMENT_RECONCILIATION','COLLECTIONS','SITE_MANAGEMENT','FIELD_SERVICE','CUSTOMER_SUPPORT'].map(key=>operation(key));
 for(const words of ['Payment','payments','  Check   payments?  ']){
  const aliases=workspaceSearchOperationAliases(words,inventory);
  assert.deepEqual([...aliases.keys()],['PAYMENT_RECONCILIATION','COLLECTIONS']);
  assert.equal(aliases.get('COLLECTIONS').title,'Payment follow-ups');
 }
 for(const words of ['equipment','GEAR','systems']){
  assert.equal(isEquipmentSearchAlias(words),true);
  assert.deepEqual([...workspaceSearchOperationAliases(words,inventory).keys()],['SITE_MANAGEMENT']);
 }
 for(const words of ['book a visit','site visit'])assert.deepEqual([...workspaceSearchOperationAliases(words,inventory).keys()],['FIELD_SERVICE']);
 for(const words of ['PAY-OLD-042','payment PAY-OLD-042','equipment VX-004','solar systems analytics','can I book a visit today'])assert.equal(workspaceSearchOperationAliases(words,inventory).size,0);
});
test('navigation aliases cannot advertise disabled, unauthorized, or connected operations',()=>{
 const inventory=[
  operation('PAYMENT_RECONCILIATION',{enabled:false}),operation('COLLECTIONS',{authorized:false}),
  operation('SITE_MANAGEMENT',{kind:'CONNECTED'}),operation('FIELD_SERVICE',{authorized:false}),
 ];
 for(const words of ['payments','gear','site visit'])assert.equal(workspaceSearchOperationAliases(words,inventory).size,0);
});

test('global Search finds saved payment case by older exact title and both references, limited to readable case fields',async()=>{
 const db=fixture(), target=id(900), foreignPayment=id(901), earlierRef=id(902);
 const qaTitle='QA Settlement 500', transaction='QA-TXN-01', settlement='QA-SET-01';
 db.data.organization_capabilities.push({organization_id:org,capability_key:'PAYMENT_RECONCILIATION',status:'ENABLED',configuration:{}});
 db.data.payment_reconciliation_cases=[
  ...Array.from({length:10},(_,i)=>({id:id(910+i),organization_id:org,title:qaTitle+' older correction '+i,provider_transaction_reference:transaction+'-retry-'+i,settlement_reference:settlement+'-other-'+i,created_at:'2026-12-10'})),
  {id:target,organization_id:org,title:qaTitle,provider_transaction_reference:transaction,settlement_reference:settlement,status:'OPEN',created_at:'2026-01-01',details:{internal:'sensitive payload'},transaction_amount:500,settlement_amount:503},
  {id:foreignPayment,organization_id:foreign,title:qaTitle,provider_transaction_reference:transaction,settlement_reference:settlement,created_at:'2026-12-11'},
  {id:earlierRef,organization_id:org,title:'Payment by bank',provider_transaction_reference:qaTitle,created_at:'2026-01-02'},
 ];
 for(const [q,top] of [[qaTitle,earlierRef],[transaction,target],[settlement,target]]){
  const found=await route(db,{query:{q}});
  assert.equal(found.status,200);
  assert.equal(found.data.results[0]?.id,top,'exact reference precedes exact title, then broader matches');
  const item=found.data.results.find(row=>row.id===target);
  assert.deepEqual(item,{id:target,kind:'payment',title:qaTitle,status:'OPEN',detail:'Transaction ref: '+transaction+' · Settlement ref: '+settlement,href:'/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+target});
  assert.ok(!found.data.results.some(row=>row.id===foreignPayment));
  assert.doesNotMatch(JSON.stringify(found.data),/sensitive payload|transaction_amount|settlement_amount/);
 }
 assert.ok(db.queries.filter(x=>x.table==='payment_reconciliation_cases').every(x=>
  x.columns==='id,title,provider_transaction_reference,settlement_reference,status'&&x.filters.some(([key,value])=>key==='organization_id'&&value===org)));
 db.data.role_permissions=db.data.role_permissions.filter(row=>!['organization.manage','payments.manage'].includes(row.permissions.key));
 db.queries.length=0;
 const denied=await route(db,{query:{q:transaction}});
 assert.equal(denied.status,200);
 assert.deepEqual(denied.data.results,[]);
 assert.ok(!db.queries.some(x=>x.table==='payment_reconciliation_cases'));
});

test('search finds cases and follow-ups by title, only where the work area is on and readable', async () => {
 const db = fixture();
 const caseId = id(900), followUpId = id(901);
 db.data.customer_support_cases = [{id:caseId,organization_id:org,title:'Battery not charging',status:'OPEN',created_at:at},{id:id(902),organization_id:foreign,title:'Battery not charging',status:'OPEN',created_at:at}];
 db.data.customer_relationship_operations = [{id:followUpId,organization_id:org,title:'Battery follow-up call',status:'OPEN',created_at:at}];
 const on = {...t, operatingContext:{capabilities:[...t.operatingContext.capabilities,'CUSTOMER_SUPPORT','CUSTOMER_MANAGEMENT']}};
 const found = (await searchWorkspaceRecords(db, on, {query:'battery'})).results.filter(r => r.kind === 'record');
 assert.deepEqual(found.map(r => r.href).sort(), ['/workspace/capabilities/CUSTOMER_MANAGEMENT?recordId='+followUpId, '/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+caseId].sort());
 assert.ok(found.every(r => r.detail === 'Support case' || r.detail === 'Customer follow-up'));
 const off = (await searchWorkspaceRecords(fixture(), t, {query:'battery'})).results.filter(r => r.kind === 'record');
 assert.deepEqual(off, [], 'switched-off work areas are not searched');
});
