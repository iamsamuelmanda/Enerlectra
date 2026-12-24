import assert from 'node:assert/strict';
import test from 'node:test';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';

const org = '2294930f-2f09-4140-9f3c-8c19c7f5f0e1';
const otherOrg = '2294930f-2f09-4140-9f3c-8c19c7f5f0e2';
const a = '3294930f-2f09-4140-9f3c-8c19c7f5f0e1';
const b = '3294930f-2f09-4140-9f3c-8c19c7f5f0e2';
const time = '2026-12-10T13:00:00Z';
const native = ['CUSTOMER_SUPPORT', 'PAYMENT_RECONCILIATION', 'FIELD_SERVICE', 'WARRANTY'];
const row = (id, status, extra = {}) => ({
  id, status, organization_id: org, updated_at: time, title: id, owner_id: a, ...extra,
});

class Query {
  constructor(db, table) { this.db = db; this.table = table; this.filters = []; this.orders = []; }
  eq(key, value) { this.filters.push(r => r[key] === value); return this; }
  is(key, value) { this.filters.push(r => (r[key] ?? null) === value); return this; }
  in(key, values) { this.filters.push(r => values.includes(r[key])); return this; }
  select(fields) { this.fields = fields; return this; }
  order(key, options = {}) { this.orders.push([key, options.ascending !== false, options.nullsFirst]); return this; }
  limit(cap) { this.cap = cap; return this; }
  update(patch) { this.patch = patch; return this; }
  run() {
    if (this.db.fail === this.table) return { data: null, error: { message: 'unavailable' } };
    const result = (this.db.tables[this.table] || []).filter(r => this.filters.every(fn => fn(r)));
    if (this.patch) for (const r of result) Object.assign(r, this.patch);
    result.sort((a,b) => {
      for (const [key, asc, nullsFirst] of this.orders) {
        if (nullsFirst !== undefined && (a[key] == null || b[key] == null)) {
          if (a[key] == null && b[key] == null) continue;
          return (a[key] == null) === nullsFirst ? -1 : 1;
        }
        const delta = String(a[key]).localeCompare(String(b[key]));
        if (delta) return asc ? delta : -delta;
      }
      return 0;
    });
    const data = result.slice(0, this.cap ?? result.length).map(r => !this.fields || /[*!]/.test(this.fields) ? {...r} :
      Object.fromEntries(this.fields.split(',').map(k => k.trim()).map(k => [k, r[k]])));
    return { data, error: null };
  }
  maybeSingle() { const r = this.run(); return Promise.resolve({ ...r, data: r.data?.[0] ?? null }); }
  then(resolve, reject) { return Promise.resolve(this.run()).then(resolve, reject); }
}

function fixture() {
  const tables = {
    actors: [{id:a,auth_user_id:'user-a',status:'ACTIVE'},{id:b,auth_user_id:'user-b',status:'ACTIVE'}],
    memberships: [{id:'member-a',actor_id:a,organization_id:org,status:'ACTIVE'},{id:'member-b',actor_id:b,organization_id:org,status:'ACTIVE'}],
    organizations: [{id: org,status:'ACTIVE'},{id:otherOrg,status:'ACTIVE'}],
    membership_roles: [
      {membership_id:'member-a',role_id:'service',roles:{key:'SERVICE'}},
      {membership_id:'member-a',role_id:'finance',roles:{key:'FINANCE'}},
      {membership_id:'member-b',role_id:'service',roles:{key:'SERVICE'}},
    ],
    role_permissions: [['service','customer.read'],['service','site.read'],['service','work.execute'],['finance','organization.manage'],['finance','work.assign']]
      .map(([role_id,key]) => ({role_id,permissions:{key}})),
    organization_capabilities: native.map(capability_key => ({organization_id:org,capability_key,status:'ENABLED',configuration:{}})),
    operating_model_profiles: [], organization_policies: [],
    customer_support_cases: [
      row('paid-no-token','ASSIGNED',{details:{payer:'not returned'}}),
      row('waiting-for-customer','WAITING_CUSTOMER'),
      row('unassigned','OPEN',{owner_id:null}),
      row('foreign-case','OPEN',{organization_id:otherOrg}),
    ],
    payment_reconciliation_cases: [row('payment','DISPUTED',{title:'Private payout amount',transaction_amount:255})],
    field_service_orders: [
      row('field-visit','DISPATCHED',{owner_id:b,assigned_to:a}),
      row('plan-not-dispatched','OPEN',{assigned_to:a}),
      row('other-technician','DISPATCHED',{assigned_to:b}),
    ],
    warranty_claims: [row('return-claim','UNDER_REVIEW',{details:{firstInspection:{by:'original inspector'}}})],
    // Being named on the record is not authority or staff responsibility.
    party_relationships: [{organization_id:org,party_id:a,role:'PAYER'}],
  };
  const auth = {tables,auth:{getUser:async(token)=>({data:{user:['user-a','user-b'].includes(token)?{id:token}:null},error:null})},from(t){return new Query(this,t);}};
  const service = {tables, reads:[],from(t){this.reads.push(t);return new Query(this,t);}};
  return {tables, service, router:createCapabilityOperationsRouter(auth,service)};
}

async function invoke(router,{ token = 'user-a', organization = org, method = 'get', path = '/native-responsibilities', params = {}, body = {}, query = {} } = {}) {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods[method]);
  assert.ok(layer, path);
  const headers = {authorization:'Bearer '+token,'x-organization-id':organization};
  const res = {statusCode:200,headers:{},set(k,v){this.headers[k]=v;return this;},
    status(code){this.statusCode=code;return this;},json(payload){this.body=payload;return this;}};
  await layer.route.stack[0].handle({headers,body,query,params,header(key){return headers[key.toLowerCase()];}},res,()=>{});
  return res;
}

test('one authenticated route fixture combines assigned Support, Finance, Field Service and Warranty; native states and confidentiality are respected', async () => {
  const {router,service}=fixture();
  const result=await invoke(router);
  assert.equal(result.statusCode,200);
  assert.equal(result.headers['Cache-Control'],'private, no-store');
  assert.deepEqual(result.body.items.map(r=>r.id),['paid-no-token','field-visit','payment','return-claim']);
  assert.equal(result.body.items[2].title,'Assigned payment check');
  assert.match(result.body.items[1].href,/FIELD_SERVICE\?recordId=field-visit$/);
  assert.doesNotMatch(JSON.stringify(result.body),/payer|Private payout amount|255|original inspector/);
  assert.ok(!service.reads.includes('party_relationships'));
  assert.ok(!service.reads.includes('work_items'));
});

test('the assigned visit shows its actual next step and leaves Home after completion', async () => {
  const {router,tables}=fixture();
  const visit=tables.field_service_orders[0];
  const stages = [
    ['DISPATCHED','Accept the visit and check the appointment.'],
    ['ACCEPTED','Record your departure when you leave for the site.'],
    ['EN_ROUTE','Record your arrival when you reach the site.'],
    ['ON_SITE','Start the work on site.'],
    ['IN_PROGRESS','Save the service report and complete the visit.'],
  ];
  for (const [stage,nextStep] of stages) {
    visit.status=stage;
    const actual=(await invoke(router)).body.items.find(item=>item.id===visit.id);
    assert.equal(actual?.nextStep,nextStep);
    assert.ok(!(await invoke(router,{token:'user-b'})).body.items.some(item=>item.id===visit.id));
  }
  visit.status='COMPLETED';
  assert.ok(!(await invoke(router)).body.items.some(item=>item.id===visit.id));
});

test('no role, capability, membership or tenant bypass; the same session loses revoked finance access', async() => {
  const {router,tables,service}=fixture();
  assert.equal((await invoke(router,{token:'stranger'})).statusCode,401);
  assert.equal((await invoke(router,{organization:otherOrg})).statusCode,403);
  assert.deepEqual(service.reads,[]);
  tables.membership_roles=tables.membership_roles.filter(x=>x.role_id!=='finance');
  tables.organization_capabilities.find(x=>x.capability_key==='WARRANTY').status='DISABLED';
  const result=await invoke(router);
  assert.deepEqual(result.body.items.map(r=>r.id),['paid-no-token','field-visit']);
  assert.ok(!service.reads.includes('payment_reconciliation_cases'));
  assert.ok(!service.reads.includes('warranty_claims'));
  tables.memberships[0].status='SUSPENDED';
  assert.equal((await invoke(router)).statusCode,403);
});

test('after native Warranty reassignment the same sessions see the right responsibility; prior inspection is unchanged', async () => {
  const {router,tables}=fixture();
  const path='/:capability/records/:id';
  for(const ownerId of [b,null]){
    const denied=await invoke(router,{token:'user-b',method:'patch',path,params:{capability:'WARRANTY',id:'return-claim'},
      body:{ownerId,expectedUpdatedAt:time}});
    assert.equal(denied.statusCode,403);
    assert.equal(denied.body.code,'NATIVE_RESPONSIBILITY_ASSIGNMENT_REQUIRED');
  }
  const change=await invoke(router,{method:'patch',path,params:{capability:'WARRANTY',id:'return-claim'},
    body:{ownerId:b,expectedUpdatedAt:time}});
  assert.equal(change.statusCode,200,JSON.stringify(change.body));
  assert.deepEqual(tables.warranty_claims[0].details,{firstInspection:{by:'original inspector'}});
  assert.ok(!(await invoke(router)).body.items.some(x=>x.id==='return-claim'));
  assert.ok((await invoke(router,{token:'user-b'})).body.items.some(x=>x.id==='return-claim'));
});

test('an unavailable source does not falsely say nothing is assigned; more than eight links back to the capability', async () => {
  const {router,tables,service}=fixture();
  tables.customer_support_cases.push(...Array.from({length:10},(_,i)=>row('case-'+i,'OPEN')));
  const result=await invoke(router);
  assert.equal(result.body.items.length,8);
  assert.deepEqual(result.body.more.map(x=>x.key),native);
  service.fail='warranty_claims';
  assert.equal((await invoke(router)).statusCode,503);
});

test('old overdue maintenance work survives the bounded native query and can expand without exposing other jobs', async () => {
  const {router,tables}=fixture();
  tables.role_permissions.push({role_id:'service',permissions:{key:'work.read'}});
  tables.work_items = [
    ...Array.from({length:12},(_,i)=>row('recent-job-'+i,'OPEN',{assigned_actor_id:a,updated_at:'2026-12-24T12:00:00Z',due_at:null})),
    row('overdue-maintenance','IN_PROGRESS',{assigned_actor_id:a,updated_at:'2026-11-01T10:00:00Z',due_at:'2026-11-02T10:00:00Z',title:'Quarterly battery check'}),
    row('other-job','OPEN',{assigned_actor_id:b,due_at:'2026-10-01T10:00:00Z'}),
    row('foreign-job','OPEN',{assigned_actor_id:a,organization_id:otherOrg,due_at:'2026-10-01T10:00:00Z'}),
    row('closed-job','COMPLETED',{assigned_actor_id:a,due_at:'2026-10-01T10:00:00Z'}),
  ];
  const first=await invoke(router);
  assert.equal(first.statusCode,200);
  assert.equal(first.body.items[0].id,'overdue-maintenance');
  assert.equal(first.body.items[0].href,'/workspace/work/overdue-maintenance');
  assert.ok(first.body.more.some(item=>item.key==='WORK'));
  const expanded=await invoke(router,{query:{expanded:'true'}});
  assert.equal(expanded.body.items.filter(item=>item.capability==='WORK').length,13);
  assert.ok(!expanded.body.items.some(item=>['other-job','foreign-job','closed-job'].includes(item.id)));
  assert.ok(!expanded.body.more.some(item=>item.key==='WORK'));
});
