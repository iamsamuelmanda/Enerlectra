import test from 'node:test';
import assert from 'node:assert/strict';
import {createSalesRouter} from '../server/src/routes/sales.ts';
const org='00000000-0000-4000-8000-000000000001',actor='00000000-0000-4000-8000-000000000002',cust='00000000-0000-4000-8000-000000000003',quote='00000000-0000-4000-8000-000000000004',inv='00000000-0000-4000-8000-000000000005',obl='00000000-0000-4000-8000-000000000006',req='00000000-0000-4000-8000-000000000007';
const today=new Date().toISOString().slice(0,10);
function database(permissions=['sales.read','sales.write','customer.read'],enabled=true){
 const rows={vat_changes:[{kind:'STANDARD_RATE',effective_from:'2000-01-01',rate:16,confirmed_at:'2026-12-31',provider_ready_at:'2026-12-31'}],
  tax_item_details:[{organization_id:org,product_id:'panel',vat_category:'C3',updated_at:'2026-12-01'},{organization_id:'other',product_id:'theirs',vat_category:'D',updated_at:'2026-12-01'}],actors:[{id:actor,auth_user_id:'u',status:'ACTIVE'}],memberships:[{id:'m',actor_id:actor,organization_id:org,status:'ACTIVE'}],organizations:[{id:org,status:'ACTIVE'}],membership_roles:[{membership_id:'m',role_id:'r',roles:{key:'FINANCE'}}],role_permissions:permissions.map(key=>({role_id:'r',permissions:{key}})),organization_capabilities:enabled?[{organization_id:org,capability_key:'SALES',status:'ENABLED'}]:[],organization_policies:[],operating_model_profiles:[],audit_records:[],audit_events:[],
  customers:[{id:cust,organization_id:org,name:'Kabwe Farms'}],
  quotes:[{id:quote,organization_id:org,quote_number:'Q-0001',customer_id:cust,status:'SENT',total:27200,currency:'ZMW',updated_at:today}],
  invoices:[{id:inv,organization_id:org,invoice_number:'INV-0001',customer_id:cust,status:'ISSUED',total:1000,currency:'ZMW',due_date:'2000-01-01',collection_obligation_id:obl},{id:'v',organization_id:org,invoice_number:'INV-0002',customer_id:cust,status:'VOID',total:500,currency:'ZMW',due_date:'2000-01-01',collection_obligation_id:'o2'},{id:'f',organization_id:'foreign',invoice_number:'X',customer_id:'x',status:'ISSUED',total:1,due_date:today,collection_obligation_id:'o3'}],
  collection_obligations:[{id:obl,organization_id:org,amount_due:1000,amount_allocated:250,status:'PARTIALLY_PAID'},{id:'o2',organization_id:org,amount_due:500,amount_allocated:0,status:'CANCELLED'}],
  sales_document_lines:[{organization_id:org,document_kind:'QUOTE',document_id:quote,line_number:1,description:'450 W panel',quantity:8,unit_price:2500,tax_rate:16,line_subtotal:20000,line_tax:3200},{organization_id:org,document_kind:'INVOICE',document_id:quote,line_number:1,description:'wrong kind'}]};
 const db={rows,queries:[],calls:[],auth:{getUser:async()=>({data:{user:{id:'u'}},error:null})},
  from(table){const filters=[];db.queries.push({table,filters});const pick=()=>(rows[table]??[]).filter(row=>filters.every(([kind,key,value])=>kind==='in'?value.includes(row[key]):kind==='is'?(row[key]??null)===value:kind==='not'?(row[key]??null)!==value:row[key]===value));
   const result=()=>table===db.failTable?{data:null,error:{code:'FAILED'}}:{data:pick(),error:null};
   return {select(){return this;},not(k,_,v){filters.push(['not',k,v]);return this;},neq(k,v){filters.push(['not',k,v]);return this;},eq(k,v){filters.push(['eq',k,v]);return this;},in(k,v){filters.push(['in',k,v]);return this;},is(k,v){filters.push(['is',k,v]);return this;},order(){return this;},limit(){return this;},
    maybeSingle(){const r=result();return Promise.resolve({...r,data:r.data?.[0]??null});},then(res,rej){return Promise.resolve(result()).then(res,rej);}};},
  rpc:async(name,args)=>{db.calls.push({name,args});return db.error?{data:null,error:db.error}:{data:{id:args.p_quote_id||args.p_invoice_id,total:1},error:null};}};
 return db;
}
function call(db,method,url,body){const headers={authorization:'Bearer fixture','x-organization-id':org};return new Promise((resolve,reject)=>{let status=200;createSalesRouter(db).handle({method,url,headers,body,query:{},header:key=>headers[key.toLowerCase()],get:()=>undefined},{locals:{},set(){return this;},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);});}
test('a credit note lowers what an invoice still asks the customer for',async()=>{
 const invoice=async change=>{const db=database();Object.assign(db.rows.collection_obligations[0],change);const r=await call(db,'GET','/summary');const found=r.data.invoices.find(i=>i.id===inv);return [found.paid,found.credited,found.outstanding,found.paymentStatus,r.data.outstanding];};
 assert.deepEqual(await invoice({amount_due:899.9}),[250,100.1,649.9,'PART_PAID',649.9]);
 assert.deepEqual(await invoice({amount_due:250,status:'PAID'}),[250,750,0,'PAID',0]);
 assert.deepEqual(await invoice({amount_allocated:0,status:'CANCELLED'}),[0,1000,0,'CREDITED',0]);
});
test('the summary shows what is paid, overdue and still to collect from the invoice obligations',async()=>{
 const db=database(),r=await call(db,'GET','/summary');assert.equal(r.status,200);
 assert.equal(r.data.quotes[0].customerName,'Kabwe Farms');
 const open=r.data.invoices.find(i=>i.id===inv);assert.equal(open.paid,250);assert.equal(open.outstanding,750);assert.equal(open.paymentStatus,'PART_PAID');
 assert.equal(r.data.invoices.find(i=>i.id==='v').paymentStatus,'VOID');assert.equal(r.data.outstanding,750);
 assert.ok(!r.data.invoices.some(i=>i.id==='f'));
 for(const table of ['quotes','invoices','collection_obligations','customers'])assert.ok(db.queries.find(q=>q.table===table).filters.some(([kind,key,value])=>kind==='eq'&&key==='organization_id'&&value===org),table);
 db.rows.collection_obligations[0].amount_allocated=0;assert.equal((await call(db,'GET','/summary')).data.invoices.find(i=>i.id===inv).paymentStatus,'OVERDUE');
});
test('the screen gets VAT for today from the records, and only this business’s own choices',async()=>{
 const db=database();assert.deepEqual((await call(db,'GET','/summary')).data.vat,{standard:16,choices:[{code:'A',label:'Standard VAT, 16%',rate:16},{code:'C3',label:'Zero-rated, 0%',rate:0},{code:'D',label:'Exempt, no VAT',rate:0}],products:{panel:'C3'}});
 db.rows.vat_changes.push({kind:'STANDARD_RATE',effective_from:'2020-01-01',rate:16.5,confirmed_at:null});assert.equal((await call(db,'GET','/summary')).data.vat.standard,16);
 db.rows.vat_changes[1].confirmed_at='2026-12-31';assert.equal((await call(db,'GET','/summary')).data.vat.choices[0].label,'Standard VAT, 16.5%');
 db.rows.vat_changes.push({kind:'ZERO_RATING_REVIEW',effective_from:'2020-01-01',rate:null,confirmed_at:'2026-12-20'});assert.deepEqual((await call(db,'GET','/summary')).data.vat.products,{},'an older zero-rated choice has to be made again');
 for(const [message,status] of [['SALES_VAT_RATE_CHANGED',409],['SALES_QUOTE_VAT_CHANGED',409]]){db.error={message};const r=await call(db,'POST','/invoices',{id:req,customerId:cust,lines:[]});assert.equal(r.status,status);assert.equal(r.data.code,message);}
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

test('staff quote links use an opaque token hashed before hitting the database, then finalize via the stored approval',async()=>{
 const {createHash}=await import('node:crypto');
 const db=database();
 db.rows.organization_capabilities.push({organization_id:org,capability_key:'COLLECTIONS',status:'ENABLED'});
 const issued=await call(db,'POST','/quotes/'+quote+'/customer-review',{expectedVersion:'2026-12-22T00:00:00Z'});
 assert.equal(issued.status,201,JSON.stringify(issued.data));assert.match(issued.data.token,/^[A-Za-z0-9_-]{43}$/);
 const issue=db.calls[0];
 assert.equal(issue.name,'issue_quote_customer_review');
 assert.equal(issue.args.p_token_hash,createHash('sha256').update(issued.data.token).digest('hex'));
 assert.ok(!JSON.stringify(issue.args).includes(issued.data.token));
 assert.equal(issue.args.p_org,org);assert.equal(issue.args.p_actor,actor);
 const final='/quotes/'+quote+'/customer-review/'+req+'/finalize';
 assert.equal((await call(db,'POST',final,{acceptedByName:'Spoofed name'})).status,422);
 assert.equal((await call(db,'POST',final,{dueDate:today})).status,200);
 assert.equal(db.calls[1].name,'finalize_quote_customer_review');
 assert.deepEqual(db.calls[1].args,{p_org:org,p_actor:actor,p_quote:quote,p_link:req,p_due:today});
 const readonly=database(['sales.read']);
 assert.equal((await call(readonly,'POST','/quotes/'+quote+'/customer-review',{expectedVersion:today})).status,403);
 assert.equal(readonly.calls.length,0);
});
test('installation handoff cannot borrow write authority from Sales alone or trust submitted tenant/equipment evidence',async()=>{
 const path='/quotes/'+quote+'/installation-handoff';
 const input={expectedVersion:'2026-12-22T00:00:00Z',siteId:obl,installationId:null,lineNumbers:[1]};
 const denied=database();
 assert.equal((await call(denied,'POST',path,input)).status,403);assert.equal(denied.calls.length,0);
 const db=database(['sales.read','sales.write','customer.read','site.read','work.execute']);
 db.rows.organization_capabilities.push({organization_id:org,capability_key:'INSTALLATION',status:'ENABLED'});
 assert.equal((await call(db,'POST',path,{...input,organizationId:'another'})).status,422);assert.equal(db.calls.length,0);
 assert.equal((await call(db,'POST',path,input)).status,201);
 assert.equal(db.calls[0].name,'handoff_native_quote_to_installation');
 assert.deepEqual(db.calls[0].args,{p_org:org,p_actor:actor,p_quote:quote,p_version:input.expectedVersion,p_site:obl,p_existing:null,p_lines:[1]});
});
test('public quote review is no-store, strips private fields, and flips no workspace state by itself',async()=>{
 const [{default:express},{createHash},{createPublicQuoteReviewRouter}]=await Promise.all([
  import('express'),import('node:crypto'),import('../server/src/routes/publicQuoteReview.ts')
 ]);
 const token='a'.repeat(43),received=[];
 const quoteView={businessName:'Fixture Solar',quoteNumber:'Q-123',currency:'ZMW',total:280,subtotal:250,tax:30,expiresAt:'2026-12-25T00:00:00Z',
  customerId:'not-for-browser',siteId:'not-for-browser',lines:[{description:'Fixture inverter',quantity:2,unitPrice:125,lineTotal:280,productId:'not-for-browser'}]};
 const db={rpc:async(fn,args)=>{received.push({fn,args});
  if(args.p_token_hash!==createHash('sha256').update(token).digest('hex'))return {error:{message:'QUOTE_REVIEW_UNAVAILABLE expired secret'}};
  if(args.p_decision)return {data:{decision:args.p_decision,decidedAt:'2026-12-22T06:00:00Z',decidedByName:args.p_name,invoiceId:'not-for-browser'}};
  return {data:quoteView};
 }};
 const app=express();app.use(express.json());app.use('/review',createPublicQuoteReviewRouter(db));
 const server=await new Promise(resolve=>{const running=app.listen(0,'127.0.0.1',()=>resolve(running));});
 try{
  const base='http://127.0.0.1:'+server.address().port+'/review/';
  const post=(path,body)=>fetch(base+path,{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}});
  let response=await post('resolve',{token});assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/no-store/);assert.match(response.headers.get('x-robots-tag'),/noindex/);
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  assert.ok(!JSON.stringify(await response.json()).includes('not-for-browser'));
  response=await post('decide',{token,decision:'APPROVED',name:'Test client'});assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{decision:'APPROVED',decidedAt:'2026-12-22T06:00:00Z'});
  response=await post('resolve',{token:'b'.repeat(43)});assert.equal(response.status,404);assert.ok(!(await response.text()).includes('secret'));
  assert.equal((await fetch(base+'resolve?token='+token)).status,404);
  assert.equal((await post('decide',{token,decision:'APPROVED',name:'Test client',quoteId:'injected'})).status,404);
  assert.equal(received.length,3);assert.ok(received.every(call=>call.fn==='respond_to_quote_review'));
  assert.ok(!JSON.stringify(received).includes(token),'Only a token hash reaches the RPC');
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('installation handoff displays applied Collections balance, never infers an unrecorded deposit or accepts an unrelated obligation',async()=>{
 const db=database(['sales.read','sales.write','customer.read','site.read','work.execute']);
 db.rows.organization_capabilities.push({organization_id:org,capability_key:'INSTALLATION',status:'ENABLED'});
 db.rows.quotes[0].status='ACCEPTED';db.rows.quotes[0].site_id=req;
 db.rows.invoices[0].quote_id=quote;
 Object.assign(db.rows.collection_obligations[0],{customer_id:cust,currency:'ZMW',amount_due:760,amount_allocated:250});
 const url='/quotes/'+quote+'/installation-handoff';
 const found=await call(db,'GET',url);
 assert.equal(found.status,200,JSON.stringify(found.data));assert.deepEqual(found.data.payment,{currency:'ZMW',applied:250,outstanding:510,status:'PARTIALLY_PAID'});
 assert.ok(!JSON.stringify(found.data).toLowerCase().includes('deposit'));
 db.rows.collection_obligations[0].customer_id='foreign';
 const mismatched=await call(db,'GET',url);
 assert.equal(mismatched.data.payment,null);
});

test('a saved prospect quotes without a customer; recipient names stay scoped and acceptance uses the existing transaction',async()=>{
 const prospect='00000000-0000-4000-8000-000000000011';
 const db=database(['sales.read','sales.write','customer.read','relationship.read']);
 db.rows.parties=[{id:prospect,organization_id:org,display_name:'Interested business'}, {id:'foreign',organization_id:'foreign',display_name:'Forbidden'}];
 db.rows.quotes[0].customer_id=null;db.rows.quotes[0].prospect_party_id=prospect;
 const list=await call(db,'GET','/summary');assert.equal(list.status,200);assert.equal(list.data.quotes[0].prospectName,'Interested business');assert.equal(list.data.quotes[0].customerName,null);
 const detail=await call(db,'GET','/quotes/'+quote);assert.equal(detail.data.quote.prospectName,'Interested business');
 assert.ok(db.queries.filter(q=>q.table==='parties').every(q=>q.filters.some(([kind,key,value])=>kind==='eq'&&key==='organization_id'&&value===org)));
 const saved=await call(db,'POST','/quotes',{id:req,prospectPartyId:prospect,lines:[{description:'Labour',quantity:1,unitPrice:4000}]});
 assert.equal(saved.status,201);assert.equal(db.calls.at(-1).name,'save_quote');assert.equal(db.calls.at(-1).args.p_payload.prospectPartyId,prospect);assert.ok(!('customerId' in db.calls.at(-1).args.p_payload));
 const count=db.calls.length;
 assert.equal((await call(db,'POST','/quotes',{id:req,prospectPartyId:prospect,customerId:cust,lines:[]})).status,422);
 assert.equal(db.calls.length,count);
 const restricted=database(['sales.read','sales.write']);restricted.rows.quotes[0].prospect_party_id=prospect;restricted.rows.quotes[0].customer_id=null;
 assert.equal((await call(restricted,'GET','/quotes/'+quote)).data.quote.prospectName,null);
 assert.equal((await call(restricted,'POST','/quotes',{id:req,prospectPartyId:prospect,lines:[]})).status,403);
 assert.equal(restricted.calls.length,0);
});

test('only communication-authorized sales staff see the exact source enquiry; its text is never added to quote notes',async()=>{
 const message='00000000-0000-4000-8000-000000000010';
 const allowed=database(['sales.read','sales.write','communication.read','customer.read']);
 allowed.rows.quotes[0].source_enquiry_message_id=message;
 allowed.rows.communication_messages=[{id:message,organization_id:org,connection_id:'conn-1',contact_id:'contact-1'}];
 const original=allowed.rpc;
 allowed.rpc=async(name,args)=>{
   if(name==='read_quote_enquiry'){
     allowed.calls.push({name,args});
     return {data:{id:message,text:'Private budget discussion',channel:'WHATSAPP',at:today},error:null};
   }
   return original(name,args);
 };
 const detail=await call(allowed,'GET','/quotes/'+quote);
 assert.equal(detail.status,200);assert.equal(detail.data.enquiry.text,'Private budget discussion');
 assert.equal(detail.data.enquiry.connectionId,'conn-1');assert.equal(detail.data.enquiry.contactId,'contact-1','staff can answer in the same conversation');
 assert.ok(!JSON.stringify(detail.data.quote).includes('Private budget discussion'));
 assert.ok(!('source_enquiry_message_id' in detail.data.quote));
 assert.deepEqual(allowed.calls[0],{name:'read_quote_enquiry',args:{p_org:org,p_actor:actor,p_message:message,p_customer:cust,p_prospect:null}});
 const limited=database(['sales.read','sales.write','customer.read']);limited.rows.quotes[0].source_enquiry_message_id=message;
 const restricted=await call(limited,'GET','/quotes/'+quote);assert.equal(restricted.status,200);assert.equal(restricted.data.enquiry,null);
 assert.equal(limited.calls.length,0);
 const denied=await call(limited,'POST','/quotes',{id:req,customerId:cust,sourceEnquiryMessageId:message,lines:[]});
 assert.equal(denied.status,403);assert.equal(limited.calls.length,0);
 const save=await call(allowed,'POST','/quotes',{id:req,customerId:cust,sourceEnquiryMessageId:message,lines:[]});
 assert.equal(save.status,201);assert.equal(allowed.calls.at(-1).args.p_payload.sourceEnquiryMessageId,message);
});

test('project funding endpoint only accepts bound owner quote and exact explicit link identity',async()=>{
 const {createProjectFundingRouter}=await import('../server/src/routes/projectFunding.ts');
 const db=database(['organization.manage','sales.read','sales.write','customer.read']);
 db.rows.invoices[0].quote_id=quote;
 const request=(method,url,body,quoteId=quote)=>new Promise((resolve,reject)=>{
  const headers={authorization:'Bearer fixture','x-organization-id':org};let status=200;
  createProjectFundingRouter(db).handle({method,url,params:{quoteId},headers,body,query:{},header:k=>headers[k.toLowerCase()]},{set(){return this;},status(n){status=n;return this;},json(data){resolve({status,data});}},reject);
 });
 const pack=await request('GET','/');
 assert.equal(pack.status,200);assert.equal(pack.data.quote.reference,'Q-0001');assert.equal(pack.data.invoices.length,1);
 assert.equal((await request('GET','/',undefined,req)).status,404);
 const body={id:req,kind:'CONTRACT',targetId:inv,confirmed:true};
 assert.equal((await request('POST','/links',{...body,organizationId:'foreign'})).status,422);
 assert.equal((await request('POST','/links',{...body,confirmed:false})).status,422);
 assert.equal((await request('POST','/links',body)).status,200);
 assert.deepEqual(db.calls[0],{name:'change_quote_project_finance_link',args:{p_org:org,p_actor:actor,p_quote:quote,p_id:req,p_kind:'CONTRACT',p_target:inv,p_confirmed:true,p_remove_reason:null}});
 db.rows.role_permissions=db.rows.role_permissions.filter(r=>r.permissions.key!=='organization.manage');
 assert.equal((await request('GET','/')).status,403);assert.equal((await request('POST','/links',body)).status,403);
 assert.equal(db.calls.length,1);
});
