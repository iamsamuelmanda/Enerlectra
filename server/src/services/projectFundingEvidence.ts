import type {SupabaseClient} from '@supabase/supabase-js';
import type {TenantContext} from '../platform/tenant/context.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const fundingQuoteReference=/^Q-[0-9]{1,12}$/i;
export const canReadProjectFunding=(t:TenantContext)=>t.permissions.includes('organization.manage')&&t.permissions.includes('sales.read')&&t.operatingContext.capabilities.includes('SALES');
const cap=(t:TenantContext,k:string)=>t.operatingContext.capabilities.includes(k);
const allowed=(t:TenantContext,p:string)=>t.permissions.includes(p);
const num=(v:any):number|null=>v!=null&&typeof v!=='boolean'&&String(v).trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
const round=(n:number)=>Math.round(n*100)/100;
async function many(q:any){const r=await q.limit(101);if(r.error)throw r.error;if((r.data??[]).length>100)throw new Error('PROJECT_FINANCE_TOO_MANY_RECORDS');return (r.data??[]) as any[];}
async function one(q:any){const r=await q.maybeSingle();if(r.error)throw r.error;return r.data as any;}
export async function readProjectFundingEvidence(db:SupabaseClient,t:TenantContext,quoteIdentity:string,includeCandidates=false){
 if(!canReadProjectFunding(t))throw new Error('PROJECT_FINANCE_AUTHORITY_REQUIRED');
 if(!uuid.test(quoteIdentity)&&!fundingQuoteReference.test(quoteIdentity))throw new Error('PROJECT_FINANCE_INVALID');
 const scope=(table:string,columns:string)=>db.from(table).select(columns).eq('organization_id',t.organizationId);
 const q=await one(scope('quotes','id,quote_number,customer_id,site_id,status,currency,total,valid_until,accepted_at,acceptance_reference,updated_at').eq(uuid.test(quoteIdentity)?'id':'quote_number',uuid.test(quoteIdentity)?quoteIdentity:quoteIdentity.toUpperCase()));
 if(!q)throw new Error('PROJECT_FINANCE_NOT_FOUND');
 const missing:string[]=[];
 const business=await one(db.from('organizations').select('id,name').eq('id',t.organizationId));
 const buyer=q.customer_id&&allowed(t,'customer.read')?await one(scope('customers','id,name').eq('id',q.customer_id)):null;
 const site=q.site_id&&allowed(t,'site.read')?await one(scope('sites','id,name,customer_id').eq('id',q.site_id)):null;
 const quote={id:q.id,reference:q.quote_number,status:q.status,currency:q.currency,total:num(q.total),validUntil:q.valid_until,acceptedAt:q.accepted_at,acceptanceReference:q.acceptance_reference,updatedAt:q.updated_at};
 const invoiceRows=await many(scope('invoices','id,invoice_number,quote_id,status,issue_date,due_date,currency,total,collection_obligation_id,customer_id,site_id').eq('quote_id',q.id));
 const invoices=invoiceRows.filter(i=>i.customer_id===q.customer_id&&i.site_id===q.site_id).map(i=>({id:i.id,reference:i.invoice_number,status:i.status,issueDate:i.issue_date,dueDate:i.due_date,currency:i.currency,total:num(i.total),obligationId:i.collection_obligation_id}));
 if(invoices.length!==invoiceRows.length)missing.push('Invoice relationship inconsistency requires review.');
 const links=await many(scope('quote_project_finance_links','id,contract_id,purchase_order_id,linked_at').eq('quote_id',q.id).is('removed_at',null));
 const contractEnabled=cap(t,'CONTRACT_MANAGEMENT')&&allowed(t,'customer.read'),purchaseEnabled=cap(t,'STOCK')&&allowed(t,'purchasing.read');
 const activeContract=links.find(l=>l.contract_id);
 let contract:any=null,terms:any[]=[];
 if(contractEnabled&&activeContract){
   const c=await one(scope('contracts','id,contract_reference,title,status,customer_id,site_id,effective_from,effective_to,updated_at').eq('id',activeContract.contract_id));
   if(c&&q.customer_id&&c.customer_id===q.customer_id&&c.site_id===q.site_id){
    contract={id:c.id,reference:c.contract_reference,title:c.title,status:c.status,effectiveFrom:c.effective_from,effectiveTo:c.effective_to,linkId:activeContract.id,linkedAt:activeContract.linked_at,relationship:'STAFF_CONFIRMED_PROJECT_LINK',updatedAt:c.updated_at};
    terms=(await many(scope('contract_payment_terms','id,title,amount_due,currency,due_at,status,agreement_reference,collection_obligation_id').eq('contract_id',c.id))).map(p=>({id:p.id,title:p.title,amount:num(p.amount_due),currency:p.currency,dueAt:p.due_at,status:p.status,agreementReference:p.agreement_reference,obligationId:p.collection_obligation_id}));
   }else missing.push('Linked contract customer/site no longer matches the quotation; review the link.');
 }
 if(!contract)missing.push(contractEnabled?'No reviewed contract link. A quote is not proof of awarded work.':'Contract work area is not enabled.');
 const purchaseLinks=links.filter(l=>l.purchase_order_id);
 const purchases:any[]=[];
 if(purchaseEnabled&&purchaseLinks.length){
   const ids=purchaseLinks.map(l=>l.purchase_order_id);
   const pos=await many(scope('purchase_orders','id,po_number,status,currency,total,expected_on,ordered_at,updated_at').in('id',ids));
   const receipts=await many(scope('purchase_receipts','id,purchase_order_id,created_at').in('purchase_order_id',ids));
   const actuals=allowed(t,'observation.read')?await many(scope('market_purchase_cost_evidence','id,purchase_order_id,actual_total,currency,reference,recorded_at,supersedes_id').in('purchase_order_id',ids)):[];
   const superseded=new Set(actuals.map(r=>r.supersedes_id).filter(Boolean));
   for(const p of pos){
     const l=purchaseLinks.find(x=>x.purchase_order_id===p.id);
     const a=actuals.find(x=>x.purchase_order_id===p.id&&!superseded.has(x.id));
     purchases.push({id:p.id,reference:p.po_number,status:p.status,currency:p.currency,orderedTotal:num(p.total),expectedDeliveryOn:p.expected_on,orderedAt:p.ordered_at,
       receiptRecords:receipts.filter(r=>r.purchase_order_id===p.id).map(r=>({id:r.id,recordedAt:r.created_at})),actualLandedCost:a?{amount:num(a.actual_total),currency:a.currency,reference:a.reference,recordedAt:a.recorded_at,basis:'STAFF_REVIEWED_DOCUMENT'}:null,
       relationship:'STAFF_CONFIRMED_WHOLE_ORDER',linkId:l.id,linkedAt:l.linked_at});
     if(p.currency!==q.currency||['CANCELLED','CLOSED'].includes(p.status))missing.push('Purchase '+p.po_number+' no longer matches active project scope; review it.');
   }
 }
 if(!purchases.length)missing.push(purchaseEnabled?'No reviewed whole purchase order link.':'Purchasing access or Stock is not enabled.');
 const obligationIds=[...new Set([...invoices.filter(i=>i.status==='ISSUED').map(i=>i.obligationId),...terms.filter(x=>x.status==='AGREED').map(x=>x.obligationId)].filter(Boolean))];
 let collections:any[]=[];
 if(cap(t,'COLLECTIONS')&&obligationIds.length){
   const obligations=await many(scope('collection_obligations','id,customer_id,currency,amount_due,amount_allocated,due_at,status').in('id',obligationIds));
   const allocationRows=await many(scope('collection_allocations','id,obligation_id,attempt_id,amount,currency,confirmed_at,reversed_at').in('obligation_id',obligationIds));
   const allocationIds=allocationRows.map(a=>a.id);
   const attemptsIds=[...new Set(allocationRows.map(a=>a.attempt_id).filter(Boolean))];
   const attempts=attemptsIds.length?await many(scope('collection_attempts','id,obligation_id,status,confirmed_at,connection_id,provider_reference').in('id',attemptsIds)):[];
   const checks=allocationIds.length&&cap(t,'PAYMENT_RECONCILIATION')?await many(scope('payment_reconciliation_cases','id,collection_allocation_id,collection_obligation_id,status,details,settlement_amount,currency').in('collection_allocation_id',allocationIds)):[];
   collections=obligations.filter(o=>o.customer_id===q.customer_id).map(o=>{
     const allocations=allocationRows.filter(a=>a.obligation_id===o.id&&a.currency===o.currency).map(a=>{
       const cases=checks.filter(c=>c.collection_allocation_id===a.id&&c.collection_obligation_id===o.id&&c.currency===o.currency);
       const reversed=a.reversed_at||cases.some(c=>c.details?.statementEvidence?.status==='REVERSED');
       const statement=cases.some(c=>c.details?.statementEvidence?.status==='CONFIRMED'&&['MATCHED','PARTIALLY_MATCHED','RESOLVED'].includes(c.status)&&num(c.settlement_amount)!==null&&Number(c.settlement_amount)>=Number(a.amount));
       const attempt=attempts.some(p=>p.id===a.attempt_id&&p.obligation_id===o.id&&p.status==='SUCCEEDED'&&p.confirmed_at&&p.connection_id&&p.provider_reference);
       return {id:a.id,amount:num(a.amount),recordedAt:a.confirmed_at,basis:reversed?'REVERSED_OR_REPORTED_REVERSAL':statement?'IMPORTED_STATEMENT_MATCH':attempt?'PROVIDER_ATTEMPT_SUCCEEDED':'ALLOCATION_RECORDED_UNVERIFIED'};
     });
     const sum=(k:string)=>round(allocations.filter(a=>a.basis===k).reduce((s,a)=>s+(a.amount??0),0));
     return {id:o.id,currency:o.currency,status:o.status,amountDue:num(o.amount_due),ledgerAllocated:num(o.amount_allocated),dueAt:o.due_at,
       statementMatched:sum('IMPORTED_STATEMENT_MATCH'),providerConfirmed:sum('PROVIDER_ATTEMPT_SUCCEEDED'),unverifiedAllocated:sum('ALLOCATION_RECORDED_UNVERIFIED'),reversedOrReported:sum('REVERSED_OR_REPORTED_REVERSAL'),allocations};
   });
   if(collections.length!==obligationIds.length)missing.push('Some linked collection obligations could not be reconciled to this customer.');
 }
 if(!collections.length)missing.push(cap(t,'COLLECTIONS')?'No linked collection records yet.':'Collections is not enabled; receipt evidence was not read.');
 const installationEnabled=cap(t,'INSTALLATION')&&allowed(t,'work.read')&&allowed(t,'site.read');
 let installation:any=null,commissioning:any[]=[];
 if(installationEnabled){
   const h=await one(scope('native_quote_installation_handoffs','installation_id,linked_at').eq('quote_id',q.id));
   if(h){
     const i=await one(scope('installation_orders','id,title,customer_id,site_id,status,due_at,resolved_at,updated_at').eq('id',h.installation_id));
     if(i&&i.customer_id===q.customer_id&&(q.site_id===null||i.site_id===q.site_id)){
       const delivery=await one(scope('quote_installation_deliveries','installation_id,invoice_id,delivery_id,asset_ids,installed_at').eq('installation_id',i.id));
       installation={id:i.id,title:i.title,status:i.status,dueAt:i.due_at,resolvedAt:i.resolved_at,linkedAt:h.linked_at,installedEquipmentCount:Array.isArray(delivery?.asset_ids)?delivery.asset_ids.length:null,deliveredAt:delivery?.installed_at??null};
       if(cap(t,'COMMISSIONING')){
         const runs=await many(scope('commissioning_runs','id,title,site_id,status,resolved_at').eq('installation_order_id',i.id));
         const scoped=runs.filter(r=>r.site_id===i.site_id);
         const acceptances=scoped.length?await many(scope('commissioning_acceptances','commissioning_run_id,accepted_at').in('commissioning_run_id',scoped.map(r=>r.id))):[];
         commissioning=scoped.map(r=>({id:r.id,title:r.title,status:r.status,acceptedAt:acceptances.find(a=>a.commissioning_run_id===r.id)?.accepted_at??null}));
       }
     }
   }
 }
 if(!installation)missing.push(installationEnabled?'No linked installation evidence yet.':'Installation access or work area is not enabled.');
 if(!commissioning.some(r=>r.acceptedAt))missing.push('No independently recorded commissioning acceptance for this project.');
 if(invoices.some(i=>i.status==='ISSUED')&&terms.some(p=>p.status==='AGREED'))missing.push('Invoice and contract payment terms may represent the same revenue; do not add them together.');
 if(quote.status!=='ACCEPTED')missing.push('Quote not accepted; this is planning evidence only.');
 missing.push('Supplier payment dates and actual money paid, available own cash, remaining labour/other costs and lender requirements must be confirmed. Delivery date is not payment date.');
 const canLink=allowed(t,'sales.write');
 const candidates={contracts:[] as any[],purchaseOrders:[] as any[]};
 if(includeCandidates&&canLink&&contractEnabled&&q.customer_id&&!activeContract){
   let filter=scope('contracts','id,contract_reference,title,status').eq('customer_id',q.customer_id).in('status',['ACTIVE','DRAFT']);
   filter=q.site_id?filter.eq('site_id',q.site_id):filter.is('site_id',null);
   const matches=await many(filter);const linked=matches.length?await many(scope('quote_project_finance_links','contract_id').in('contract_id',matches.map(x=>x.id)).is('removed_at',null)):[];
   candidates.contracts=matches.filter(x=>!linked.some(l=>l.contract_id===x.id));
 }
 if(includeCandidates&&canLink&&purchaseEnabled){
   const candidateResult=await scope('purchase_orders','id,po_number,status,currency,total').eq('currency',q.currency).in('status',['DRAFT','ORDERED','PARTLY_RECEIVED','RECEIVED']).order('updated_at',{ascending:false}).limit(101);
   if(candidateResult.error)throw candidateResult.error;const matches=((candidateResult.data??[]) as any[]).slice(0,100);
   if((candidateResult.data??[]).length>100)missing.push('Only the 100 most recent purchase orders are listed for linking; check older orders separately.');
   const linked=matches.length?await many(scope('quote_project_finance_links','purchase_order_id').in('purchase_order_id',matches.map(x=>x.id)).is('removed_at',null)):[];
   candidates.purchaseOrders=matches.filter(x=>!linked.some(l=>l.purchase_order_id===x.id));
 }
 const linkControls=links.filter(l=>(l.contract_id&&contractEnabled)||(l.purchase_order_id&&purchaseEnabled)).map(l=>({id:l.id,targetId:l.contract_id??l.purchase_order_id,kind:l.contract_id?'CONTRACT':'PURCHASE_ORDER'}));
 return {organizationId:t.organizationId,businessName:business?.name??null,buyerName:buyer?.name??null,siteName:site&&(site.customer_id===q.customer_id||site.customer_id===null)?site.name:null,checkedAt:new Date().toISOString(),quote,invoices,contract,terms,purchases,collections,installation,commissioning,missing,canLink,candidates,linkControls,basis:'PRIVATE_PROJECT_RECORDS_NOT_LOAN_APPROVAL'};
}
export type ProjectFundingEvidence=Awaited<ReturnType<typeof readProjectFundingEvidence>>;
export function fundingIntent(message:string){
 if(!/\b(?:funding|financ(?:e|ing)|bankab(?:le|ility)|working capital|lender)\b/i.test(message))return null;
 const refs=[...new Set((message.match(/\bQ-[0-9]{1,12}\b/gi)??[]).map(x=>x.toUpperCase()))];
 return refs.length||/\b(?:prepare|show|read|retrieve|review|check|get)\b.{0,50}\b(?:funding|financing) evidence\b/i.test(message)?{reference:refs.length===1?refs[0]:null}:null;
}
export function fundingSummary(e:ProjectFundingEvidence){
 const m=(n:number|null,c:string)=>n===null?'not recorded':c+' '+n.toLocaleString('en-ZM',{minimumFractionDigits:2,maximumFractionDigits:2});
 const lines=[e.quote.reference+' is '+e.quote.status.toLowerCase()+', with a quoted total of '+m(e.quote.total,e.quote.currency)+'.'];
 for(const i of e.invoices.filter(i=>i.status==='ISSUED'))lines.push('Issued invoice '+i.reference+': '+m(i.total,i.currency)+' due '+i.dueDate+'.');
 if(e.contract)lines.push('Staff-linked contract '+(e.contract.reference||e.contract.title)+' is '+e.contract.status.toLowerCase()+'.');
 for(const p of e.terms.filter(p=>p.status==='AGREED'))lines.push('Agreed contract payment '+p.title+': '+m(p.amount,p.currency)+' due '+p.dueAt+'.');
 for(const p of e.purchases)lines.push('Staff-linked purchase '+p.reference+': '+m(p.orderedTotal,p.currency)+' ('+p.status.toLowerCase()+').'+(p.actualLandedCost?' Actual documentary landed cost: '+m(p.actualLandedCost.amount,p.actualLandedCost.currency)+'.':''));
 for(const c of e.collections)lines.push('Collection record: '+m(c.statementMatched,c.currency)+' statement-matched, '+m(c.providerConfirmed,c.currency)+' provider-attempt confirmed, '+m(c.unverifiedAllocated,c.currency)+' recorded without provider verification, '+m(c.reversedOrReported,c.currency)+' reversed/reported reversal. These categories are not new available cash.');
 if(e.installation)lines.push('Linked installation: '+e.installation.status.toLowerCase()+'.');
 for(const r of e.commissioning)lines.push(r.acceptedAt?'Independent commissioning acceptance recorded '+r.acceptedAt+'.':'Commissioning '+r.status.toLowerCase()+'; no independent acceptance recorded.');
 return {summary:'I retrieved the current project evidence for '+e.quote.reference+'.',rationale:[...lines,'Still needed: '+e.missing.join(' '),'This is private operational evidence, not a loan application or eligibility decision. Open the quote in Sales to review and download the full pack.'].join('\n')};
}
