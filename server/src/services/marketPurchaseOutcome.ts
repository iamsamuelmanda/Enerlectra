// Native purchase outcome, derived only from the original supplier offer and actual stock receipt records.
// Recording receipt is not independent proof of physical arrival. A documentary staff-reviewed cost record
// is not a provider settlement, stock valuation update or audited accounting result.
type Order = {id:string;status:string;currency:string};
type Line = {quantity_ordered:number|string;quantity_received:number|string};
type Origin = {offer_snapshot:{deliveryDate?:unknown;deliveredTotal?:unknown;currency?:unknown;quantity?:unknown}};
type Receipt = {created_at:string};
type Cost = {id:string;actual_total:number|string;currency:string;recorded_at:string;reference:string;evidence_document_id:string};
const dateOk=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const toLusakaDay=(timestamp:string)=>{const t=Date.parse(timestamp);return Number.isFinite(t)?new Date(t+2*3600000).toISOString().slice(0,10):null;};
const decimal=(x:unknown)=>{if(x==null||typeof x==='boolean')return null;const n=Number(x);return Number.isFinite(n)&&n>=0&&n<=999999999999.99?n:null;};
export function marketPurchaseOutcome(order:Order,lines:Line[],origin:Origin,receipts:Receipt[],cost:Cost|null,canReadCost:boolean,canWriteCost:boolean){
 const snapshot=origin.offer_snapshot;
 const expected=dateOk(snapshot.deliveryDate)?snapshot.deliveryDate:null;
 const quoted=decimal(snapshot.deliveredTotal);
 const currency=typeof snapshot.currency==='string'&&/^[A-Z]{3}$/.test(snapshot.currency)?snapshot.currency:null;
 const offeredQuantity=decimal(snapshot.quantity);
 const sameScope=lines.length===1&&offeredQuantity!==null&&offeredQuantity>0&&decimal(lines[0]?.quantity_ordered)===offeredQuantity&&currency!==null&&order.currency===currency;
 const fullyReceived=sameScope&&order.status==='RECEIVED'&&decimal(lines[0]?.quantity_received)===decimal(lines[0]?.quantity_ordered);
 const dates=receipts.map(r=>toLusakaDay(r.created_at)).filter((d):d is string=>Boolean(d)).sort();
 const last=fullyReceived&&dates.length?dates.at(-1)!:null;
 const arrivalStatus=!sameScope?'SCOPE_CHANGED':!fullyReceived?'NOT_COMPLETE':!last||!expected?'RECEIPT_DATE_UNVERIFIED':last<=expected?'RECEIPT_RECORDED_ON_TIME':'RECEIPT_RECORDED_LATE';
 const actual=canReadCost&&fullyReceived&&last&&cost&&cost.currency===currency?decimal(cost.actual_total):null;
 return {expectedDeliveryOn:expected,recordedReceiptOn:last,arrivalStatus,quotedDeliveredTotal:quoted,currency,
   canReadCost,canRecordCost:Boolean(canWriteCost&&fullyReceived&&last&&quoted!==null),
   ...(actual!==null&&cost?{actualCost:{id:cost.id,total:actual,currency:cost.currency,recordedAt:cost.recorded_at,reference:cost.reference,evidenceDocumentId:cost.evidence_document_id,variance:quoted===null?null:Math.round((actual-quoted)*100)/100,basis:'STAFF_RECORDED_DOCUMENT_EVIDENCE'}}:{actualCost:null})};
}
