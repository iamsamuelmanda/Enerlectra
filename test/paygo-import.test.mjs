import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePaygoCsv,paygoImportId} from '../client/src/lib/paygo-import-csv.ts';
import {createPaygoRouter} from '../server/src/routes/paygo.ts';

test('an account list from another system is read by common column names',()=>{
 const {rows,problems}=parsePaygoCsv('Account No,Customer,Mobile,Package,Total Paid,Expiry,Serial\nOLD-1,Chanda Mulenga,+260970000001,Home 80 W,"K 1,650.00",2026-12-24,SHS-0001\nOLD-2,,0977111222,Home 80 W,2000,,\n');
 assert.deepEqual(problems,[]);
 assert.deepEqual(rows[0],{accountNumber:'OLD-1',customerName:'Chanda Mulenga',phone:'+260970000001',planName:'Home 80 W',amountPaid:'1650.00',paidUntil:'2026-12-24',deviceSerial:'SHS-0001'});
 assert.deepEqual(rows[1],{accountNumber:'OLD-2',phone:'0977111222',planName:'Home 80 W',amountPaid:'2000'});
});
test('missing columns and bad dates are reported before sending',()=>{
 assert.match(parsePaygoCsv('Customer,Paid\nA,1\n').problems.join(' '),/account number.*plan/);
 assert.match(parsePaygoCsv('Account,Plan,Name,Paid until\nA1,P,X,soon\n').problems.join(' '),/Row 2: the paid-up date is not a date/);
});
test('the same file gives the same import id',async()=>{assert.equal(await paygoImportId('a'),await paygoImportId('a'));assert.notEqual(await paygoImportId('a'),await paygoImportId('b'));});

const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',importId='00000000-0000-4000-8000-000000000009';
function database(permissions=['paygo.read','paygo.write']){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'FINANCE'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:[{organization_id:org,capability_key:'PAYGO',status:'ENABLED'}],organization_policies:[],operating_model_profiles:[],audit_records:[],audit_events:[]};
 const db={rows,calls:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},
  from(table){const filters=[];const pick=()=>(rows[table]??[]).filter(row=>filters.every(([k,v])=>row[k]===v));return {select(){return this;},eq(k,v){filters.push([k,v]);return this;},in(){return this;},is(){return this;},order(){return this;},limit(){return this;},insert(row){(rows[table]??=[]).push(row);return this;},maybeSingle(){return Promise.resolve({data:pick()[0]??null,error:null});},single(){return Promise.resolve({data:pick()[0]??null,error:null});},then(res,rej){return Promise.resolve({data:pick(),error:null}).then(res,rej);}};},
  rpc:async(name,args)=>{db.calls.push({name,args});return args.p_payload.accountNumber==='BAD'?{data:null,error:{message:'PAYGO_PLAN_INVALID'}}:{data:{id:args.p_account_id,status:'ACTIVE'},error:null};}};
 return db;
}
function call(db,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createPaygoRouter(db).handle({method:'POST',url:'/import',headers,body,query:{},header:key=>headers[key.toLowerCase()],get:()=>undefined},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
const sheet=[{accountNumber:'OLD-1',customerName:'Chanda',planName:'Home 80 W',amountPaid:'650',paidUntil:'2026-12-24',organizationId:'evil',extra:'x'},{accountNumber:'BAD',customerName:'X',planName:'Nope'}];
test('each account is imported through the database with only known fields and a stable id',async()=>{
 const db=database(),r=await call(db,{importId,rows:sheet});assert.equal(r.status,200);
 assert.deepEqual(r.data.results.map(x=>[x.accountNumber,x.status??null,x.error??null]),[['OLD-1','ACTIVE',null],['BAD',null,'Choose an active plan']]);
 assert.deepEqual(db.calls[0].args.p_payload,{accountNumber:'OLD-1',customerName:'Chanda',planName:'Home 80 W',amountPaid:'650',paidUntil:'2026-12-24'});
 assert.equal(db.calls[0].name,'import_paygo_account');assert.equal(db.calls[0].args.p_organization_id,org);assert.equal(db.calls[0].args.p_actor_id,actor);
 const again=database();await call(again,{importId,rows:sheet});assert.equal(again.calls[0].args.p_account_id,db.calls[0].args.p_account_id);
});
test('the import needs paygo.write and a sensible size',async()=>{
 assert.equal((await call(database(['paygo.read']),{importId,rows:sheet})).status,403);
 for(const body of [{importId,rows:[]},{importId:'x',rows:sheet},{importId,rows:Array(501).fill(sheet[0])}])assert.equal((await call(database(),body)).status,422);
});
