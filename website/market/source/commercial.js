// The private request's actual supplier offer is the starting point. No listing price, historic
// opened bid, unknown import charge or client estimate can become an actionable supplier offer.
// The project calculation stays on the buyer's device; it is not published or sent to suppliers.
const MAX_KWACHA = 1e10;
const money = (v) => {
  if (!/^(?:0|[1-9]\d{0,10})(?:\.\d{1,2})?$/.test(String(v ?? '').trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n <= MAX_KWACHA ? Math.round(n * 100) : null;
};
const fromCents = (n) => n / 100;
const validRate = (v) => /^\d{1,6}(?:\.\d{1,8})?$/.test(String(v ?? '').trim()) && Number(v) > 0;
export function projectAssessment(option, data, today = new Date().toISOString().slice(0, 10)) {
  if (option?.kind !== 'FULL' || !option.commercial?.ready) return { state: 'NEEDS_EVIDENCE', missing: option?.commercial?.missing ?? ['An exact supplier-stated all-in offer'] };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(option.commercial.validUntil ?? '') || option.commercial.validUntil < today || option.latestDelivery < today)
    return {state:'NEEDS_EVIDENCE',missing:['Current delivery and quote validity']};
  const quoted = money(option.deliveredTotal?.amount);
  const currency = option.deliveredTotal?.currency;
  if (!quoted || !['ZMW','USD','ZAR'].includes(currency)) return {state:'NEEDS_EVIDENCE',missing:['Quoted landed total and currency']};
  if (currency !== 'ZMW' && (!validRate(data.rate) || !String(data.rateEvidence ?? '').trim()))
    return {state:'NEEDS_EVIDENCE',missing:['An applicable ZMW exchange rate and its date/source']};
  const cost = currency === 'ZMW' ? quoted : Math.round(quoted * Number(data.rate));
  if (!Number.isSafeInteger(cost) || cost > MAX_KWACHA * 100) return {state:'NEEDS_EVIDENCE',missing:['A valid cost in ZMW']};
  const revenue = money(data.revenue);
  const remaining = money(data.remaining);
  if (revenue === null || revenue <= 0 || remaining === null || !data.fullScope)
    return {state:'NEEDS_EVIDENCE',landedZmw:fromCents(cost),missing:['Project revenue, remaining delivery and operating costs, and full-scope confirmation']};
  const target = data.targetMargin === '' || data.targetMargin == null ? 0 : Number(data.targetMargin);
  if (!Number.isFinite(target) || target < 0 || target >= 100) return {state:'NEEDS_EVIDENCE',missing:['A valid target margin from 0 to below 100%']};
  const total = cost + remaining;
  const margin = revenue - total;
  const marginPct = margin / revenue * 100;
  const limit = Math.floor(revenue * (1 - target/100)) - remaining;
  const baseline = data.baseline === '' || data.baseline == null ? null : money(data.baseline);
  if (data.baseline != null && data.baseline !== '' && (!baseline || !data.baselineComparable)) return {state:'NEEDS_EVIDENCE',missing:['A comparable, all-in local delivered price for the same equipment']};
  return {state:'ASSESSED',landedZmw:fromCents(cost),totalProjectCostZmw:fromCents(total),revenueZmw:fromCents(revenue),
    marginZmw:fromCents(margin),marginPct,meetsTarget:marginPct+1e-9>=target,
    maxEquipmentSpendZmw:fromCents(limit),minimumRevenueZmw:fromCents(Math.ceil(total/(1-target/100))),
    localDifferenceZmw:baseline===null?null:fromCents(baseline-cost)};
}

// Separate the supplier's goods price from the buyer's actual carrier and clearing evidence.
// Each cost category must be explicit, including an evidenced zero if included or not applicable.
// This is an estimate only, not an offer that can be ordered or a declaration of taxes due.
export const IMPORT_CHARGES=[
 ['origin','Remaining origin/export charges after named handover'],
 ['freight','International freight to Zambia'],
 ['insurance','Cargo insurance'],
 ['duty','Customs duty and any additional import levy'],
 ['vat','Import VAT or other applicable tax'],
 ['clearing','Clearing and brokerage'],
 ['delivery','Delivery from entry point to the requested site'],
 ['other','Other charges (handling, storage, fees, contingency)'],
];
const isoDay=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const evidence=v=>typeof v==='string'&&v.trim().length>=3&&v.trim().length<=300;
export function assessImportRoute(candidate,inputs,today=new Date().toISOString().slice(0,10)){
 const missing=[];
 if(!candidate?.model||!Number.isInteger(candidate.quantity)||candidate.quantity<=0||!['EXW','FCA','FOB'].includes(candidate.handover?.term)||!candidate.handover?.place||!candidate.origin||!isoDay(candidate.validUntil)||candidate.validUntil<today||!isoDay(candidate.needBy)||candidate.needBy<today||!candidate.warranty)
  return {state:'NEEDS_EVIDENCE',missing:['Current, exact goods-only supplier terms']};
 const amount=money(candidate.goodsSubtotal?.amount);
 const currency=candidate.goodsSubtotal?.currency;
 if(!amount||!['ZMW','USD','ZAR'].includes(currency))return {state:'NEEDS_EVIDENCE',missing:['Exact goods total and supported currency']};
 if(currency!=='ZMW'&&(!validRate(inputs?.rate)||!evidence(inputs?.rateEvidence)||!isoDay(inputs?.rateDate)||inputs.rateDate>today||Date.parse(today)-Date.parse(inputs.rateDate)>7*86400000))
   missing.push('Current dated exchange rate and source for supplier goods');
 const sumGoods=currency==='ZMW'?amount:Math.round(amount*Number(inputs?.rate));
 if(!Number.isSafeInteger(sumGoods)||sumGoods>MAX_KWACHA*100)missing.push('Valid goods value in kwacha');
 let extras=0;
 for(const [key,label] of IMPORT_CHARGES){
   const charge=inputs?.charges?.[key];const v=money(charge?.amount);
   if(v===null||!evidence(charge?.reference)){missing.push(label+' — actual amount and source (including evidenced zero)');continue;}
   extras+=v;
 }
 if(!isoDay(inputs?.arrival)||inputs.arrival<today||!evidence(inputs?.arrivalEvidence))missing.push('Freight provider’s estimated arrival at the specified destination and source');
 if(inputs?.scopeConfirmed!==true)missing.push('Confirmation that the independent quotes cover the same quantity, handover/destination, applicable import date and no duplicated charges');
 if(missing.length)return {state:'NEEDS_EVIDENCE',missing};
 const total=sumGoods+extras;
 if(!Number.isSafeInteger(total)||total>MAX_KWACHA*100)return {state:'NEEDS_EVIDENCE',missing:['Valid total in kwacha']};
 const days=Math.round((Date.parse(candidate.needBy)-Date.parse(inputs.arrival))/86400000);
 const baseline=inputs.comparison;
 const compare=baseline?.kind==='FULL'&&baseline.commercial?.ready&&baseline.commercial.exactModel?.toLowerCase().replace(/[^a-z0-9]/g,'')===candidate.model.toLowerCase().replace(/[^a-z0-9]/g,'')&&baseline.quantity===candidate.quantity&&baseline.deliveredTotal?.currency==='ZMW'&&isoDay(baseline.commercial.validUntil)&&baseline.commercial.validUntil>=today&&baseline.latestDelivery>=today&&baseline.latestDelivery<=candidate.needBy?money(baseline.deliveredTotal.amount):null;
 return {state:'ESTIMATE',goodsZmw:fromCents(sumGoods),otherCostsZmw:fromCents(extras),estimatedLandedZmw:fromCents(total),estimatedArrival:inputs.arrival,daysBeforeNeed:days,meetsNeedBy:days>=0,
  comparableOfferDifferenceZmw:compare===null?null:fromCents(compare-total)};
}
