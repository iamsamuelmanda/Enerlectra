import { plainTime } from '@/lib/calendar-days';
import {useState,useEffect} from 'react';
import {apiGet,apiPost,getActiveOrganizationId,type ApiWriteScope} from '@/lib/api';
import {supabase} from '@/lib/supabase';
type Pack={
 organizationId:string;businessName?:string|null;buyerName?:string|null;siteName?:string|null;checkedAt:string;quote:{id:string;reference:string;status:string;currency:string;total:number|null;acceptedAt:string|null;acceptanceReference:string|null};
 invoices:Array<{id:string;reference:string;status:string;currency:string;total:number|null;dueDate:string;obligationId:string}>;
 contract:{id:string;reference:string|null;title:string;status:string;linkId:string}|null;
 terms:Array<{id:string;title:string;amount:number|null;currency:string;dueAt:string;status:string;agreementReference:string;obligationId:string|null}>;
 purchases:Array<{id:string;reference:string;status:string;currency:string;orderedTotal:number|null;expectedDeliveryOn:string|null;receiptRecords:Array<{id:string;recordedAt:string}>;actualLandedCost:{amount:number|null;currency:string;reference:string;recordedAt:string}|null;linkId:string}>;
 collections:Array<{id:string;currency:string;status:string;amountDue:number|null;ledgerAllocated:number|null;dueAt:string|null;statementMatched:number;providerConfirmed:number;unverifiedAllocated:number;reversedOrReported:number}>;
 installation:{id:string;title:string;status:string;dueAt:string|null;resolvedAt:string|null;installedEquipmentCount:number|null;deliveredAt:string|null}|null;
 commissioning:Array<{id:string;title:string;status:string;acceptedAt:string|null}>;
 missing:string[];canLink:boolean;candidates:{contracts:Array<{id:string;contract_reference:string|null;title:string;status:string}>;purchaseOrders:Array<{id:string;po_number:string;status:string;currency:string;total:number}>};
 linkControls:Array<{id:string;targetId:string;kind:'CONTRACT'|'PURCHASE_ORDER'}>;
};
const money=(n:number|null,c:string)=>n===null?'Not recorded':c+' '+n.toLocaleString('en-ZM',{minimumFractionDigits:2,maximumFractionDigits:2});
function packText(p:Pack){
 return [
  'ENERLECTRA — PRIVATE PROJECT FUNDING EVIDENCE',
  'Retrieved '+p.checkedAt,'Business: '+(p.businessName??'Not available'),'Buyer: '+(p.buyerName??'Not available'),'Site: '+(p.siteName??'Not available'),'Quote '+p.quote.reference+' | '+p.quote.status+' | '+money(p.quote.total,p.quote.currency),
  'Acceptance reference: '+(p.quote.acceptanceReference??'Not recorded')+' | accepted '+(p.quote.acceptedAt??'Not recorded'),
  ...p.invoices.map(i=>'Invoice '+i.reference+' | '+i.status+' | '+money(i.total,i.currency)+' | due '+i.dueDate+' | collection record '+i.obligationId),
  ...(p.contract?['Staff-linked contract '+(p.contract.reference??p.contract.title)+' | '+p.contract.status]:[]),
  ...p.terms.map(t=>'Contract payment '+t.title+' | '+t.status+' | '+money(t.amount,t.currency)+' | due '+t.dueAt+' | agreement '+t.agreementReference+' | collection record '+(t.obligationId??'not issued')),
  ...p.purchases.flatMap(o=>['Staff-linked whole purchase order '+o.reference+' | '+o.status+' | '+money(o.orderedTotal,o.currency)+' | expected delivery '+(o.expectedDeliveryOn??'not recorded')+' (not payment date)',...o.receiptRecords.map(r=>'Stock receipt recorded '+r.recordedAt),...(o.actualLandedCost?['Staff-documented actual landed cost '+money(o.actualLandedCost.amount,o.actualLandedCost.currency)+' | '+o.actualLandedCost.reference]:[])]),
  ...p.collections.map(c=>'Collection record '+c.id+' | '+c.status+' | due '+money(c.amountDue,c.currency)+' | ledger allocated '+money(c.ledgerAllocated,c.currency)+' | statement-matched '+money(c.statementMatched,c.currency)+' | provider-attempt confirmed '+money(c.providerConfirmed,c.currency)+' | unverified '+money(c.unverifiedAllocated,c.currency)+' | reversed/reported reversal '+money(c.reversedOrReported,c.currency)),
  ...(p.installation?['Linked installation '+p.installation.title+' | '+p.installation.status+' | recorded installed equipment '+(p.installation.installedEquipmentCount??'not recorded')]:[]),
  ...p.commissioning.map(c=>'Commissioning '+c.title+' | '+c.status+' | independent acceptance '+(c.acceptedAt??'not recorded')),
  'MISSING OR NEEDS REVIEW:',...p.missing.map(s=>'- '+s),
  'This is a snapshot of recorded operational evidence, not a cash flow statement, loan application, credit decision or verified bankability. No lender was contacted. Amounts from separate records may overlap. Do not treat recorded delivery as proof of payment.'
 ].join('\n');
}
export default function SalesProjectFundingEvidence({quoteId,permissions}:{quoteId:string;permissions:string[]}){
 const [pack,setPack]=useState<Pack|null>(null),[scope,setScope]=useState<ApiWriteScope|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const [selection,setSelection]=useState(''),[confirmed,setConfirmed]=useState(false),[requestId,setRequestId]=useState(()=>crypto.randomUUID());
 const [removeId,setRemoveId]=useState(''),[removeReason,setRemoveReason]=useState('');
 const organizationId=getActiveOrganizationId();
 useEffect(()=>{setPack(null);setScope(null);setSelection('');setConfirmed(false);setRemoveId('');setRemoveReason('');setError('');},[quoteId,organizationId]);
 if(!permissions.includes('organization.manage')||!permissions.includes('sales.read'))return null;
 const url='/sales/quotes/'+encodeURIComponent(quoteId)+'/funding-evidence';
 async function load(){
  setLoading(true);setError('');
  try{const {data}=await supabase.auth.getSession();if(!data.session?.user.id||!organizationId||getActiveOrganizationId()!==organizationId)throw new Error('Sign in to the correct business.');
   const s={userId:data.session.user.id,organizationId}; const result=await apiGet<Pack>(url,s);
   if(result.organizationId!==s.organizationId||getActiveOrganizationId()!==s.organizationId)return;
   setScope(s);setPack(result);
  }catch(e){setPack(null);setError(e instanceof Error?e.message:'Could not retrieve current evidence.');}finally{setLoading(false);}
 }
 async function link(remove=false){
  if(!pack||!scope||getActiveOrganizationId()!==scope.organizationId)return;
  if(!remove&&!confirmed)return;
  const existing=remove?pack.linkControls.find(l=>l.id===removeId):null;
  const [kind,targetId]=selection.split(':');
  if(remove&&(!existing||removeReason.trim().length<3))return;
  setLoading(true);setError('');
  try{
   await apiPost(url+'/links',remove?{id:existing!.id,kind:existing!.kind,targetId:existing!.targetId,confirmed:true,removeReason:removeReason.trim()}:{id:requestId,kind,targetId,confirmed:true},scope);
   setSelection('');setConfirmed(false);setRequestId(crypto.randomUUID());setRemoveId('');setRemoveReason('');
   await load();
  }catch(e){setError(e instanceof Error?e.message:'Could not update this evidence link');}finally{setLoading(false);}
 }
 async function download(){
  if(!pack||!scope||getActiveOrganizationId()!==scope.organizationId)return;
  setLoading(true);setError('');
  try{
   // Re-read at export time; the last displayed evidence is not authority after changes.
   const current=await apiGet<Pack>(url,scope);
   if(current.organizationId!==scope.organizationId||getActiveOrganizationId()!==scope.organizationId)return;
   setPack(current);
   // Require another click if records changed between review and export.
   const comparable=(x:Pack)=>JSON.stringify({...x,checkedAt:'',candidates:undefined});
   if(comparable(current)!==comparable(pack)){setError('The project evidence changed. Review it before downloading again.');return;}
   const blob=new Blob([packText(current)],{type:'text/plain;charset=utf-8'});const objectUrl=URL.createObjectURL(blob);
   const a=document.createElement('a');a.href=objectUrl;a.download='enerlectra-project-funding-evidence.txt';a.click();setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
  }catch(e){setPack(null);setError(e instanceof Error?e.message:'Could not verify current evidence.');}finally{setLoading(false);}
 }
 return <section className="panel form-stack" aria-label="Project funding evidence">
  <h3>Project funding evidence</h3><p className="muted">Ellie gathers the actual quote, issued invoices, linked contracts and orders, installation and payment records. This stays private; a bank still assesses the business.</p>
  {!pack&&<button type="button" className="button button-light" disabled={loading} onClick={()=>void load()}>{loading?'Checking project records…':'Prepare project evidence'}</button>}
  {error&&<p role="alert">{error}</p>}
  {pack&&<><p><strong>{pack.quote.reference}</strong> · {pack.quote.status} · {money(pack.quote.total,pack.quote.currency)}</p><small>Records checked {plainTime(pack.checkedAt)}</small>
  <h4>Revenue and contract</h4>{pack.invoices.map(i=><p key={i.id}>{i.reference} · {i.status} · {money(i.total,i.currency)} · due {i.dueDate}</p>)}
  {pack.contract&&<p>Staff-linked agreement: {pack.contract.reference??pack.contract.title} · {pack.contract.status}</p>}
  {pack.terms.map(t=><p key={t.id}>{t.title} · {t.status} · {money(t.amount,t.currency)} · due {t.dueAt}</p>)}
  <h4>Purchasing and project completion</h4>{pack.purchases.map(p=><div key={p.id}><p>{p.reference} · {p.status} · order amount {money(p.orderedTotal,p.currency)}</p><small>{p.receiptRecords.length} stock receipt records · {p.actualLandedCost?'Actual documented cost '+money(p.actualLandedCost.amount,p.actualLandedCost.currency):'Actual cost not documented'}. Receipt is not proof of payment.</small></div>)}
  {pack.installation&&<p>Linked installation: {pack.installation.title} · {pack.installation.status} · installed equipment {pack.installation.installedEquipmentCount??'not recorded'}</p>}
  {pack.commissioning.map(c=><p key={c.id}>{c.title} · {c.status} · {c.acceptedAt?'Independent acceptance recorded':'No independent acceptance recorded'}</p>)}
  <h4>Recorded collections</h4>{pack.collections.map(c=><div key={c.id}><p>{c.status} · due {money(c.amountDue,c.currency)} · ledger allocated {money(c.ledgerAllocated,c.currency)}</p><small>Statement matched {money(c.statementMatched,c.currency)} · provider attempt confirmed {money(c.providerConfirmed,c.currency)} · unverified {money(c.unverifiedAllocated,c.currency)} · reversed or reported reversal {money(c.reversedOrReported,c.currency)}.</small></div>)}
  {pack.canLink&&(pack.candidates.contracts.length>0||pack.candidates.purchaseOrders.length>0)&&<fieldset className="form-stack"><legend>Link existing project records</legend>
   <label className="field-wrap"><span className="field-label">Choose a contract or purchase order</span><select className="field" value={selection} onChange={e=>{setSelection(e.target.value);setConfirmed(false);setRequestId(crypto.randomUUID());}}><option value="">Choose record</option>{pack.candidates.contracts.map(c=><option key={c.id} value={'CONTRACT:'+c.id}>{c.contract_reference??c.title} ({c.status})</option>)}{pack.candidates.purchaseOrders.map(p=><option key={p.id} value={'PURCHASE_ORDER:'+p.id}>{p.po_number} · {money(p.total,p.currency)} ({p.status})</option>)}</select></label>
   <label className="check-row"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> This contract or entire purchase order belongs only to this quote. Do not link a shared order.</label>
   <button type="button" className="button button-light" disabled={!selection||!confirmed||loading} onClick={()=>void link()}>Link project record</button></fieldset>}
  {pack.canLink&&pack.linkControls.length>0&&<details><summary>Correct a project link</summary><label className="field-wrap"><span className="field-label">Review link to remove</span><select className="field" value={removeId} onChange={e=>setRemoveId(e.target.value)}><option value="">Choose link</option>{pack.linkControls.map(l=><option key={l.id} value={l.id}>{pack.contract?.linkId===l.id?pack.contract.reference??pack.contract.title:pack.purchases.find(p=>p.linkId===l.id)?.reference??'Record no longer matches'}</option>)}</select></label><label className="field-wrap"><span className="field-label">Reason for unlinking</span><input className="field" value={removeReason} onChange={e=>setRemoveReason(e.target.value)} maxLength={400}/></label><button type="button" className="button button-light" disabled={loading||!removeId||removeReason.trim().length<3} onClick={()=>void link(true)}>Unlink record</button></details>}
  <h4>Still needed or requires review</h4><ul>{pack.missing.map((m,i)=><li key={i}>{m}</li>)}</ul>
  <p className="muted">No lender has received this pack. No loan amount, credit decision or guarantee is implied.</p>
  <button type="button" className="button button-dark" disabled={loading} onClick={()=>void download()}>Download private project evidence</button>
  <small>Ask Ellie “Prepare funding evidence for {pack.quote.reference}” to retrieve current project records.</small></>}
 </section>;
}
