import assert from 'node:assert/strict';
import test from 'node:test';
import { createPartyRelationshipsRouter } from '../server/src/routes/partyRelationships.ts';

const id=n=>'5d1c2f0a-3b4e-4c6d-8e9f-'+String(n).padStart(12,'0');
const [org,party,roleType]=[id(1),id(2),id(3)];

class Query {
  constructor(db,table){this.db=db;this.table=table;this.filters=[];this.row=null;}
  select(){return this;}
  eq(k,v){this.filters.push(r=>r[k]===v);return this;}
  is(k,v){this.filters.push(r=>(r[k]??null)===v);return this;}
  in(k,vs){this.filters.push(r=>vs.includes(r[k]));return this;}
  order(){return this;}
  limit(){return this;}
  insert(row){this.row={id:id(100+(this.db.tables[this.table]??=[]).length),status:'ACTIVE',valid_to:null,...row};this.db.tables[this.table].push(this.row);return this;}
  run(){return {data:(this.db.tables[this.table]??[]).filter(r=>this.filters.every(f=>f(r))),error:null};}
  single(){return Promise.resolve({data:this.row,error:null});}
  maybeSingle(){const result=this.run();return Promise.resolve({...result,data:result.data[0]??null});}
  then(yes,no){return Promise.resolve(this.row?{data:this.row,error:null}:this.run()).then(yes,no);}
}

function fixture(){
  const tables={
    actors:[{id:'manager-actor',auth_user_id:'manager',status:'ACTIVE'}],
    memberships:[{id:'manager-member',actor_id:'manager-actor',organization_id:org,status:'ACTIVE'}],
    organizations:[{id:org,status:'ACTIVE'}],
    membership_roles:[{membership_id:'manager-member',role_id:'manager',roles:{key:'MANAGER'}}],
    role_permissions:['customer.read','relationship.read','relationship.write'].map(key=>({role_id:'manager',permissions:{key}})),
    operating_model_profiles:[],organization_policies:[],organization_capabilities:[],
    parties:[{id:party,organization_id:org}],
    party_relationship_types:[{id:roleType,organization_id:org,key:'PAYER',is_active:true}],
    party_relationships:[],audit_records:[],
  };
  const db={tables,from(t){return new Query(this,t);},auth:{getUser:async token=>({data:{user:token==='manager'?{id:token}:null},error:null})}};
  const router=createPartyRelationshipsRouter(db);
  async function addRole(body){
    const handler=router.stack.find(l=>l.route?.methods.post&&l.route.path==='/parties/:partyId/relationships').route.stack[0].handle;
    const res={code:200,status(s){this.code=s;return this;},json(b){this.body=b;return this;},set(){return this;}};
    await handler({params:{partyId:party},body,headers:{authorization:'Bearer manager'},header:k=>k==='x-organization-id'?org:undefined,get:()=>undefined},res);
    return res;
  }
  return {tables,addRole};
}

test('adding a customer role without notes saves, as the customer workspace sends it', async () => {
  const {tables,addRole}=fixture();
  const res=await addRole({relationshipType:'PAYER'});
  assert.equal(res.code,201,JSON.stringify(res.body));
  assert.equal(tables.party_relationships.length,1);
  assert.equal(tables.party_relationships[0].notes,null);
});

test('customer role notes are kept when given and still rejected when invalid', async () => {
  let {tables,addRole}=fixture();
  let res=await addRole({relationshipType:'PAYER',notes:'  Pays on behalf of the school  '});
  assert.equal(res.code,201,JSON.stringify(res.body));
  assert.equal(tables.party_relationships[0].notes,'Pays on behalf of the school');
  for(const notes of [42,'x'.repeat(2001),{}]){
    ({tables,addRole}=fixture());
    res=await addRole({relationshipType:'PAYER',notes});
    assert.equal(res.code,400);
    assert.equal(res.body.error,'Invalid notes');
    assert.equal(tables.party_relationships.length,0);
  }
});
