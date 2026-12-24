import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createAgreementRelationshipsRouter } from '../server/src/routes/agreementRelationships.ts';

const id=n=>'8a937c63-7ee4-4c5c-854c-'+String(n).padStart(12,'0');
const [org,other,agreement,caseId,claimId,customer,site,payer,service,wrongSite]=Array.from({length:10},(_,i)=>id(i+1));
const ACTIVE=['CONTRACT_MANAGEMENT','PAYMENT_RECONCILIATION','CUSTOMER_SUPPORT','WARRANTY'];
const servicePath='/CUSTOMER_SUPPORT/records/'+caseId+'/agreement-service-contact';
const warrantyPath='/WARRANTY/records/'+claimId+'/agreement-service-contact';
const adminPath='/contracts/'+agreement+'/operating-relationships';
const financePath='/contracts/'+agreement+'/expected-payer';

class Query {
  constructor(db,table){this.db=db;this.table=table;this.filters=[];}
  select(fields){this.fields=fields;return this;}
  eq(k,v){this.filters.push(r=>r[k]===v);return this;}
  is(k,v){this.filters.push(r=>(r[k]??null)===v);return this;}
  in(k,vs){this.filters.push(r=>vs.includes(r[k]));return this;}
  or(expr){
    const match=expr.match(/^and\(or\(effective_from\.is\.null,effective_from\.lte\.(\d{4}-\d\d-\d\d)\),or\(effective_to\.is\.null,effective_to\.gte\.\1\)\)$/);
    assert.ok(match,'Send both inclusive, nullable bounds in one PostgREST logic parameter');
    assert.equal(this.logic,undefined,'Use a single logic parameter');
    const today=match[1];
    this.logic=r=>(r.effective_from==null||r.effective_from<=today)&&(r.effective_to==null||r.effective_to>=today);
    return this;
  }
  order(k,opts){if(k==='revision'&&!opts.ascending)this.sort=true;return this;}
  limit(n){this.max=n;return this;}
  run(){
    const rows=(this.db.tables[this.table]??[]).filter(r=>this.filters.every(f=>f(r))&&(!this.logic||this.logic(r)));
    if(this.sort)rows.sort((a,b)=>b.revision-a.revision);
    const data=rows.slice(0,this.max??rows.length).map(r=>/[*!]/.test(this.fields??'*')?r:Object.fromEntries(this.fields.split(',').map(k=>k.trim()).map(k=>[k,r[k]])));
    return {data,error:null};
  }
  maybeSingle(){const result=this.run();return Promise.resolve({...result,data:result.data[0]??null});}
  then(yes,no){return Promise.resolve(this.run()).then(yes,no);}
}

function fixture(capabilities=ACTIVE){
  const profiles={
    manager:['organization.manage','customer.read','relationship.read','relationship.write','work.assign','work.execute'],
    support:['customer.read','work.execute'],
    finance:['organization.manage'],
  };
  const actor=(name)=>name+'-actor';
  const tables={
    actors:Object.keys(profiles).map(name=>({id:actor(name),auth_user_id:name,status:'ACTIVE'})),
    memberships:Object.keys(profiles).map(name=>({id:name+'-member',actor_id:actor(name),organization_id:org,status:'ACTIVE'})),
    organizations:[{id:org,status:'ACTIVE'},{id:other,status:'ACTIVE'}],
    membership_roles:Object.keys(profiles).map(name=>({membership_id:name+'-member',role_id:name,roles:{key:name.toUpperCase()}})),
    role_permissions:Object.entries(profiles).flatMap(([name,perms])=>perms.map(key=>({role_id:name,permissions:{key}}))),
    operating_model_profiles:[],organization_policies:[],
    organization_capabilities:capabilities.map(capability_key=>({organization_id:org,capability_key,status:'ENABLED',configuration:{}})),
    contracts:[{organization_id:org,id:agreement,customer_id:customer,site_id:site,status:'ACTIVE'}],
    customer_support_cases:[{organization_id:org,id:caseId,customer_id:customer,site_id:site,owner_id:actor('support'),status:'OPEN'}],
    warranty_claims:[{organization_id:org,id:claimId,customer_id:customer,site_id:site,owner_id:actor('support'),status:'OPEN'}],
    agreement_operating_relationships:[
      {organization_id:org,contract_id:agreement,role_key:'SERVICE_CONTACT',revision:1,party_id:service,party_label:'Old service contact'},
      {organization_id:org,contract_id:agreement,role_key:'SERVICE_CONTACT',revision:2,party_id:service,party_label:'Current service contact',evidence_reference:'sensitive confirmation'},
      {organization_id:org,contract_id:agreement,role_key:'PAYER',revision:1,party_id:payer,party_label:'Finance contact',evidence_reference:'sensitive payment evidence'},
      {organization_id:other,contract_id:agreement,role_key:'SERVICE_CONTACT',revision:9,party_id:service,party_label:'Foreign contact'},
    ],
  };
  const calls=[];
  const db={tables,from(t){return new Query(this,t);},auth:{getUser:async token=>({data:{user:profiles[token]?{id:token}:null},error:null})},
    async rpc(name,args){calls.push({name,args});return {data:{revision:3,party_id:args.p_party,party_label:'New service contact'},error:null};}};
  const router=createAgreementRelationshipsRouter(db,db,()=>true);
  async function invoke(method,path,params,token='manager',body={}){
    const handler=router.stack.find(l=>l.route?.methods[method]&&l.route.path===path).route.stack[0].handle;
    const res={code:200,status(s){this.code=s;return this;},json(body){this.body=body;return this;},set(){return this;}};
    await handler({params,body,header:k=>k==='authorization'?'Bearer '+token:k==='x-organization-id'?org:undefined},res);
    return res;
  }
  const getService=(serviceName,id,token)=>invoke('get','/:service/records/:id/agreement-service-contact',{service:serviceName,id},token);
  return {tables,calls,invoke,getService};
}

test('Finance sees only expected payer; Support and Warranty reuse only the current service contact',async()=>{
  const {tables,invoke,getService}=fixture();
  const f=await invoke('get','/contracts/:id/expected-payer',{id:agreement},'finance');
  assert.equal(f.code,200,financePath);
  assert.equal(f.body.payer.party_id,payer);
  assert.doesNotMatch(JSON.stringify(f.body),/sensitive|service contact/i);
  assert.equal((await invoke('get','/contracts/:id/expected-payer',{id:agreement},'support')).code,403);
  for(const [key,record,path] of [['CUSTOMER_SUPPORT',caseId,servicePath],['WARRANTY',claimId,warrantyPath]]){
    const s=await getService(key,record,'support');
    assert.equal(s.code,200,path);
    assert.equal(s.body.contact.party_label,'Current service contact');
    assert.doesNotMatch(JSON.stringify(s.body),/sensitive|Finance contact|Foreign contact/);
  }
  assert.equal((await getService('CUSTOMER_SUPPORT',caseId,'finance')).code,403);
  tables.customer_support_cases[0].owner_id='someone-else';
  assert.equal((await getService('CUSTOMER_SUPPORT',caseId,'support')).code,403);
});

test('Service never infers a contact from another site or several agreements, or rewrites closed history',async()=>{
  const {tables,getService}=fixture();
  tables.contracts.push({...tables.contracts[0],id:id(30)});
  assert.equal((await getService('CUSTOMER_SUPPORT',caseId,'support')).body.status,'AMBIGUOUS_AGREEMENT');
  tables.contracts[1].effective_to='2000-01-01';
  assert.equal((await getService('CUSTOMER_SUPPORT',caseId,'support')).body.status,'CONFIRMED');
  tables.customer_support_cases[0].site_id=wrongSite;
  assert.equal((await getService('CUSTOMER_SUPPORT',caseId,'support')).body.status,'NO_SCOPED_AGREEMENT');
  tables.customer_support_cases[0].status='CLOSED';
  assert.equal((await getService('CUSTOMER_SUPPORT',caseId,'support')).body.status,'CLOSED');
});

test('Only a relationship administrator can write; the RPC receives exact scoped references and current actor',async()=>{
  const {calls,invoke}=fixture();
  const p='/contracts/:id/operating-relationships';
  const input={role:'SERVICE_CONTACT',partyId:service,expectedRevision:2,reference:'Agreement §2'};
  assert.equal((await invoke('post',p,{id:agreement},'support',input)).code,403,adminPath);
  assert.equal((await invoke('post',p,{id:agreement},'manager',{...input,actorId:'other'})).code,422);
  assert.deepEqual(calls,[]);
  assert.equal((await invoke('post',p,{id:agreement},'manager',input)).code,200);
  assert.deepEqual(calls,[{name:'record_agreement_operating_relationship',args:{p_org:org,p_contract:agreement,p_actor:'manager-actor',p_role:'SERVICE_CONTACT',p_party:service,p_evidence:'Agreement §2',p_expected_revision:2}}]);
});

test('Expected payer uses agreement access without enabling Payment Reconciliation',async()=>{
  const path='/contracts/:id/expected-payer';
  const {tables,invoke}=fixture(['CONTRACT_MANAGEMENT','COLLECTIONS']);
  const read=(token,contract=agreement)=>invoke('get',path,{id:contract},token);
  assert.equal((await read('finance')).body.payer.party_id,payer);
  assert.equal((await read('manager')).body.payer.party_id,payer);
  assert.equal((await read('support')).code,403);
  tables.contracts.push({...tables.contracts[0],id:id(42),organization_id:other});
  assert.equal((await read('finance',id(42))).code,404);
  tables.agreement_operating_relationships.push({organization_id:org,contract_id:agreement,role_key:'PAYER',revision:2,party_id:null,party_label:null});
  assert.equal((await read('finance')).body.payer,null);
  tables.organization_capabilities=[];
  assert.equal((await read('finance')).code,409);
});

test('Service matching accepts both inclusive limits and excludes expired or future contracts',async()=>{
  const {tables,getService}=fixture();
  const today=new Date().toISOString().slice(0,10);
  const original=tables.contracts[0];
  const status=async()=>(await getService('CUSTOMER_SUPPORT',caseId,'support')).body.status;
  tables.contracts.push({...original,id:id(40),effective_from:'2999-01-01'});
  tables.contracts.push({...original,id:id(41),effective_to:'2000-01-01'});
  assert.equal(await status(),'CONFIRMED');
  for(const [from,to] of [[today,today],[today,null],[null,today],[null,null]]){
    original.effective_from=from;
    original.effective_to=to;
    assert.equal(await status(),'CONFIRMED',String([from,to]));
  }
  original.effective_from='2999-01-01';
  assert.equal(await status(),'NO_SCOPED_AGREEMENT');
  original.effective_from=null;
  original.effective_to='2000-01-01';
  assert.equal(await status(),'NO_SCOPED_AGREEMENT');
});


test('agreement revision locks the exact agreement, then holds current authority through the write', async () => {
  const migration=await readFile(new URL('../supabase/v2/migrations/224_agreement_operating_relationships.sql',import.meta.url),'utf8');
  const writer=migration.slice(migration.indexOf('create function public.record_agreement_operating_relationship('));
  const ordered=[
    'where organization_id=p_org and id=p_contract for update',
    'agreement_found := found',
    "a.actor_type='HUMAN' and a.auth_user_id is not null",
    'for share of o,m,a',
    "array['organization.manage','customer.read','relationship.read','relationship.write']",
    'for share of m,mr,rp,p',
    "c.capability_key='CONTRACT_MANAGEMENT' and c.status='ENABLED'",
    'for share of c',
    'if not agreement_found',
    'select * into current_row',
    'insert into public.agreement_operating_relationships',
  ];
  let last=-1;
  for(const check of ordered){
    const current=writer.indexOf(check);
    assert.ok(current>last,'required transactional guard is missing or out of order: '+check);
    last=current;
  }
  assert.match(writer,/for share of o,m,a;\s*if not found then raise exception 'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED'/);
  assert.match(writer,/for share of m,mr,rp,p;\s*if not found then raise exception 'AGREEMENT_RELATIONSHIP_AUTHORITY_REQUIRED'/);
  assert.match(writer,/for share of c;\s*if not found then raise exception 'AGREEMENT_RELATIONSHIP_DISABLED'/);
  assert.match(writer,/security invoker set search_path=''/);
  assert.match(writer,/from public,anon,authenticated;\s*grant execute on function public\.record_agreement_operating_relationship\(uuid,uuid,uuid,text,uuid,text,integer\) to service_role;/);
});
