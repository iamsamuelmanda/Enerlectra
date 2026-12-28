// Private working-capital planning for one project, based on the already-reviewed cost assessment.
// No provider application, credit decision, personal financial record or external network request.
const MAX_CENTS=1_000_000_000_000;
const cents=value=>{
 const str=String(value??'').trim();
 if(!/^(?:0|[1-9]\d{0,10})(?:\.\d{1,2})?$/.test(str))return null;
 const n=Math.round(Number(str)*100);
 return Number.isSafeInteger(n)&&n>=0&&n<=MAX_CENTS?n:null;
};
const day=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const text=(value,max=200)=>typeof value==='string'&&value.trim().length>=3&&value.trim().length<=max&&!/[\u0000-\u001f\u007f]/.test(value)?value.trim():null;
const plusDays=(value,days)=>new Date(Date.parse(value+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
const cash=value=>value/100;
function forecast(rows,opening,delay=0){
 const dated=rows.map(r=>({...r,date:r.kind==='CUSTOMER_RECEIPT'?plusDays(r.date,delay):r.date}));
 // Conservative when only a date is known: costs precede receipts on the same date.
 dated.sort((a,b)=>a.date.localeCompare(b.date)||Number(a.kind==='CUSTOMER_RECEIPT')-Number(b.kind==='CUSTOMER_RECEIPT'));
 let balance=opening,lowest=opening,peakDate=null,finalReceipt=null;
 const timeline=dated.map(r=>{
  balance+=(r.kind==='CUSTOMER_RECEIPT'?r.amount:-r.amount);
  if(balance<lowest){lowest=balance;peakDate=r.date;}
  if(r.kind==='CUSTOMER_RECEIPT')finalReceipt=r.date;
  return {kind:r.kind,description:r.description,date:r.date,amountZmw:cash(r.amount),balanceZmw:cash(balance),reference:r.reference};
 });
 return {peakGapZmw:cash(Math.max(0,-lowest)),peakDate:lowest<0?peakDate:null,endCashZmw:cash(balance),lastExpectedReceipt:finalReceipt,timeline};
}
export function assessFinanceReadiness(assessment,inputs,today=new Date().toISOString().slice(0,10)){
 if(assessment?.state!=='ASSESSED'||!day(today))return {state:'NEEDS_EVIDENCE',missing:['First complete the current supplier and full project cost assessment']};
 const equipment=cents(assessment.landedZmw),total=cents(assessment.totalProjectCostZmw),revenue=cents(assessment.revenueZmw);
 if(!equipment||total===null||total<equipment||!revenue)return {state:'NEEDS_EVIDENCE',missing:['Current equipment, total project costs and projected project revenue']};
 const missing=[];
 const stage=inputs?.stage;
 if(!['PRE_BID','CONTRACT_AWARDED'].includes(stage))missing.push('Choose whether this is an opportunity before award or a confirmed contract');
 const project=text(inputs?.project);
 const contractReference=text(inputs?.contractReference,300);
 if(!project||!contractReference)missing.push('Project and buyer notice or contract reference');
 const opening=cents(inputs?.ownFunds);
 const ownFundsReference=text(inputs?.ownFundsReference,300);
 if(opening===null||!ownFundsReference)missing.push('Available own cash and its source (including documented zero)');
 if(inputs?.confirmed!==true)missing.push('Confirm the dated schedule covers the same project, expected payments and all cash costs');
 const rows=[];let goods=0,other=0,receipts=0;
 if(!Array.isArray(inputs?.rows)||inputs.rows.length<2||inputs.rows.length>24)missing.push('Enter 2–24 dated schedule items');
 else for(const [i,row] of inputs.rows.entries()){
  const kind=row?.kind,amount=cents(row?.amount),desc=text(row?.description,120),reference=text(row?.reference,300);
  if(!['EQUIPMENT','OTHER_COST','CUSTOMER_RECEIPT'].includes(kind)||amount===null||amount<=0||!day(row.date)||row.date<today||row.date>plusDays(today,730)||!desc||!reference){missing.push('Schedule item '+(i+1)+': amount, date, description and source');continue;}
  rows.push({kind,amount,date:row.date,description:desc,reference});
  if(kind==='EQUIPMENT')goods+=amount;else if(kind==='OTHER_COST')other+=amount;else receipts+=amount;
 }
 if(goods!==equipment)missing.push('Equipment cash schedule must equal the reviewed supplier cost');
 if(other!==total-equipment)missing.push('Other cash costs must equal the reviewed remaining project costs');
 if(receipts!==revenue)missing.push('Customer receipts must equal the reviewed expected project revenue');
 if(missing.length)return {state:'NEEDS_EVIDENCE',missing};
 const base=forecast(rows,opening),delayed=forecast(rows,opening,30);
 const documentChecklist=[
  'Signed contract or confirmed purchase order, if awarded; buyer payment terms and any guarantee requirements',
  'Supplier quotation, dates and full delivery cost evidence',
  'Company registration, tax record and relevant business licences',
  'Financial statements, bank statements and existing debt/creditor commitments',
  'Budget, projected cash flow and evidence of the business contribution',
  'Relevant completed jobs, installation evidence and reconciled customer receipts'
 ];
 return {state:'PLANNED',stage,project,contractReference,ownFundsZmw:cash(opening),ownFundsReference,
  equipmentZmw:cash(equipment),otherCostsZmw:cash(total-equipment),projectRevenueZmw:cash(revenue),
  base,delayed,documentChecklist,
  qualification:stage==='PRE_BID'?'Planning only — no contract award or eligible receivable is established.':'Staff-stated award; lender must independently verify the contract and the applicant.',
  preparedOn:today};
}
const money=n=>'ZMW '+Number(n).toFixed(2);
export function financeEvidenceText(plan,supplier){
 if(plan?.state!=='PLANNED')throw new Error('Complete the schedule first');
 const offer=supplier?.commercial,display=value=>String(value??'Not supplied').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,300);
 return [
 'ENERLECTRA — PRIVATE PROJECT FUNDING EVIDENCE (WORKING ESTIMATE)',
 'Prepared: '+plan.preparedOn,'Project: '+plan.project,'Stage: '+plan.stage,'Buyer notice / contract reference: '+plan.contractReference,plan.qualification,
 'Supplier offer: '+display(supplier?.suppliers?.join(' + '))+' | '+display(offer?.exactModel)+' | valid until '+display(offer?.validUntil),
 'Supplier-stated delivered price: '+display(supplier?.deliveredTotal?.currency)+' '+display(supplier?.deliveredTotal?.amount)+'; delivery: '+display(supplier?.latestDelivery),
 'Reviewed equipment cost: '+money(plan.equipmentZmw),'Other costs: '+money(plan.otherCostsZmw),'Expected receipts: '+money(plan.projectRevenueZmw),
 'Own cash available: '+money(plan.ownFundsZmw)+' | source: '+plan.ownFundsReference,
 'Peak projected cash gap: '+money(plan.base.peakGapZmw)+' | date: '+(plan.base.peakDate??'None'),
 'Peak gap if customer receipts are 30 days later: '+money(plan.delayed.peakGapZmw)+' | date: '+(plan.delayed.peakDate??'None'),
 'End cash after planned receipts and costs, before any unlisted costs: '+money(plan.base.endCashZmw),
 'Costs precede receipts on the same day. No new financing inflow or assumed interest rate is included. Any actual financing costs and terms must be incorporated once confirmed.',
 'Expected cash schedule (not actual payments):',
 ...plan.base.timeline.map(r=>[r.date,r.kind,r.description,money(r.amountZmw),'balance '+money(r.balanceZmw),'source '+r.reference].join(' | ')),
 'Documents to assemble and have the lender independently review (not verified by this report):',
 ...plan.documentChecklist.map(d=>'- '+d),
 'This report is a borrower-reviewed scenario, not an application, credit score, offer, approval, tax advice, guarantee or claim of bankability. Nothing has been sent to a finance provider.'
 ].join('\n');
}
