import test from 'node:test';
import assert from 'node:assert/strict';
import {createSalesRouter} from '../server/src/routes/sales.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',cust='00000000-0000-4000-8000-000000000003',quote='00000000-0000-4000-8000-000000000004',inv='00000000-0000-4000-8000-000000000005',obl='00000000-0000-4000-8000-000000000006',req='00000000-0000-4000-8000-000000000007';
const today=new Date().toISOString().slice(0,10);
function database(permissions=['sales.read','sales.write','customer.read'],enabled=true){
 const rows={actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'FINANCE'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:enabled?[{organization_id:org,capability_key:'SALES',status:'ENABLED'}]:[],organization_policies:[],operating_model_profiles:[],audit_records:[],audit_events:[],
  customers:[{id:cust,organization_id:org,name:'Kabwe Farms'}],
  quotes:[{id:quote,organization_id:org,quote_number:'Q-0001',customer_id:cust,status:'SENT',total:27200,currency:'ZMW',updated_at:today}],
  invoices:[{id:inv,organization_id:org,invoice_number:'INV-0001',customer_id:cust,status:'ISSUED',total:1000,currency:'ZMW',due_date:'2000-01-01',collection_obligation_id:obl},{id:'v',organization_id:org,invoice_number:'INV-0002',customer_id:cust,status:'VOID',total:500,currency:'ZMW',due_date:'2000-01-01',collection_obligation_id:'o2'},{id:'f',organization_id:'foreign',invoice_number:'X',customer_id:'x',status:'ISSUED',total:1,due_date:today,collection_obligation_id:'o3'}],
  collection_obligations:[{id:obl,organization_id:org,amount_due:1000,amount_allocated:250,status:'PARTIALLY_PAID'},{id:'o2',organization_id:org,amount_due:500,amount_allocated:0,status:'CANCELLED'}],
  sales_document_lines:[{organization_id:org,document_kind:'QUOTE',document_id:quote,line_number:1,description:'450 W panel',quantity:8,unit_price:2500,tax_rate:16,line_subtotal:20000,line_tax:3200},{organization_id:org,document_kind:'INVOICE',document_id:quote,line_number:1,description:'wrong kind'}]};
 const db={rows,queries:[],calls:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},
  from(table){const filters=[];db.queries.push({table,filters});const pick=()=>(rows[table]??[]).filter(row=>filters.every(([kind,key,value])=>kind==='in'?value.includes(row[key]):kind==='is'?(row[key]??null)===value:row[key]===value));
   const result=()=>table===db.failTable?{data:null,error:{code:'FAILED'}}:{data:pick(),error:null};
   return {select(){return this;},eq(k,v){filters.push(['eq',k,v]);return this;},in(k,v){filters.push(['in',k,v]);return this;},is(k,v){filters.push(['is',k,v]);return this;},order(){return this;},limit(){return this;},
    maybeSingle(){const r=result();return Promise.resolve({...r,data:r.data?.[0]??null});},then(res,rej){return Promise.resolve(result()).then(res,rej);}};},
  rpc:async(name,args)=>{db.calls.push({name,args});return db.error?{data:null,error:db.error}:{data:{id:args.p_quote_id||args.p_invoice_id,total:1},error:null};}};
 return db;
}
function call(db,method,url,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createSalesRouter(db).handle({method,url,headers,body,query:{},header:key=>headers[key.toLowerCase()],get:()=>undefined},{locals:{},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('the summary shows what is paid, overdue and still to collect from the invoice obligations',async()=>{
 const db=database(),r=await call(db,'GET','/summary');assert.equal(r.status,200);
 assert.equal(r.data.quotes[0].customerName,'Kabwe Farms');
 const open=r.data.invoices.find(i=>i.id===inv);assert.equal(open.paid,250);assert.equal(open.outstanding,750);assert.equal(open.paymentStatus,'PART_PAID');
 assert.equal(r.data.invoices.find(i=>i.id==='v').paymentStatus,'VOID');assert.equal(r.data.outstanding,750);
 assert.ok(!r.data.invoices.some(i=>i.id==='f'));
 for(const table of ['quotes','invoices','collection_obligations','customers'])assert.ok(db.queries.find(q=>q.table===table).filters.some(([kind,key,value])=>kind==='eq'&&key==='organization_id'&&value===org),table);
 db.rows.collection_obligations[0].amount_allocated=0;assert.equal((await call(db,'GET','/summary')).data.invoices.find(i=>i.id===inv).paymentStatus,'OVERDUE');
});
test('a quote opens with its own lines only',async()=>{
 const r=await call(database(),'GET','/quotes/'+quote);assert.equal(r.status,200);assert.deepEqual(r.data.lines.map(l=>l.description),['450 W panel']);
 assert.equal((await call(database(),'GET','/quotes/'+req)).status,404);
});
test('sales need the work area and the right permission',async()=>{
 assert.equal((await call(database(undefined,false),'GET','/summary')).status,409);
 assert.equal((await call(database([]),'GET','/summary')).status,403);
 const readOnly=database(['sales.read']);
 for(const [url,body] of [['/quotes',{id:req,customerId:cust,lines:[]}],['/quotes/'+quote+'/accept',{invoiceId:req,acceptedByName:'Mr Banda'}],['/invoices',{id:req,customerId:cust,lines:[]}],['/invoices/'+inv+'/void',{reason:'Wrong'}]])assert.equal((await call(readOnly,'POST',url,body)).status,403,url);
 assert.equal(readOnly.calls.length,0);
});
test('writes go to the database with the derived tenant and actor; ids are checked first',async()=>{
 let db=database();let r=await call(db,'POST','/quotes/'+quote+'/accept',{invoiceId:req,acceptedByName:'Mr Banda',dueDate:today});assert.equal(r.status,201);
 assert.deepEqual(db.calls[0],{name:'accept_quote',args:{p_organization_id:org,p_actor_id:actor,p_quote_id:quote,p_invoice_id:req,p_payload:{acceptedByName:'Mr Banda',dueDate:today}}});
 db=database();r=await call(db,'POST','/quotes',{id:req,customerId:cust,lines:[{description:'Labour',quantity:1,unitPrice:4000}]});assert.equal(r.status,201);assert.equal(db.calls[0].name,'save_quote');assert.ok(!('id' in db.calls[0].args.p_payload));
 for(const [url,body] of [['/quotes',{id:'x'}],['/quotes/'+quote+'/accept',{acceptedByName:'A'}],['/invoices',{customerId:cust}],['/quotes/'+quote+'/status',{status:'ACCEPTED'}],['/invoices/'+inv+'/void',{}]]){db=database();assert.equal((await call(db,'POST',url,body)).status,422,url);assert.equal(db.calls.length,0);}
});
test('database refusals become plain answers and private details never leak',async()=>{
 for(const [message,status] of [['SALES_INVOICE_HAS_PAYMENTS',409],['SALES_QUOTE_NOT_DRAFT',409],['SALES_LINE_INVALID',422],['SALES_QUOTE_EXPIRED',409],['SALES_DUE_DATE_INVALID',422],['SALES_ACCEPTED_BY_REQUIRED',422]]){
  const db=database();db.error={message};const r=await call(db,'POST','/invoices/'+inv+'/void',{reason:'Wrong customer'});assert.equal(r.status,status,message);assert.equal(r.data.code,message);}
 const db=database();db.error={message:'private detail'};const r=await call(db,'POST','/invoices',{id:req,customerId:cust,lines:[]});assert.equal(r.status,500);assert.ok(!JSON.stringify(r).includes('private'));
});
