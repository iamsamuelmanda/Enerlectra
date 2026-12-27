// Enerlectra Market sourcing page. Submits a request, then (from the private emailed link) confirms
// the email, shows Ellie's picks and the exact enquiries, takes the buyer's one approval, and shows
// the answer. The private key lives only in the link's #fragment and is sent in POST bodies.
// Everything shown comes from the server and is written with textContent, never as HTML.
import { projectAssessment, assessImportRoute, IMPORT_CHARGES } from './commercial.js';
import { assessFinanceReadiness, financeEvidenceText } from './finance-readiness.js';
const API = '/api/market/sourcing';

export const sourcingMessages = {
  ITEM_REQUIRED: 'Add the exact item or model.', QUANTITY_INVALID: 'Add a quantity between 1 and 100,000.',
  DESTINATION_REQUIRED: 'Add where it should be delivered.', NEED_BY_INVALID: 'Pick a need-by date after today and within a year.',
  EMAIL_INVALID: 'Check the email address.', TOO_MANY_REQUESTS: 'Too many requests from here. Try again later.',
  NOT_FOUND: 'This link is not valid. Check you opened the whole link from the email.', LINK_EXPIRED: 'This link has expired. Please send the request again.',
  ENQUIRIES_INVALID: 'Pick at least one supplier to ask.', ALREADY_APPROVED: 'You already approved this request.',
  OPPORTUNITY_LINE_REVIEW: 'Check the published equipment line before asking Ellie to source it.',
  OPPORTUNITY_LINE_CHANGED: 'This equipment line has changed, or its model or quantity no longer matches. Reopen the latest opportunity and review it.',
  OPPORTUNITY_NOT_OPEN: 'This opportunity is no longer verified as open. You can start a standalone equipment request instead.',
  MARKET_SOURCING_CLOSED: 'Sourcing requests are not open yet.',
};

const STAGE_TEXT = {
  CONFIRM_EMAIL: 'Confirming your email…', SEARCHING: 'Ellie is checking suppliers…',
  NO_MATCH: 'Ellie could not find a supplier who can meet this request. Nobody was contacted.',
  READY_TO_APPROVE: 'Ellie found these suppliers. Untick any you do not want her to ask, then approve. Nothing is sent until you do.',
  IN_PROGRESS: 'Ellie has asked the suppliers you approved.', CANCELLED: 'You cancelled this request. No more emails will be sent.', CLOSED: 'This request is closed.',
};

function el(doc, tag, text, cls) { const n = doc.createElement(tag); if (text != null) n.textContent = String(text); if (cls) n.className = cls; return n; }

export function parseLink(hash) {
  const params = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  const r = params.get('r'); const k = params.get('k');
  return r && k && /^[0-9a-f-]{36}$/i.test(r) && /^[A-Za-z0-9_-]{43}$/.test(k) ? { id: r, key: k } : null;
}

async function post(fetcher, path, body) {
  const response = await fetcher(API + path, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.code || 'ERROR'), { code: data.code });
  return data;
}

const kwacha = n => 'K' + Number(n).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function renderFundingPlan(doc,assessment,offer,opportunity){
  const details=el(doc,'details',null,'market-project-check');
  details.append(el(doc,'summary','Prepare funding evidence'),el(doc,'p','Ellie uses the reviewed equipment and project totals above. Add when cash actually needs to leave and when the customer is expected to pay. Keep this private until you choose to export. Do not enter bank account numbers or identity documents here.'));
  const form=el(doc,'form',null,'market-sourcing-form');
  const field=(parent,label,name,type='text',value='')=>{
    const wrap=el(doc,'label',label),input=doc.createElement('input');
    input.name=name;input.type=type;input.value=String(value);
    if(type==='number'){input.min='0';input.max='10000000000';input.step='.01';input.inputMode='decimal';}else if(type==='text')input.maxLength=300;
    wrap.append(input);parent.append(wrap);return input;
  };
  let publicNotice='';
  try{const url=new URL(opportunity?.noticeUrl);if(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash)publicNotice=url.href.slice(0,300);}catch{}
  const project=field(form,'Project name','project','text',opportunity?.title?.slice(0,200)??''),reference=field(form,'Buyer notice or contract reference','contractReference','text',publicNotice);
  const stageLabel=el(doc,'label','Project stage'),stage=doc.createElement('select');
  for(const [v,t] of [['PRE_BID','Planning before contract award'],['CONTRACT_AWARDED','Contract awarded (requires evidence)']]){const o=el(doc,'option',t);o.value=v;stage.append(o);}
  stageLabel.append(stage);form.append(stageLabel);
  stage.addEventListener('change',()=>{if(stage.value==='CONTRACT_AWARDED'&&reference.value===publicNotice)reference.value='';});
  const ownFunds=field(form,'Own cash available for this project (K)','ownFunds','number');
  const ownSource=field(form,'Own cash source or evidence reference','ownFundsReference');
  form.append(el(doc,'p','Include all future project cash costs and customer receipts. Split any deposit or milestone payments into separate rows; do not count a signed quote or awarded contract as cash received.'));
  const rowsBox=el(doc,'div',null,'market-funding-schedule'),rows=[];
  const status=el(doc,'div',null,'market-project-result');status.setAttribute('role','status');
  const confirmed=doc.createElement('input');confirmed.type='checkbox';
  function invalidate(){confirmed.checked=false;status.replaceChildren();}
  function addRow(kind='OTHER_COST',amount='',description=''){
    if(rows.length>=24)return;
    const group=el(doc,'fieldset',null,'market-sourcing-pick');
    group.append(el(doc,'legend','Cash schedule item'));
    const kindLabel=el(doc,'label','Type'),type=doc.createElement('select');
    for(const [v,t] of [['EQUIPMENT','Equipment payment'],['OTHER_COST','Other project cost'],['CUSTOMER_RECEIPT','Expected customer receipt']]){const o=el(doc,'option',t);o.value=v;type.append(o);}
    type.value=kind;kindLabel.append(type);group.append(kindLabel);
    const desc=field(group,'Description','description','text',description);
    desc.maxLength=120;
    const amountField=field(group,'Amount (K)','amount','number',amount);
    const date=field(group,'Expected cash date','date','date');
    const source=field(group,'Payment terms or evidence reference','reference');
    const row={type,desc,amountField,date,source,group};rows.push(row);
    const remove=el(doc,'button','Remove item','btn');remove.type='button';remove.addEventListener('click',()=>{rows.splice(rows.indexOf(row),1);group.remove();invalidate();});group.append(remove);rowsBox.append(group);invalidate();
  }
  form.append(rowsBox);
  addRow('EQUIPMENT',assessment.landedZmw,'Supplier equipment payment');
  if(assessment.totalProjectCostZmw>assessment.landedZmw)addRow('OTHER_COST',Math.round((assessment.totalProjectCostZmw-assessment.landedZmw)*100)/100,'Remaining project costs');
  addRow('CUSTOMER_RECEIPT',assessment.revenueZmw,'Expected customer payment');
  const add=el(doc,'button','Add cash schedule item','btn');add.type='button';add.addEventListener('click',()=>addRow());form.append(add);
  const confirmLabel=el(doc,'label',null,'market-project-check-confirm');confirmLabel.append(confirmed,el(doc,'span','I reviewed these dates, cash amounts and references against the full project scope.'));form.append(confirmLabel);
  const submit=el(doc,'button','Check funding gap','btn dark');submit.type='submit';form.append(submit);
  form.addEventListener('input',e=>{if(e.target!==confirmed)invalidate();else status.replaceChildren();});
  form.addEventListener('submit',e=>{
    e.preventDefault();
    const plan=assessFinanceReadiness(assessment,{stage:stage.value,project:project.value,contractReference:reference.value,ownFunds:ownFunds.value,ownFundsReference:ownSource.value,confirmed:confirmed.checked,rows:rows.map(r=>({kind:r.type.value,description:r.desc.value,amount:r.amountField.value,date:r.date.value,reference:r.source.value}))});
    status.replaceChildren();
    if(plan.state!=='PLANNED'){const list=el(doc,'ul');plan.missing.forEach(m=>list.append(el(doc,'li',m)));status.append(el(doc,'h4','Not enough evidence to calculate a funding gap'),list);return;}
    status.append(el(doc,'h4','Estimated peak cash gap: '+kwacha(plan.base.peakGapZmw)),el(doc,'p',plan.qualification),el(doc,'p','When needed: '+(plan.base.peakDate??'No gap in this schedule')),el(doc,'p','If customer receipts arrive 30 days late: '+kwacha(plan.delayed.peakGapZmw)),el(doc,'p','Cash remaining after planned costs and receipts: '+kwacha(plan.base.endCashZmw)),el(doc,'small','No financing rate, repayment schedule, approval or loan eligibility is assumed. The lender must assess the evidence and actual terms.'));
    const list=el(doc,'ul');plan.documentChecklist.forEach(d=>list.append(el(doc,'li',d)));
    status.append(el(doc,'h4','Evidence a financier may request'),list);
    const preview=el(doc,'details'),summary=el(doc,'summary','Review the private evidence pack'),body=el(doc,'pre',financeEvidenceText(plan,offer));body.style.whiteSpace='pre-wrap';body.style.overflowWrap='anywhere';preview.append(summary,body);
    const download=el(doc,'button','Download private evidence pack','btn dark');download.type='button';download.addEventListener('click',()=>{
      const url=URL.createObjectURL(new Blob([financeEvidenceText(plan,offer)],{type:'text/plain;charset=utf-8'}));const link=doc.createElement('a');link.href=url;link.download='enerlectra-project-funding-evidence.txt';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    });status.append(preview,download);
  });
  details.append(form,status);return details;
}
function renderProjectCheck(doc, options, opportunity) {
  const ready = options.filter(o => o.kind === 'FULL' && o.commercial?.ready);
  if (!ready.length) return null;
  const box = el(doc, 'section', null, 'market-sourcing-pick market-project-check');
  box.append(el(doc,'h3','Can this project make money?'),
    el(doc,'p','Use the supplier-stated all-in amount, not a catalogue price. This calculation stays private on this device. Confirm tax treatment, technical suitability, financing and warranty before committing.'));
  const form = el(doc,'form',null,'market-sourcing-form');
  const createField = (labelText, name, {text=false, min='0', max, step='0.01'}={}) => {
    const label = el(doc,'label',labelText); const input = doc.createElement('input');
    input.name=name; input.type=text?'text':'number'; if (!text) { input.min=min; input.max=max??'10000000000'; input.step=step; input.inputMode='decimal'; }
    label.append(input); form.append(label); return {label,input};
  };
  const chooseLabel=el(doc,'label','Supplier offer'); const choose=doc.createElement('select');
  for(const [i,o] of ready.entries()){const opt=el(doc,'option',o.suppliers.join(' + ')+' · '+o.deliveredTotal.currency+' '+o.deliveredTotal.amount); opt.value=String(i); choose.append(opt);}
  chooseLabel.append(choose);form.append(chooseLabel);
  const fx=createField('Kwacha per unit of quote currency','rate',{step:'0.00000001',min:'0.00000001'});
  const fxSource=createField('Exchange rate date and source','rateEvidence',{text:true});
  fxSource.input.maxLength=200;
  const revenue=createField('Expected project revenue (K)','revenue');
  const remaining=createField('All remaining project costs (K)','remaining');
  form.append(el(doc,'small','Include installation and other equipment, transport not included in the offer, tax costs, labour, finance, warranty, contingency and bid/contract costs. Use the total cash amounts; actual accounting profit and tax treatment need finance confirmation.'));
  const scope=doc.createElement('input');scope.type='checkbox';scope.name='fullScope';const scopeLabel=el(doc,'label',null,'market-project-check-confirm');
  scopeLabel.append(scope,el(doc,'span','I checked the full scope and all cash costs and revenue on a consistent basis.'));form.append(scopeLabel);
  const target=createField('Target profit margin % (optional)','targetMargin',{max:'99.99'});target.input.placeholder='0';
  const baseline=createField('Usual local delivered price for this exact item and quantity (K, optional)','baseline');
  const same=doc.createElement('input');same.type='checkbox';const sameLabel=el(doc,'label',null,'market-project-check-confirm');sameLabel.append(same,el(doc,'span','The local price is confirmed for the same specification, quantity and tax basis.'));form.append(sameLabel);
  const btn=el(doc,'button','Check project costs','btn dark');btn.type='submit';form.append(btn);
  const result=el(doc,'div',null,'market-project-result'); result.setAttribute?.('role','status');result.setAttribute?.('aria-live','polite');
  const selectCurrency=()=>{
    const o=ready[Number(choose.value)||0]; const foreign=o.deliveredTotal.currency!=='ZMW';
    fx.label.hidden=!foreign;fxSource.label.hidden=!foreign;result.replaceChildren?.(); scope.checked=false;same.checked=false;
    fx.input.value='';fxSource.input.value='';
  };
  choose.addEventListener('change',selectCurrency);selectCurrency();
  form.addEventListener('input',()=>result.replaceChildren?.());
  form.addEventListener('submit',(e)=>{
    e.preventDefault();
    const o=ready[Number(choose.value)||0];
    const r=projectAssessment(o,{rate:fx.input.value,rateEvidence:fxSource.input.value,revenue:revenue.input.value,remaining:remaining.input.value,fullScope:scope.checked,targetMargin:target.input.value,baseline:baseline.input.value,baselineComparable:same.checked});
    result.replaceChildren();
    if(r.state!=='ASSESSED'){result.append(el(doc,'p',r.missing.join('; ')+'. No project recommendation yet.'));if(r.landedZmw!=null)result.append(el(doc,'p','Equipment cost at stated rate: '+kwacha(r.landedZmw)));return;}
    result.append(el(doc,'h4',r.meetsTarget?'Meets your stated cash margin target':'Below your stated cash margin target'),
      el(doc,'p','Equipment cash cost: '+kwacha(r.landedZmw)),el(doc,'p','Modelled total project cost: '+kwacha(r.totalProjectCostZmw)),
      el(doc,'p','Modelled cash surplus before any unlisted costs: '+kwacha(r.marginZmw)+' ('+r.marginPct.toFixed(1)+'%)'),
      el(doc,'p','Maximum equipment spend at your target: '+kwacha(r.maxEquipmentSpendZmw)),el(doc,'p','Minimum project revenue at your target: '+kwacha(r.minimumRevenueZmw)));
    if(r.localDifferenceZmw!=null)result.append(el(doc,'p',r.localDifferenceZmw>=0?'Indicative saving against checked local price: '+kwacha(r.localDifferenceZmw):'Local price is lower by '+kwacha(-r.localDifferenceZmw)));
    result.append(el(doc,'small','This is an estimate using your confirmed inputs, not a guaranteed saving or bid approval.'),renderFundingPlan(doc,r,o,opportunity));
  });box.append(form,result);return box;
}

function renderImportCheck(doc,candidates,options){
  if(!candidates?.length)return null;
  const box=el(doc,'section',null,'market-sourcing-pick market-project-check');
  box.append(el(doc,'h3','Check a direct import route'),el(doc,'p','These are goods-only supplier quotes with a named handover point. Freight, insurance, customs and delivery must come from separate current evidence. No unconfirmed cost is treated as zero and no purchase is prepared from an estimate.'));
  const chooseLabel=el(doc,'label','Goods-only offer'),choose=doc.createElement('select');
  candidates.forEach((c,i)=>{const o=el(doc,'option',c.supplierName+' · '+c.goodsSubtotal.currency+' '+c.goodsSubtotal.amount);o.value=String(i);choose.append(o);});chooseLabel.append(choose);
  const form=el(doc,'form',null,'market-sourcing-form');form.append(chooseLabel);
  const info=el(doc,'p');form.append(info);
  const field=(label,type,step)=>{
    const wrap=el(doc,'label',label);const input=doc.createElement('input');input.type=type;
    if(type==='number'){input.min='0';input.step=step??'0.01';input.inputMode='decimal';}
    if(type==='text')input.maxLength=300;wrap.append(input);form.append(wrap);return {wrap,input};
  };
  const rate=field('Kwacha per supplier quote currency','number','0.00000001');
  const date=field('Exchange rate date','date');const rateEvidence=field('Exchange rate source','text');
  form.append(el(doc,'small','For each independently quoted charge, enter its kwacha amount and named source/reference. Use 0 only when the source confirms it was included or not applicable. Include documented conversion where the quote is in another currency.'));
  const charges={};
  for(const [key,label] of IMPORT_CHARGES){
    const group=el(doc,'fieldset',null,'market-sourcing-pick');group.append(el(doc,'legend',label));
    const amountLabel=el(doc,'label',label+' (K)');const amount=doc.createElement('input');amount.type='number';amount.min='0';amount.step='0.01';amount.inputMode='decimal';amountLabel.append(amount);
    const sourceLabel=el(doc,'label',label+' — evidence reference');const reference=doc.createElement('input');reference.type='text';reference.maxLength=300;sourceLabel.append(reference);group.append(amountLabel,sourceLabel);form.append(group);charges[key]={amount,reference};
  }
  const arrival=field('Freight provider’s estimated arrival at destination','date');const arrivalEvidence=field('Arrival quote reference','text');
  const compareLabel=el(doc,'label','Compare to a supplier-stated all-in offer in kwacha (optional)');const compare=doc.createElement('select');let opt=el(doc,'option','No comparison');opt.value='';compare.append(opt);
  compareLabel.append(compare);form.append(compareLabel);
  const check=doc.createElement('input');check.type='checkbox';const confirmed=el(doc,'label',null,'market-project-check-confirm');
  confirmed.append(check,el(doc,'span','I checked the independent evidence covers the same goods, quantity, handover, destination and import date; no charges are counted twice.'));form.append(confirmed);
  const submit=el(doc,'button','Calculate independent landed estimate','btn dark');submit.type='submit';form.append(submit);
  const result=el(doc,'div',null,'market-project-result');result.setAttribute?.('role','status');result.setAttribute?.('aria-live','polite');
  const selected=()=>candidates[Number(choose.value)||0];
  const reset=()=>{
    const o=selected();const foreign=o.goodsSubtotal.currency!=='ZMW';
    info.textContent=o.quantity+' × '+o.model+'. '+o.handover.term+' '+o.handover.place+' · country of origin '+o.origin+' · destination '+o.destination+' · needed by '+o.needBy+'. Warranty: '+o.warranty+'. Quote valid until '+o.validUntil+'. Packing: '+(o.packing??'not confirmed; ask for package weight and dimensions before getting a freight quote')+'.';
    rate.wrap.hidden=!foreign;date.wrap.hidden=!foreign;rateEvidence.wrap.hidden=!foreign;
    rate.input.value='';date.input.value='';rateEvidence.input.value='';
    for(const c of Object.values(charges)){c.amount.value='';c.reference.value='';}arrival.input.value='';arrivalEvidence.input.value='';check.checked=false;
    compare.replaceChildren();let blank=el(doc,'option','No comparison');blank.value='';compare.append(blank);
    options.forEach((other,i)=>{if(other.kind==='FULL'&&other.commercial?.ready&&other.deliveredTotal.currency==='ZMW'&&other.quantity===o.quantity&&other.commercial.exactModel?.toLowerCase().replace(/[^a-z0-9]/g,'')===o.model.toLowerCase().replace(/[^a-z0-9]/g,'')){const p=el(doc,'option',other.suppliers.join(' + ')+' · K'+other.deliveredTotal.amount);p.value=String(i);compare.append(p);}});
    result.replaceChildren();
  };
  choose.addEventListener('change',reset);reset();
  form.addEventListener('input',e=>{if(e.target!==check)check.checked=false;result.replaceChildren();});form.addEventListener('submit',e=>{
    e.preventDefault();const values=Object.fromEntries(Object.entries(charges).map(([key,c])=>[key,{amount:c.amount.value,reference:c.reference.value}]));
    const r=assessImportRoute(selected(),{rate:rate.input.value,rateDate:date.input.value,rateEvidence:rateEvidence.input.value,charges:values,arrival:arrival.input.value,arrivalEvidence:arrivalEvidence.input.value,scopeConfirmed:check.checked,comparison:compare.value===''?null:options[Number(compare.value)]});
    result.replaceChildren();
    if(r.state==='NEEDS_EVIDENCE'){const list=el(doc,'ul');r.missing.forEach(m=>list.append(el(doc,'li',m)));result.append(el(doc,'p','No landed estimate yet — missing evidence:'),list);return;}
    result.append(el(doc,'h4',r.meetsNeedBy?'Estimated arrival meets need-by date':'Estimated arrival misses need-by date'),
      el(doc,'p','Goods at stated exchange rate: '+kwacha(r.goodsZmw)),el(doc,'p','All other evidenced charges: '+kwacha(r.otherCostsZmw)),el(doc,'p','Estimated landed cash cost: '+kwacha(r.estimatedLandedZmw)),
      el(doc,'p','Estimated arrival: '+r.estimatedArrival+'. '+(r.daysBeforeNeed>=0?r.daysBeforeNeed+' days before need-by':Math.abs(r.daysBeforeNeed)+' days after need-by')+'.'));
    if(r.comparableOfferDifferenceZmw!=null)result.append(el(doc,'p',r.comparableOfferDifferenceZmw>=0?'Indicative difference below the delivered offer: '+kwacha(r.comparableOfferDifferenceZmw):'Delivered offer is cheaper by '+kwacha(-r.comparableOfferDifferenceZmw)));
    result.append(el(doc,'small','Estimate from the evidence entered; not a confirmed tax assessment, delivery promise, bid decision or order. Actual payments and receipt still need verification.'));
  });box.append(form,result);return box;
}

export function renderRequest(doc, view, onApprove, onCancel) {
  const box = el(doc, 'div', null, 'market-sourcing-request');
  box.append(el(doc, 'h2', `${view.item.quantity} x ${view.item.model}`), el(doc, 'p', `Delivered to ${view.item.destination} by ${view.item.needBy}`));
  if(view.opportunity){
    const notice=el(doc,'section',null,'market-sourcing-pick');notice.append(el(doc,'h3',view.opportunity.title),
      el(doc,'p',view.opportunity.stillOpen?'Official opportunity was verified as open when checked.':'This opportunity is no longer verified as open. Do not use this sourcing request as authority to bid.'),
      el(doc,'p','Bid deadline: '+view.opportunity.respondByLabel+'. This request covers one equipment line only; submit the complete quantities and requirements from the buyer’s latest notice.'));
    try{const url=new URL(view.opportunity.noticeUrl);if(url.protocol==='https:'){const a=el(doc,'a','Buyer’s published notice');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';notice.append(a);}}catch{}
    if(view.opportunityLine){
      const line=view.opportunityLine;
      notice.append(el(doc,'p',`Selected equipment: ${line.quantity} × ${line.description}${line.page?' (PDF page '+line.page+')':''}.`),
        el(doc,'small',line.stillCurrent?'Source line is still present; buyer checked the exact item and quantity.':'Source line has changed or cannot be verified. Do not approve new enquiries until you check it.'));
      if(line.guideline)notice.append(el(doc,'p','This is a published guideline quantity, not a verified final design.'));
    }
    box.append(notice);
  }
  box.append(el(doc, 'p', STAGE_TEXT[view.stage] ?? '', 'market-sourcing-stage'));
  if (view.stage === 'READY_TO_APPROVE' && (!view.opportunity||view.opportunity.stillOpen) && (!view.opportunityLine||view.opportunityLine.stillCurrent)) {
    const form = el(doc, 'form'); form.noValidate = true;
    for (const p of view.picks) {
      const item = el(doc, 'fieldset', null, 'market-sourcing-pick');
      const label = el(doc, 'label'); const box2 = doc.createElement('input'); box2.type = 'checkbox'; box2.name = 'enquiry'; box2.value = p.enquiryId; box2.checked = true;
      label.append(box2, el(doc, 'strong', ` ${p.supplier}`)); item.append(label, el(doc, 'p', p.reason));
      if (p.unknowns.length) { const ul = el(doc, 'ul'); for (const u of p.unknowns) ul.append(el(doc, 'li', `Still to confirm: ${u}`)); item.append(ul); }
      const details = el(doc, 'details'); details.append(el(doc, 'summary', 'The exact email Ellie will send'), el(doc, 'p', `To: ${p.message.to}`), el(doc, 'p', `Subject: ${p.message.subject}`), el(doc, 'pre', p.message.text));
      item.append(details); form.append(item);
    }
    const follow = el(doc, 'label', 'Follow-ups if a supplier does not answer '); const select = doc.createElement('select'); select.name = 'follow_up_max';
    for (const [v, t] of [['0', 'none'], ['1', 'one, after 2 days'], ['2', 'up to two, 2 days apart']]) { const o = el(doc, 'option', t); o.value = v; if (v === '1') o.selected = true; select.append(o); }
    follow.append(select); form.append(follow);
    form.append(el(doc, 'button', 'Approve and let Ellie send these', 'btn dark'));
    form.addEventListener('submit', (e) => { e.preventDefault(); const ids = [...form.querySelectorAll('input[name=enquiry]:checked')].map(i => i.value); onApprove(ids, Number(select.value)); });
    box.append(form);
  }
  if (view.answer) {
    const a = view.answer;
    if (a.state === 'OPTIONS_READY') {
      box.append(el(doc, 'h3', 'Options you can act on'));
      for (const o of a.options) { box.append(el(doc, 'p', `${o.kind === 'SPLIT' ? 'Split order: ' : ''}${o.suppliers.join(' + ')}: ${o.deliveredTotal.currency} ${o.deliveredTotal.amount.toLocaleString('en')} delivered, ${o.quantity} units, by ${o.latestDelivery}. ${o.caveats.join('; ')}.`));
        if (o.commercial) {
          if (o.commercial.ready) box.append(el(doc,'p','Supplier states the all-in terms; warranty: '+o.commercial.warranty+', expires '+o.commercial.validUntil+'. Validate before purchase.'));
          else { const ul=el(doc,'ul'); for(const missing of o.commercial.missing)ul.append(el(doc,'li','Still to verify: '+missing));box.append(ul); }
        }
        if(o.kind==='FULL'&&/^[0-9a-f-]{36}$/i.test(o.offerId??'')){
          const link=el(doc,'a','Prepare purchase in Platform','btn');link.href='https://app.enerlectra.com/workspace/capabilities/STOCK?marketOffer='+encodeURIComponent(o.offerId);box.append(link);
          box.append(el(doc,'small','Sign in with the email used for this request. Nothing is ordered until you decide.'));
        }
      }
      const sameCurrency = new Map();
      for (const o of a.options.filter(o=>o.kind==='FULL'&&o.commercial?.ready)) {
        const group=sameCurrency.get(o.deliveredTotal.currency)??[];group.push(o);sameCurrency.set(o.deliveredTotal.currency,group);
      }
      for(const [currency,group] of sameCurrency)if(group.length>1){
        const sorted=[...group].sort((x,y)=>x.deliveredTotal.amount-y.deliveredTotal.amount);
        box.append(el(doc,'p','Lowest supplier-stated all-in price in '+currency+': '+sorted[0].suppliers.join(' + ')+' — '+currency+' '+sorted[0].deliveredTotal.amount.toLocaleString('en')+'. Check lead time and warranty before choosing.'));
      }
      const check=renderProjectCheck(doc,a.options,view.opportunity); if(check)box.append(check);
      else if(a.options.some(o=>o.commercial))box.append(el(doc,'p','Project cost comparison is not ready: obtain the missing all-in supplier terms first.'));
      if (a.notes.length) { box.append(el(doc, 'h3', 'Not counted')); for (const n of a.notes) box.append(el(doc, 'p', n)); }
      box.append(el(doc, 'p', 'These are quotes, not reservations. You decide whether to order, directly with the supplier.'));
    } else if (a.state === 'AWAITING_REPLIES') {
      box.append(el(doc, 'p', `Waiting on: ${a.waitingOn.join(', ')}. ${a.nextStep}`));
    } else {
      box.append(el(doc, 'h3', 'No confirmed option')); for (const r of a.reasons) box.append(el(doc, 'p', r)); box.append(el(doc, 'p', a.nextStep));
    }
  }
  if(view.answer?.importCandidates?.length){
    const route=renderImportCheck(doc,view.answer.importCandidates,view.answer.state==='OPTIONS_READY'?view.answer.options:[]);
    if(route)box.append(route);
  }
  if (view.stage === 'READY_TO_APPROVE' || view.stage === 'IN_PROGRESS') {
    const cancel = el(doc, 'button', 'Cancel this request', 'btn'); cancel.type = 'button'; cancel.addEventListener('click', onCancel); box.append(cancel);
  }
  return box;
}

export async function startSourcing(root = document, fetcher = globalThis.fetch, hash = globalThis.location?.hash ?? '', search = globalThis.location?.search ?? '') {
  const doc = root.ownerDocument ?? root;
  const status = root.querySelector('[data-sourcing-status]'); const form = root.querySelector('[data-sourcing-form]'); const holder = root.querySelector('[data-sourcing-request]');
  if (!status || !form || !holder) return;
  const say = (t) => { status.textContent = t; };
  const link = parseLink(hash);
  const show = (view) => {
    holder.replaceChildren(renderRequest(doc, view,
      async (ids, followUpMax) => { try { show(await post(fetcher, `/requests/${link.id}/approve`, { key: link.key, enquiry_ids: ids, follow_up_max: followUpMax })); } catch (e) { say(sourcingMessages[e.code] ?? 'Something went wrong. Try again.'); } },
      async () => { try { show(await post(fetcher, `/requests/${link.id}/cancel`, { key: link.key })); } catch (e) { say(sourcingMessages[e.code] ?? 'Something went wrong.'); } }));
    holder.hidden = false; say('');
  };
  if (link) {
    say('Opening your request…');
    try { show(await post(fetcher, `/requests/${link.id}/verify`, { key: link.key })); } catch (e) { say(sourcingMessages[e.code] ?? 'Something went wrong. Try again.'); }
    return;
  }
  let open = null;
  try { const r = await fetcher(API + '/status', { credentials: 'omit', headers: { Accept: 'application/json' } }); open = r.ok ? await r.json() : null; } catch { open = null; }
  if (!open?.open) { say(sourcingMessages.MARKET_SOURCING_CLOSED); return; }
  const opportunityId=new URLSearchParams(search).get('opportunity');
  if(opportunityId){
    let opportunity=null;
    try{const r=await fetcher('/api/market/opportunities',{credentials:'omit',headers:{Accept:'application/json'}});if(r.ok)opportunity=(await r.json()).opportunities?.find(o=>o.id===opportunityId&&Date.parse(o.respondBy)>Date.now());}catch{}
    if(!opportunity){say(sourcingMessages.OPPORTUNITY_NOT_OPEN);const a=el(doc,'a','Start a standalone equipment request','btn');a.href='/market/source/';holder.replaceChildren(a);holder.hidden=false;return;}
    const context=el(doc,'section',null,'market-sourcing-pick');context.append(el(doc,'h2',opportunity.title),el(doc,'p','Bid deadline: '+opportunity.respondByLabel+'. Check the latest official bill of quantities, then enter one exact item and the number needed. The bid deadline is not the equipment delivery deadline.'));
    try{const url=new URL(opportunity.noticeUrl);if(url.protocol==='https:'){const a=el(doc,'a','Open the buyer’s notice');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';context.append(a);}}catch{}
    const field=doc.createElement('input');field.type='hidden';field.name='opportunity_id';field.value=opportunityId;
    if(opportunity.equipment?.length){
      const listLabel=el(doc,'label','Equipment quantities Ellie found in the notice');const list=doc.createElement('select');list.name='opportunity_line_id';
      const other=el(doc,'option','Use my own equipment requirement');other.value='';list.append(other);
      for(const line of opportunity.equipment){
        const choice=el(doc,'option',line.quantity+' × '+line.description+(line.guideline?' (guideline)':''));choice.value=line.id;list.append(choice);
      }
      listLabel.append(list);context.append(listLabel);
      const detail=el(doc,'p');const sourceLink=el(doc,'a','View the referenced document');sourceLink.hidden=true;sourceLink.target='_blank';sourceLink.rel='noopener noreferrer';
      const confirm=doc.createElement('input');confirm.type='checkbox';confirm.name='opportunity_line_confirmed';confirm.value='true';
      const confirmLabel=el(doc,'label',null,'market-project-check-confirm');confirmLabel.hidden=true;confirmLabel.append(confirm,el(doc,'span','I checked this line against the latest full requirements, including quantity, unit and model.'));
      context.append(detail,sourceLink,confirmLabel);
      const quantity=form.querySelector('[name=quantity]');const model=form.querySelector('[name=item_model]');const alternatives=form.querySelector('[name=alternatives]');
      model.addEventListener('input',()=>{confirm.checked=false;});alternatives.addEventListener('input',()=>{confirm.checked=false;});
      list.addEventListener('change',()=>{
        confirm.checked=false;const line=opportunity.equipment.find(l=>l.id===list.value);
        confirmLabel.hidden=!line;sourceLink.hidden=true;quantity.readOnly=Boolean(line);model.readOnly=Boolean(line?.model);alternatives.disabled=Boolean(line?.model);if(line?.model)alternatives.value='';
        if(!line){detail.textContent='Enter the exact equipment requirement you confirmed independently.';quantity.value='';model.value='';return;}
        quantity.value=String(line.quantity);model.value=line.model??'';
        detail.textContent=(line.page?'PDF page '+line.page+'. ':'')+(line.unit==='UNSTATED'?'Unit was not explicitly labelled; check it. ':'')+(line.guideline?'Guideline only; final quantities need human confirmation. ':'')+(line.model?'Exact model appeared in the document.':'The document gives a specification, not a manufacturer model. Enter the compatible exact model you have checked.');
        try{const url=new URL(line.sourceUrl);if(url.protocol==='https:'){if(line.page)url.hash='page='+line.page;sourceLink.href=url.href;sourceLink.hidden=false;}}catch{}
      });
    }else context.append(el(doc,'p','No equipment quantities could be safely extracted. Use the actual latest bill of quantities; do not estimate quantities from the headline.'));
    form.prepend(context,field);
  }
  root.querySelector('[data-sourcing-consent]').textContent = String(open.consent ?? '');
  form.hidden = false; say('');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.alternatives = data.alternatives ? String(data.alternatives).split(/[,/]/).map(s => s.trim()).filter(Boolean) : [];
    data.quantity = Number(data.quantity);
    if(data.opportunity_line_id&&data.opportunity_line_confirmed!=='true'){say(sourcingMessages.OPPORTUNITY_LINE_REVIEW);return;}
    try { await post(fetcher, '/requests', data); form.hidden = true; say('Check your email for a private link. Ellie starts once you open it.'); }
    catch (e) { say(sourcingMessages[e.code] ?? 'Something went wrong. Try again.'); }
  });
}

if (typeof document !== 'undefined' && document.querySelector?.('[data-sourcing-root]')) startSourcing(document.querySelector('[data-sourcing-root]'));
