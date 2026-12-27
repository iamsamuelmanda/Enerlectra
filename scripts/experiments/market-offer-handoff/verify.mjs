// Disposable PGlite. Actual Market/stock/purchase migrations, no live provider or database.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
if(!process.env.PGLITE_MODULE)throw new Error('Set PGLITE_MODULE to local PGlite entry');
const {PGlite}=await import(pathToFileURL(process.env.PGLITE_MODULE));
const db=new PGlite();
const migration=f=>readFile(new URL('../../../supabase/v2/migrations/'+f,import.meta.url),'utf8');
const id=n=>'d4f31b61-4967-4f91-8b53-'+String(n).padStart(12,'0');
const [org,other,actor,foreignActor,viewer,user,foreignUser,viewerUser,ownerRole,viewerRole,member,otherMember,viewerMember,product,foreignProduct,location,supplier,wrongSupplier,request,approval,enquiry,inbound,offer,order,receipt]=Array.from({length:25},(_,i)=>id(i+1));
const rows=async(sql,args=[]) => (await db.query(sql,args)).rows;
try {
 await db.exec(`
 create schema private; create schema auth; create role anon; create role authenticated; create role service_role bypassrls;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
 create table public.organizations(id uuid primary key,status text default 'ACTIVE');
 create table public.actors(id uuid primary key,auth_user_id uuid,status text default 'ACTIVE');
 create table public.memberships(id uuid primary key,organization_id uuid,actor_id uuid,status text default 'ACTIVE');
 create table public.membership_roles(membership_id uuid,role_id uuid,primary key(membership_id,role_id));
 create table public.permissions(id uuid primary key default gen_random_uuid(),key text unique,description text);
 create table public.roles(id uuid primary key,key text unique);
 create table public.role_permissions(role_id uuid,permission_id uuid,primary key(role_id,permission_id));
 create table public.organization_capabilities(organization_id uuid,capability_key text,status text);
 create table public.parties(id uuid primary key,organization_id uuid,email text,display_name text,unique(organization_id,id));
 create table public.customers(id uuid primary key,organization_id uuid,unique(organization_id,id));
 create table public.sites(id uuid primary key,organization_id uuid,customer_id uuid,status text default 'ACTIVE',unique(organization_id,id));
 create table public.assets(id uuid primary key default gen_random_uuid(),organization_id uuid,site_id uuid,customer_id uuid,asset_type text,model text,serial_number text,status text,installed_at timestamptz,updated_at timestamptz,metadata jsonb default '{}',unique(organization_id,id));
 create table public.work_items(id uuid,organization_id uuid);
 create table public.field_service_orders(id uuid,organization_id uuid);
 create table public.installation_orders(id uuid,organization_id uuid);
 create table public.customer_support_cases(id uuid,organization_id uuid);
 create table public.warranty_claims(id uuid,organization_id uuid);
 create table public.sales_document_counters(organization_id uuid,document_kind text check(document_kind in ('QUOTE','INVOICE')),last_number integer,primary key(organization_id,document_kind));
 insert into auth.users values('${user}','buyer@fixture.example',now()),('${foreignUser}','other@fixture.example',now()),('${viewerUser}','viewer@fixture.example',now());
 insert into public.organizations(id) values('${org}'),('${other}');
 insert into public.actors(id,auth_user_id) values('${actor}','${user}'),('${foreignActor}','${foreignUser}'),('${viewer}','${viewerUser}');
 insert into public.roles values('${ownerRole}','OWNER'),('${viewerRole}','VIEWER');
 insert into public.memberships(id,organization_id,actor_id) values('${member}','${org}','${actor}'),('${otherMember}','${other}','${foreignActor}'),('${viewerMember}','${org}','${viewer}');
 insert into public.membership_roles values('${member}','${ownerRole}'),('${otherMember}','${ownerRole}'),('${viewerMember}','${viewerRole}');
 insert into public.organization_capabilities values('${org}','STOCK','ENABLED'),('${other}','STOCK','ENABLED');
 insert into public.parties(id,organization_id,email,display_name) values('${supplier}','${org}','supplier@fixture.example','Fixture supplier'),('${wrongSupplier}','${org}','wrong@fixture.example','Wrong supplier');
 `);
 await db.exec(await migration('238_stock_foundation.sql'));
 const stock=await migration('242_procurement_counts_and_after_sales.sql').catch(async()=>{throw Error('Check actual migration 242 filename');});
 await db.exec(stock.slice(0,stock.indexOf('-- STOCK-TAKING ')));
 const evidence=await migration('157_private_evidence_documents.sql');
 await db.exec(evidence.slice(0,evidence.indexOf('create index')));
 for(const f of ['264_market_sourcing_replies.sql','265_market_sourcing_search_and_send.sql','266_market_sourcing_request_flow.sql','281_market_offer_purchase_handoff.sql','283_market_purchase_cost_evidence.sql'])await db.exec(await migration(f));
 await db.exec(`
 insert into public.permissions(key,description) values('observation.read','Read source evidence') on conflict(key) do nothing;
 insert into public.role_permissions(role_id,permission_id) select '${ownerRole}',id from public.permissions where key='observation.read' on conflict do nothing;
 insert into public.evidence_documents(id,organization_id,uploaded_by_actor_id,original_filename,storage_path,mime_type,byte_size,sha256,status,uploaded_at)
 values('${id(40)}','${org}','${actor}','Fixture invoices.pdf','fixture/40','application/pdf',100,repeat('a',64),'STORED',now()),
 ('${id(41)}','${other}','${foreignActor}','Foreign invoices.pdf','fixture/41','application/pdf',100,repeat('b',64),'STORED',now()),
 ('${id(42)}','${org}','${actor}','Pending.pdf','fixture/42','application/pdf',100,null,'PENDING_UPLOAD',null);
 insert into public.stock_products(id,organization_id,sku,name,tracks_serials) values('${product}','${org}','P-1','Fixture panel',false),('${foreignProduct}','${other}','P-1','Foreign panel',false);
 insert into public.stock_locations(id,organization_id,name) values('${location}','${org}','Warehouse');
 insert into public.market_sourcing_requests(id,buyer_email,summary,status,item_model,quantity,destination_city,destination_country,need_by,email_verified_at)
 values('${request}','buyer@fixture.example','Fixture panel request','OPEN','Fixture panel',2,'Kabwe','Zambia',current_date+10,now());
 insert into public.market_sourcing_approvals(id,request_id,approved_by_email,follow_up_max,follow_up_after_days,valid_until)
 values('${approval}','${request}','buyer@fixture.example',1,2,now()+interval '10 days');
 insert into public.market_sourcing_enquiries(id,request_id,supplier_name,supplier_email,reply_token,status,approval_id)
 values('${enquiry}','${request}','Fixture supplier','supplier@fixture.example','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','SENT','${approval}');
 insert into public.market_sourcing_inbound_emails(id,resend_email_id,webhook_message_id,match_status,enquiry_id,request_id,received_at)
 values('${inbound}','${id(30)}','fixture-event','MATCHED','${enquiry}','${request}',now()-interval '1 hour');
 insert into public.market_sourcing_quotes(id,request_id,enquiry_id,inbound_email_id,status,facts)
 values('${offer}','${request}','${enquiry}','${inbound}','SUPPLIER_STATED',jsonb_build_object('quantityAvailable',jsonb_build_object('value',2,'words','2 in stock','source','email'),
 'deliveredTotal',jsonb_build_object('value',jsonb_build_object('amount',2000,'currency','ZMW'),'words','Delivered total K2000','source','email'),
 'deliveryDate',jsonb_build_object('value',(current_date+5)::text,'words','Delivery by next week','source','email'),
 'validUntil',jsonb_build_object('value',(current_date+3)::text,'source','email','words','Valid for 3 days'),'declined',false,'optOut',false));
 `);
 const read=(o=org,a=actor)=>rows('select public.read_market_offer_for_purchase($1,$2,$3) offer',[o,a,offer]);
 const version=(await read())[0].offer.version;
 const prepare=(oid=order,s=supplier,p=product,confirmed=true,v=version)=>rows('select * from public.prepare_market_offer_purchase($1,$2,$3,$4,$5,$6,$7,$8)',[org,actor,offer,oid,s,p,confirmed,v]);
 await assert.rejects(()=>prepare(order,supplier,product,true,'wrong'),/MARKET_OFFER_STALE/);
 assert.equal((await read())[0].offer.deliveredTotal,2000);
 await assert.rejects(()=>read(other,foreignActor),/MARKET_OFFER_NOT_FOUND/);
 await assert.rejects(()=>read(org,viewer),/PURCHASING_AUTHORITY_REQUIRED/);
 await assert.rejects(()=>prepare(order,supplier,product,false),/MARKET_OFFER_CONFIRM_REQUIRED/);
 await assert.rejects(()=>prepare(order,wrongSupplier),/MARKET_OFFER_SUPPLIER_MISMATCH/);
 await assert.rejects(()=>prepare(order,supplier,foreignProduct),/PURCHASE_LINE_INVALID/);
 assert.equal((await rows('select count(*) n from public.purchase_orders'))[0].n,0);
 const draft=(await prepare())[0];assert.equal(draft.status,'DRAFT');assert.equal(Number(draft.total),2000);
 assert.equal((await prepare())[0].id,order);await assert.rejects(()=>prepare(id(32)),/MARKET_OFFER_USED/);
 assert.equal((await rows('select count(*) n from public.stock_movements'))[0].n,0);
 const origin=(await rows('select * from public.market_offer_purchase_origins'))[0];assert.equal(origin.source_quote_id,offer);
 await assert.rejects(()=>rows('select * from public.receive_purchase_order($1,$2,$3,$4::jsonb)',[org,actor,receipt,JSON.stringify({purchaseOrderId:order,locationId:location,lines:[{lineNumber:1,quantity:2}]})]),/PURCHASE_ORDER_NOT_ORDERED/);
 await rows("select * from public.set_purchase_order_status($1,$2,$3,'ORDERED')",[org,actor,order]);
 const recordCost=(rid=id(50),document=id(40),total=2100,previous=null,reason=null,who=actor,currency='ZMW',o=org)=>rows('select * from public.record_market_purchase_cost_evidence($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[o,who,order,rid,document,total,currency,'Fixture statement all charges',true,previous,reason]);
 await assert.rejects(()=>recordCost(),/MARKET_COST_SCOPE_NOT_RECEIVED/);
 const receive=()=>rows('select * from public.receive_purchase_order($1,$2,$3,$4::jsonb)',[org,actor,receipt,JSON.stringify({purchaseOrderId:order,locationId:location,supplierReference:'Fixture supplier delivery',lines:[{lineNumber:1,quantity:2}]})]);
 assert.equal((await receive())[0].status,'RECEIVED');assert.equal((await receive())[0].status,'RECEIVED');
 assert.equal(Number((await rows('select quantity from public.stock_levels'))[0].quantity),2);
 assert.equal((await rows('select count(*) n from public.stock_movements'))[0].n,1);
 await assert.rejects(()=>recordCost(id(50),id(41)),/MARKET_COST_DOCUMENT_REQUIRED/);
 await assert.rejects(()=>recordCost(id(50),id(42)),/MARKET_COST_DOCUMENT_REQUIRED/);
 await assert.rejects(()=>recordCost(id(50),id(40),2100,null,null,viewer),/MARKET_COST_AUTHORITY_REQUIRED/);
 await assert.rejects(()=>recordCost(id(50),id(40),2100,null,null,foreignActor,'ZMW',other),/MARKET_COST_ORDER_NOT_FOUND/);
 await assert.rejects(()=>recordCost(id(50),id(40),2100,null,null,actor,'USD'),/MARKET_COST_SCOPE_NOT_RECEIVED/);
 const cost=(await recordCost())[0];assert.equal(Number(cost.actual_total),2100);
 assert.equal((await recordCost())[0].id,id(50));
 await assert.rejects(()=>recordCost(id(50),id(40),2101),/MARKET_COST_RECORD_CONFLICT/);
 await assert.rejects(()=>recordCost(id(51)),/MARKET_COST_STALE/);
 const corrected=(await recordCost(id(51),id(40),2130,id(50),'Additional final clearing fee.'))[0];
 assert.equal(corrected.supersedes_id,id(50));assert.equal(Number(corrected.actual_total),2130);
 assert.equal((await rows('select count(*) n from public.market_purchase_cost_evidence'))[0].n,2);
 assert.equal(Number((await rows('select total from public.purchase_orders'))[0].total),2000);
 assert.equal((await rows("select has_function_privilege('authenticated','public.record_market_purchase_cost_evidence(uuid,uuid,uuid,uuid,uuid,numeric,text,text,boolean,uuid,text)','execute') allowed"))[0].allowed,false);
 assert.equal((await rows("select has_table_privilege('anon','public.market_purchase_cost_evidence','select') allowed"))[0].allowed,false);
 await db.query("insert into public.market_sourcing_inbound_emails(id,resend_email_id,webhook_message_id,match_status,enquiry_id,request_id,received_at) values($1,$2,'newer','MATCHED',$3,$4,now())",[id(31),id(33),enquiry,request]);
 await assert.rejects(()=>read(),/MARKET_OFFER_STALE/);
 assert.equal((await rows("select has_function_privilege('authenticated','public.prepare_market_offer_purchase(uuid,uuid,uuid,uuid,uuid,uuid,boolean,text)','execute') allowed"))[0].allowed,false);
 // Install the actual quote and contract table definitions and the new project association.
 const sales=await migration('240_quotes_and_invoices.sql');
 await db.exec(sales.slice(sales.indexOf('create table public.quotes ('),sales.indexOf('create index quotes_customer_idx')));
 const native=await migration('175_native_capability_domain_records.sql');
 await db.exec(native.slice(native.indexOf('create table if not exists public.contracts ('),native.indexOf('create table if not exists public.portfolio_report_definitions')));
 await db.exec(await migration('284_quote_project_finance_links.sql'));
 await db.exec(`insert into public.permissions(key,description) values('organization.manage','Manage'),('sales.read','Read sales'),('sales.write','Write sales'),('customer.read','Read customers') on conflict(key) do nothing;
 insert into public.role_permissions(role_id,permission_id) select '${ownerRole}',id from public.permissions where key in ('organization.manage','sales.read','sales.write','customer.read') on conflict do nothing;
 insert into public.organization_capabilities values('${org}','SALES','ENABLED'),('${org}','CONTRACT_MANAGEMENT','ENABLED'),('${other}','SALES','ENABLED'),('${other}','CONTRACT_MANAGEMENT','ENABLED');
 insert into public.customers(id,organization_id) values('${id(60)}','${org}'),('${id(61)}','${org}'),('${id(62)}','${other}');
 insert into public.quotes(id,organization_id,quote_number,customer_id,created_by_actor_id,status,total) values('${id(63)}','${org}','Q-0001','${id(60)}','${actor}','ACCEPTED',5000),('${id(64)}','${org}','Q-0002','${id(60)}','${actor}','ACCEPTED',7000),('${id(65)}','${other}','Q-0001','${id(62)}','${foreignActor}','ACCEPTED',9000);
 insert into public.contracts(id,organization_id,customer_id,contract_type,title,status,created_by) values('${id(66)}','${org}','${id(60)}','SALE','Matching contract','ACTIVE','${actor}'),('${id(67)}','${org}','${id(61)}','SALE','Wrong customer','ACTIVE','${actor}'),('${id(68)}','${other}','${id(62)}','SALE','Foreign contract','ACTIVE','${foreignActor}');`);
 const projectLink=(qid=id(63),lid=id(69),kind='CONTRACT',target=id(66),confirmed=true,remove=null,who=actor,o=org)=>rows('select * from public.change_quote_project_finance_link($1,$2,$3,$4,$5,$6,$7,$8)',[o,who,qid,lid,kind,target,confirmed,remove]);
 await assert.rejects(()=>projectLink(id(63),id(69),'CONTRACT',id(66),true,null,viewer),/PROJECT_FINANCE_AUTHORITY_REQUIRED/);
 await assert.rejects(()=>projectLink(id(65)),/PROJECT_FINANCE_NOT_FOUND/);
 await assert.rejects(()=>projectLink(id(63),id(69),'CONTRACT',id(67)),/PROJECT_FINANCE_SCOPE_MISMATCH/);
 await assert.rejects(()=>projectLink(id(63),id(69),'CONTRACT',id(68)),/PROJECT_FINANCE_SCOPE_MISMATCH/);
 await assert.rejects(()=>projectLink(id(63),id(69),'CONTRACT',id(66),false),/PROJECT_FINANCE_INVALID/);
 assert.equal((await projectLink())[0].id,id(69));assert.equal((await projectLink())[0].id,id(69));
 await assert.rejects(()=>projectLink(id(64),id(70)),/PROJECT_FINANCE_LINK_CONFLICT/);
 assert.equal((await projectLink(id(63),id(71),'PURCHASE_ORDER',order))[0].purchase_order_id,order);
 await assert.rejects(()=>projectLink(id(64),id(72),'PURCHASE_ORDER',order),/PROJECT_FINANCE_LINK_CONFLICT/);
 assert.ok((await projectLink(id(63),id(71),'PURCHASE_ORDER',order,true,'Wrong project link.'))[0].removed_at);
 assert.equal((await projectLink(id(64),id(72),'PURCHASE_ORDER',order))[0].purchase_order_id,order);
 assert.equal((await rows('select count(*) n from public.stock_movements'))[0].n,1);
 assert.equal((await rows("select has_function_privilege('authenticated','public.change_quote_project_finance_link(uuid,uuid,uuid,uuid,text,uuid,boolean,text)','execute') allowed"))[0].allowed,false);
 assert.equal((await rows("select has_table_privilege('anon','public.quote_project_finance_links','select') allowed"))[0].allowed,false);
 console.log('PASS native project link: same tenant and customer/site, explicit authority, one quote per whole order/contract, reversible audited correction, no stock movement.');
 console.log('PASS actual local PostgreSQL: buyer identity, role, quote freshness, explicit consent, scoped supplier & product, one draft, no premature stock, exact delivered price, one receipt, document-bound actual costs, explicit corrections and original offer preserved.');
} finally {await db.close();}
