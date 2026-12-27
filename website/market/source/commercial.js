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
  return {state:'ASSESSED',landedZmw:fromCents(cost),totalProjectCostZmw:fromCents(total),
    marginZmw:fromCents(margin),marginPct,meetsTarget:marginPct+1e-9>=target,
    maxEquipmentSpendZmw:fromCents(limit),minimumRevenueZmw:fromCents(Math.ceil(total/(1-target/100))),
    localDifferenceZmw:baseline===null?null:fromCents(baseline-cost)};
}
