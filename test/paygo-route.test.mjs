import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaygoRouter,paygoAccountState} from '../server/src/routes/paygo.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',plan='00000000-0000-4000-8000-000000000003',acct='00000000-0000-4000-8000-000000000004',cust='00000000-0000-4000-8000-000000000005',req='00000000-0000-4000-8000-000000000006';
const day=86400000,now=Date.now();
function database(permissions=['paygo.read','paygo.write','customer.read'],enabled=true){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'FINANCE'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:enabled?[{organization_id:org,capability_key:'PAYGO',status:'ENABLED'}]:[],organization_policies:[],operating_model_profiles:[],audit_records:[],audit_events:[],
  paygo_plans:[{id:plan,organization_id:org,name:'Home 80 W',deposit_amount:300,deposit_days:7,daily_rate:10,full_price:2000,currency:'ZMW',status:'ACTIVE'}],
  paygo_accounts:[{id:acct,organization_id:org,account_number:'LSK-001',customer_id:cust,plan_id:plan,status:'ACTIVE',paid_until:new Date(now-2*day).toISOString(),amount_paid:500,full_price:2000,currency:'ZMW',updated_at:'2026-12-01'},{id:'b',organization_id:org,account_number:'LSK-002',customer_id:cust,plan_id:plan,status:'ACTIVE',paid_until:new Date(now+3*day).toISOString(),amount_paid:400,full_price:2000,currency:'ZMW',updated_at:'2026-12-02'},{id:'c',organization_id:org,account_number:'LSK-003',customer_id:cust,plan_id:plan,status:'PAID_OFF',paid_until:null,amount_paid:2000,full_price:2000,currency:'ZMW',updated_at:'2026-12-03'},{id:'f',organization_id:'foreign',account_number:'X',customer_id:'x',plan_id:'x',status:'ACTIVE',paid_until:null}],
  customers:[{id:cust,organization_id:org,name:'Chanda Mulenga',phone:'+260970000000'}],paygo_payments:[],paygo_tokens:[]};
 const db={rows,queries:[],calls:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},
  from(table){const filters=[];let inserted=null,updated=null;db.queries.push({table,filters});const pick=()=>(rows[table]??[]).filter(row=>filters.every(([kind,key,value])=>kind==='in'?value.includes(row[key]):kind==='is'?(row[key]??null)===value:kind==='ilike'?true:row[key]===value));
   const result=()=>{if(table===db.failTable)return {data:null,error:{code:'FAILED'}};if(inserted)return {data:inserted,error:null};if(updated){const hit=pick();hit.forEach(row=>Object.assign(row,updated));return {data:hit,error:null};}return {data:pick(),error:null};};
   return {select(){return this;},eq(k,v){filters.push(['eq',k,v]);return this;},in(k,v){filters.push(['in',k,v]);return this;},is(k,v){filters.push(['is',k,v]);return this;},ilike(k,v){filters.push(['ilike',k,v]);return this;},order(){return this;},limit(){return this;},
    insert(row){inserted={id:'new',...row,status:'ACTIVE',currency:'ZMW'};rows[table].push(inserted);return this;},update(values){updated=values;return this;},
    single(){const r=result();return Promise.resolve({...r,data:Array.isArray(r.data)?r.data[0]:r.data});},maybeSingle(){const r=result();return Promise.resolve({...r,data:Array.isArray(r.data)?r.data[0]??null:r.data});},then(res,rej){return Promise.resolve(result()).then(res,rej);}};},
  rpc:async(name,args)=>{db.calls.push({name,args});return db.error?{data:null,error:db.error}:{data:{id:args.p_payment_id||args.p_token_id||args.p_account_id,plan_id:plan},error:null};}};
 return db;
}
function call(db,method,url,body,query={}){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createPaygoRouter(db).handle({method,url,headers,body,query,header:key=>headers[key.toLowerCase()],get:()=>undefined},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('account standing: days left, out of credit, and nothing invented for closed accounts',()=>{
 assert.deepEqual(paygoAccountState({status:'ACTIVE',paid_until:new Date(now+2.55*day).toISOString()},now),{outOfCredit:false,daysLeft:2.5});
 assert.deepEqual(paygoAccountState({status:'ACTIVE',paid_until:new Date(now-day).toISOString()},now),{outOfCredit:true,daysLeft:0});
 for(const status of ['PAID_OFF','AWAITING_DEPOSIT','REPOSSESSED'])assert.deepEqual(paygoAccountState({status,paid_until:null},now),{outOfCredit:false,daysLeft:null});
});
test('the summary is scoped to this organisation, names customers and counts who is out of credit',async()=>{
 const db=database(),r=await call(db,'GET','/summary');assert.equal(r.status,200);
 assert.equal(r.data.accounts.length,3);assert.ok(!r.data.accounts.some(a=>a.id==='f'));
 assert.deepEqual(r.data.counts,{active:2,outOfCredit:1,awaitingDeposit:0,paidOff:1});
 assert.equal(r.data.accounts.find(a=>a.id===acct).customer.name,'Chanda Mulenga');
 const out=await call(database(),'GET','/summary',undefined,{filter:'OUT_OF_CREDIT'});assert.deepEqual(out.data.accounts.map(a=>a.id),[acct]);
 for(const table of ['paygo_plans','paygo_accounts','customers'])assert.ok(db.queries.find(q=>q.table===table).filters.some(([kind,key,value])=>kind==='eq'&&key==='organization_id'&&value===org),table);
 const noCustomers=database(['paygo.read']);const hidden=await call(noCustomers,'GET','/summary');assert.ok(hidden.data.accounts.every(a=>a.customer===null));assert.ok(!noCustomers.queries.some(q=>q.table==='customers'));
});
test('PAYGo needs the work area and the right permission; read-only roles cannot change anything',async()=>{
 assert.equal((await call(database(undefined,false),'GET','/summary')).status,409);
 assert.equal((await call(database([]),'GET','/summary')).status,403);
 const readOnly=database(['paygo.read']);
 for(const [url,body] of [['/plans',{name:'X',depositAmount:1,dailyRate:1,fullPrice:2}],['/accounts',{id:req,customerId:cust,planId:plan}],['/accounts/'+acct+'/payments',{id:req,amount:10}],['/accounts/'+acct+'/tokens',{id:req,tokenHint:'4821'}],['/accounts/'+acct+'/close',{status:'CANCELLED',reason:'Moved away'}]])assert.equal((await call(readOnly,'POST',url,body)).status,403,url);
 assert.equal(readOnly.calls.length,0);
});
test('payments and tokens go to the database for the account in the URL, never one in the body',async()=>{
 let db=database();let r=await call(db,'POST','/accounts/'+acct+'/payments',{id:req,amount:150,reference:'MTN-9'});assert.equal(r.status,201);
 assert.equal(db.calls[0].name,'record_paygo_payment');assert.equal(db.calls[0].args.p_actor_id,actor);assert.equal(db.calls[0].args.p_organization_id,org);assert.deepEqual(db.calls[0].args.p_payload,{amount:150,reference:'MTN-9',accountId:acct});
 db=database();assert.equal((await call(db,'POST','/accounts/'+acct+'/payments',{id:req,amount:150,accountId:'other'})).status,422);assert.equal(db.calls.length,0);
 db=database();r=await call(db,'POST','/accounts/'+acct+'/tokens',{id:req,tokenHint:'…4821',days:10,deliveredVia:'SMS'});assert.equal(r.status,201);assert.equal(db.calls[0].name,'record_paygo_token');
});
test('database refusals become plain answers and private details never leak',async()=>{
 for(const [message,status] of [['PAYGO_ACCOUNT_CLOSED',409],['PAYGO_PAYMENT_DUPLICATE',409],['PAYGO_PAYMENT_CHECK_MISMATCH',409],['PAYGO_DEVICE_ALREADY_ON_ACCOUNT',409],['PAYGO_TOKEN_HINT_REQUIRED',422],['PAYGO_AMOUNT_INVALID',422]]){
  const db=database();db.error={message};const r=await call(db,'POST','/accounts/'+acct+'/payments',{id:req,amount:1});assert.equal(r.status,status,message);assert.equal(r.data.code,message);}
 const db=database();db.error={message:'private detail'};const r=await call(db,'POST','/accounts',{id:req,customerId:cust,planId:plan});assert.equal(r.status,500);assert.ok(!JSON.stringify(r).includes('private'));
});
test('plans are validated; open account prices can never be edited through a plan',async()=>{
 let db=database();let r=await call(db,'POST','/plans',{name:'Fridge 12 months',depositAmount:500,depositDays:14,dailyRate:'15',fullPrice:6000});assert.equal(r.status,201);assert.equal(db.rows.paygo_plans.at(-1).daily_rate,15);
 for(const body of [{name:'',depositAmount:1,dailyRate:1,fullPrice:2},{name:'X',depositAmount:500,dailyRate:1,fullPrice:100},{name:'X',depositAmount:1,dailyRate:0,fullPrice:2},{name:'X',depositAmount:1,dailyRate:1,fullPrice:2,depositDays:1.5}])assert.equal((await call(database(),'POST','/plans',body)).status,422,JSON.stringify(body));
 assert.equal((await call(database(),'PATCH','/plans/'+plan,{dailyRate:5})).status,422);
 db=database();r=await call(db,'PATCH','/plans/'+plan,{status:'ARCHIVED'});assert.equal(r.status,200);assert.equal(db.rows.paygo_plans[0].status,'ARCHIVED');
 assert.equal((await call(database(),'POST','/accounts/'+acct+'/close',{status:'DELETED',reason:'x'})).status,422);
});

test('a payment check shows which account it was applied to; accounts can be listed for one customer',async()=>{
 const check='00000000-0000-4000-8000-000000000010';
 let db=database();db.rows.paygo_payments.push({id:'pay',organization_id:org,account_id:acct,payment_check_id:check,amount:100,days_bought:10,status_after:'ACTIVE'},{id:'f',organization_id:'foreign',account_id:'f',payment_check_id:check});
 let r=await call(db,'GET','/payments',undefined,{paymentCheckId:check});assert.equal(r.status,200);assert.equal(r.data.payment.id,'pay');assert.equal(r.data.payment.accountNumber,'LSK-001');
 assert.ok(db.queries.filter(q=>q.table==='paygo_payments').every(q=>q.filters.some(([kind,key,value])=>kind==='eq'&&key==='organization_id'&&value===org)));
 r=await call(database(),'GET','/payments',undefined,{paymentCheckId:check});assert.equal(r.data.payment,null);
 assert.equal((await call(database(),'GET','/payments',undefined,{paymentCheckId:'x'})).status,422);
 db=database();db.rows.paygo_accounts.push({id:'other',organization_id:org,account_number:'LSK-009',customer_id:'someone-else',plan_id:plan,status:'ACTIVE',paid_until:null});
 r=await call(db,'GET','/summary',undefined,{customerId:cust});assert.ok(r.data.accounts.every(a=>a.customer_id===cust));assert.ok(!r.data.accounts.some(a=>a.id==='other'));
});
