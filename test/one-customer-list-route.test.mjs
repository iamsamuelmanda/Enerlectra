import assert from 'node:assert/strict';
import test from 'node:test';
import { createPartyRelationshipsRouter } from '../server/src/routes/partyRelationships.ts';

const id=n=>'5d1c2f0a-3b4e-4c6d-8e9f-'+String(n).padStart(12,'0');
const [org,supplier,buyer,customerId,roleType,other]=[id(1),id(2),id(3),id(4),id(5),id(6)];

class Query {
  constructor(db,table){this.db=db;this.table=table;this.filters=[];this.row=null;db.queries.push({table,filters:this.filters});}
  select(){return this;}
  eq(k,v){this.filters.push(['eq',k,v]);return this;}
  is(k,v){this.filters.push(['is',k,v]);return this;}
  in(k,vs){this.filters.push(['in',k,vs]);return this;}
  ilike(){return this;}
  contains(k,v){this.filters.push(['contains',k,v]);return this;}
  not(k){this.filters.push(['not',k]);return this;}
  or(expr){this.filters.push(['or',expr]);return this;}
  order(){return this;}
  limit(){return this;}
  insert(row){this.row={id:id(100+(this.db.tables[this.table]??=[]).length),...row};this.db.tables[this.table].push(this.row);return this;}
  run(){const rows=(this.db.tables[this.table]??[]).filter(r=>this.filters.every(([kind,k,v])=>kind==='not'?Boolean(r.metadata?.customerGroups):kind==='contains'?this.db.tables.customers.some(c=>c.organization_id===r.organization_id&&c.party_id===r.id&&v.customerGroups.every(name=>c.metadata?.customerGroups?.includes(name))):kind==='or'?true:kind==='in'?v.includes(r[k]):kind==='is'?(r[k]??null)===v:r[k]===v));return {data:rows,error:this.table===this.db.failTable?{code:'FAILED'}:null};}
  single(){return Promise.resolve({data:this.row,error:null});}
  maybeSingle(){const result=this.run();return Promise.resolve({...result,data:result.data[0]??null});}
  then(yes,no){return Promise.resolve(this.row?{data:this.row,error:null}:this.run()).then(yes,no);}
}

function fixture(permissions=['customer.read','customer.write','relationship.read','relationship.write']){
  const tables={
    actors:[{id:'actor',auth_user_id:'manager',status:'ACTIVE'}],
    memberships:[{id:'member',actor_id:'actor',organization_id:org,status:'ACTIVE'}],
    organizations:[{id:org,status:'ACTIVE'}],
    membership_roles:[{membership_id:'member',role_id:'manager',roles:{key:'MANAGER'}}],
    role_permissions:permissions.map(key=>({role_id:'manager',permissions:{key}})),
    operating_model_profiles:[],organization_policies:[],organization_capabilities:[],
    parties:[{id:supplier,organization_id:org,display_name:'Kafue Solar Supplies',party_kind:'ORGANIZATION'},{id:buyer,organization_id:org,display_name:'Mwansa Banda',party_kind:'PERSON'}],
    customers:[{id:customerId,organization_id:org,party_id:buyer},{id:other,organization_id:'foreign',party_id:supplier}],
    party_relationship_types:[{id:roleType,organization_id:org,key:'SUPPLIER',label:'Supplier',is_active:true}],
    party_relationships:[{id:id(7),organization_id:org,party_id:supplier,relationship_type_id:roleType,status:'ACTIVE'}],audit_records:[],
  };
  const db={tables,queries:[],calls:[],from(t){return new Query(this,t);},auth:{getUser:async token=>({data:{user:token==='manager'?{id:token}:null},error:null})},
    rpc:async(name,args)=>{db.calls.push({name,args});return db.error?{data:null,error:db.error}:{data:{id:id(50),party_id:args.p_party_id},error:null};}};
  const router=createPartyRelationshipsRouter(db);
  async function call(method,path,params={},query={}){
    const handler=router.stack.find(l=>l.route?.methods[method]&&l.route.path===path).route.stack[0].handle;
    const res={code:200,status(s){this.code=s;return this;},json(b){this.body=b;return this;},set(){return this;}};
    await handler({params,query,body:{},headers:{authorization:'Bearer manager'},header:k=>k==='x-organization-id'?org:undefined,get:()=>undefined},res);
    return res;
  }
  return {db,call};
}

test('the contact list says which contacts are customers in this organisation', async () => {
  const {db,call}=fixture();
  const res=await call('get','/parties');
  assert.equal(res.code,200,JSON.stringify(res.body));
  const byId=Object.fromEntries(res.body.parties.map(p=>[p.id,p]));
  assert.equal(byId[buyer].customerId,customerId);
  assert.equal(byId[supplier].customerId,null,'a customer in another organisation does not count');
  assert.equal(byId[supplier].relationships[0].type.label,'Supplier');
  assert.equal(res.body.truncated,false);
  assert.ok(db.queries.find(q=>q.table==='customers').filters.some(([kind,k,v])=>kind==='eq'&&k==='organization_id'&&v===org));
});

test('a group lists only this business’s customers in it, and needs customer access', async () => {
  const {db,call}=fixture();
  db.tables.customers[0].metadata={customerGroups:['Priority','Kabwe']};
  db.tables.customers[1].metadata={customerGroups:['Foreign group']};
  let res=await call('get','/parties',{},{group:'Priority'});
  assert.equal(res.code,200,JSON.stringify(res.body));
  assert.deepEqual(res.body.parties.map(p=>p.id),[buyer]);
  assert.deepEqual(res.body.groups,['Kabwe','Priority'],'another business’s groups are never listed');
  assert.ok(!('customers' in res.body.parties[0]));
  assert.equal((await call('get','/parties',{},{group:'x'.repeat(81)})).code,400);
  const limited=fixture(['relationship.read']);
  assert.equal((await limited.call('get','/parties',{},{group:'Priority'})).code,403);
  assert.deepEqual((await limited.call('get','/parties')).body.groups,[]);
  assert.ok(!limited.db.queries.some(q=>q.table==='customers'));
});

test('customer links are not read without customer access, and a failed lookup is not an empty list', async () => {
  let {db,call}=fixture(['relationship.read']);
  let res=await call('get','/parties');
  assert.equal(res.code,200);
  assert.ok(res.body.parties.every(p=>p.customerId===null));
  assert.ok(!db.queries.some(q=>q.table==='customers'));
  ({db,call}=fixture());db.failTable='customers';
  assert.equal((await call('get','/parties')).code,500);
});

test('a contact becomes a customer through the database with the derived tenant and actor', async () => {
  const {db,call}=fixture();
  const res=await call('post','/parties/:partyId/make-customer',{partyId:supplier});
  assert.equal(res.code,201,JSON.stringify(res.body));
  assert.deepEqual(db.calls,[{name:'make_party_customer',args:{p_organization_id:org,p_actor_id:'actor',p_party_id:supplier}}]);
  assert.equal(res.body.customer.party_id,supplier);
});

test('making a customer needs both customer and relationship write access and a valid contact', async () => {
  for(const permissions of [['relationship.write'],['customer.write']]){
    const {db,call}=fixture(permissions);
    assert.equal((await call('post','/parties/:partyId/make-customer',{partyId:supplier})).code,403);
    assert.equal(db.calls.length,0);
  }
  const {db,call}=fixture();
  assert.equal((await call('post','/parties/:partyId/make-customer',{partyId:'not-a-contact'})).code,400);
  assert.equal(db.calls.length,0);
});

test('database refusals become plain answers and private details never leak', async () => {
  for(const [message,code] of [['CONTACT_CUSTOMER_NOT_FOUND',404],['CUSTOMER_PARTY_LINK_INVALID',409],['CONTACT_CUSTOMER_AUTHORITY_REQUIRED',403]]){
    const {db,call}=fixture();db.error={message};
    assert.equal((await call('post','/parties/:partyId/make-customer',{partyId:supplier})).code,code,message);
  }
  const {db,call}=fixture();db.error={message:'private database detail'};
  const res=await call('post','/parties/:partyId/make-customer',{partyId:supplier});
  assert.equal(res.code,500);assert.ok(!JSON.stringify(res.body).includes('private'));
});

test('one search box finds a contact by name, phone or email', async () => {
  const {db,call}=fixture();
  const res=await call('get','/parties',{},{search:'0977 (12),"x"'});
  assert.equal(res.code,200,JSON.stringify(res.body));
  const [, expr]=db.queries.find(q=>q.table==='parties').filters.find(([kind])=>kind==='or');
  const parts=expr.split(/,(?=(?:display_name|phone|email)\.)/);
  assert.deepEqual(parts.map(part=>part.split('.')[0]),['display_name','phone','email']);
  for (const part of parts) {
    assert.match(part, /^\w+\.ilike\."%0977  12   x %"$/, 'commas, brackets and quotes are removed before filtering');
  }
});
