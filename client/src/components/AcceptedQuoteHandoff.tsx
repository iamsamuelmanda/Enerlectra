import {useNativeRecordEdit} from '@/lib/native-record-edit-boundary';
import { useRef, useState } from 'react';
import { apiGet, apiPost, getActiveOrganizationId } from '@/lib/api';

type Quote = {
  schemaVersion: 1; status: 'ACCEPTED';
  source: { system:string; quoteId:string; revision:string; acceptanceReference:string };
  acceptedAt:string; equipment:Array<{description:string;quantity:number}>;
};
type Snapshot = { quote:Quote; digest:string; agreementId:string|null; linkedAt:string };
type Agreement = { id:string; title:string; history:Snapshot[] };
type Props = {
  capability:'CONTRACT_MANAGEMENT'|'INSTALLATION'; recordId:string; details:unknown; updatedAt?:string;
  customerId?:string; siteId?:string; customerLabel?:string; siteLabel?:string;
  canWrite:boolean; canReadAgreements:boolean; onChanged():void;
};

function readQuote(value:unknown):Quote {
  const q=value as Partial<Quote>|null;
  if(q?.schemaVersion!==1||q.status!=='ACCEPTED'||!q.source||
    !['system','quoteId','revision','acceptanceReference'].every(key=>typeof q.source?.[key as keyof Quote['source']]==='string'&&!!q.source[key as keyof Quote['source']].trim())||
    typeof q.acceptedAt!=='string'||!Number.isFinite(Date.parse(q.acceptedAt))||
    !Array.isArray(q.equipment)||q.equipment.length<1||q.equipment.length>100||
    !q.equipment.every(item=>item&&typeof item.description==='string'&&Number.isInteger(item.quantity)&&item.quantity>0)){
    throw new Error('Choose a versioned accepted quote export with an acceptance reference and equipment list.');
  }
  return q as Quote;
}
const historyOf=(value:unknown):Snapshot[]=>{
  const history=(value as {acceptedQuoteHandoff?:unknown}|null)?.acceptedQuoteHandoff;
  return Array.isArray(history)?history.flatMap(item=>{try{return [{...item,quote:readQuote(item.quote)} as Snapshot];}catch{return [];}}):[];
};
function QuoteSummary({quote}:{quote:Quote}){
  return <div>
    <p><strong>{quote.source.system} · {quote.source.quoteId} · Revision {quote.source.revision}</strong></p>
    <p className="muted">Accepted {new Date(quote.acceptedAt).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})} · Reference: {quote.source.acceptanceReference}</p>
    <ul aria-label="Quoted equipment">{quote.equipment.map((item,index)=><li key={index}>{item.quantity} × {item.description}</li>)}</ul>
  </div>;
}
export default function AcceptedQuoteHandoff(p:Props){
  const scope=getActiveOrganizationId();
  const [candidate,setCandidate]=useState<Quote|null>(null);
  const [agreements,setAgreements]=useState<Agreement[]|null>(null);
  const [nextOffset,setNextOffset]=useState<number|null>(null);
  const [agreementChoice,setAgreementChoice]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [readingFile,setReadingFile]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const fileRevision=useRef(0);
  const inputId='accepted-quote-'+p.recordId;
  const choice=agreements?.flatMap(a=>a.history.map(item=>({agreement:a,item}))).find(x=>x.agreement.id+':'+x.item.digest===agreementChoice);
  const preview=choice?.item.quote??candidate;
  useNativeRecordEdit(readingFile||busy||Boolean(preview));
  const canAttach=p.canWrite&&!!p.customerId&&!!p.siteId&&!!p.updatedAt;
  const path='/capability-operations/'+p.capability+'/records/'+encodeURIComponent(p.recordId);
  const sameScope=()=>!!scope&&scope===getActiveOrganizationId();
  const pick=async(file:File|undefined)=>{
    const revision=++fileRevision.current;
    setError('');setNotice('');setConfirmed(false);setCandidate(null);setAgreementChoice('');
    setReadingFile(Boolean(file));
    if(!file)return;
    try{
      if(file.size>64*1024)throw new Error('Choose a quote export smaller than 64 KB.');
      const quote=readQuote(JSON.parse(await file.text()));
      if(revision===fileRevision.current&&sameScope())setCandidate(quote);
    }catch(e){
      if(revision===fileRevision.current&&sameScope())setError(e instanceof SyntaxError?'Choose a valid JSON quote export.':e instanceof Error?e.message:'Could not read the quote export.');
    }finally{if(revision===fileRevision.current)setReadingFile(false);}
  };
  const findAgreements=async(offset=0)=>{
    setBusy(true);setError('');
    try{
      const result=await apiGet<{agreements:Agreement[]; nextOffset:number|null}>('/capability-operations/installation/records/'+encodeURIComponent(p.recordId)+'/accepted-quote-agreements?offset='+offset);
      if(sameScope()){
        setAgreements(previous=>offset===0?result.agreements:[...new Map([...(previous??[]),...result.agreements].map(item=>[item.id,item])).values()]);
        setNextOffset(result.nextOffset);
      }
    }catch(e){if(sameScope())setError(e instanceof Error?e.message:'Could not load matching agreements.');}
    finally{setBusy(false);}
  };
  const attach=async()=>{
    if(!canAttach||busy||!confirmed||!preview||!sameScope())return;
    setBusy(true);setError('');setNotice('');
    try{
      const result=await apiPost<{snapshot:Snapshot;duplicate:boolean}>(path+'/accepted-quotes',{
        ...(choice?{fromAgreement:{id:choice.agreement.id,digest:choice.item.digest}}:{quote:candidate}),
        customerId:p.customerId,siteId:p.siteId,expectedUpdatedAt:p.updatedAt,confirmed:true,
      });
      if(!sameScope())return;
      setCandidate(null);setConfirmed(false);setAgreementChoice('');
      setNotice(result.duplicate?'This revision is already linked.':'Accepted quote linked. No equipment or record status was changed.');
      p.onChanged();
    }catch(e){if(sameScope())setError(e instanceof Error?e.message:'Could not confirm the saved quote.');}
    finally{setBusy(false);}
  };
  const saved=historyOf(p.details);
  const native=(p.details as {nativeQuoteHandoff?:{quoteNumber?:unknown;equipment?:unknown}}|null)?.nativeQuoteHandoff;
  const nativeEquipment=p.capability==='INSTALLATION'&&typeof native?.quoteNumber==='string'&&Array.isArray(native.equipment)
    ? native.equipment.filter(item=>item&&Number.isInteger(item.lineNumber)&&typeof item.description==='string'&&Number(item.quantity)>0)
    : [];
  if(!p.canWrite&&!saved.length&&!nativeEquipment.length)return null;
  return <details className="native-capability-section">
    <summary>Accepted quote {saved.length?('('+saved.length+')'):''}</summary>
    {nativeEquipment.length>0&&<section aria-label="Equipment handed off from Sales">
      <p><strong>Enerlectra quote {String(native?.quoteNumber)}</strong></p>
      <ul aria-label="Quoted equipment from Sales">{nativeEquipment.map(item=><li key={item.lineNumber}>{item.quantity} × {item.description}</li>)}</ul>
      <p className="muted">This is the agreed equipment list, not proof of stock issue, installation or warranty coverage.</p>
      <p className="muted">Confirm the agreed payment terms before scheduling. After the work is installed, open Commissioning at this site and select this installation. Record the equipment and warranty evidence after the commissioning check is accepted.</p>
    </section>}
    {saved.length>0&&<ol aria-label="Linked quote revisions">{saved.map(entry=><li key={entry.digest}><QuoteSummary quote={entry.quote}/><p className="muted">{entry.agreementId?'Carried from an agreement. ':''}Reviewed and linked {new Date(entry.linkedAt).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}.</p></li>)}</ol>}
    {p.canWrite&&!canAttach&&<p className="muted">This record needs an existing customer and site before a quote can be linked.</p>}
    {canAttach&&<div className="form-stack">
      <p className="muted">Bring in a quote accepted in another tool. Quoted equipment is not proof of what was installed.</p>
      <label className="field-wrap" htmlFor={inputId}>Accepted quote export (JSON)
        <input className="field" id={inputId} type="file" accept=".json,application/json" disabled={busy} onChange={event=>{void pick(event.currentTarget.files?.[0]);event.currentTarget.value='';}}/>
      </label>
      {p.capability==='INSTALLATION'&&p.canReadAgreements&&<><button className="button button-light" disabled={busy} type="button" onClick={()=>void findAgreements()}>Find quotes on matching agreements</button>
        {agreements&&(agreements.length?<label className="field-wrap">Accepted agreement revision
          <select className="field" disabled={busy} value={agreementChoice} onChange={e=>{fileRevision.current++;setReadingFile(false);setCandidate(null);setError('');setNotice('');setConfirmed(false);setAgreementChoice(e.target.value);}}>
          <option value="">Choose a revision</option>{agreements.flatMap(a=>a.history.map(({digest,quote})=><option key={a.id+':'+digest} value={a.id+':'+digest}>{a.title} · {quote.source.quoteId} · {quote.source.revision}</option>))}
          </select></label>:<p role="status">No accepted quote revisions were found on matching agreements.</p>)}
        {nextOffset!==null&&<button className="button button-light" type="button" disabled={busy} onClick={()=>void findAgreements(nextOffset)}>Show more matching agreements</button>}
      </>}
      {preview&&<><QuoteSummary quote={preview}/>
        <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I checked the acceptance reference and confirmed this quote matches {p.customerLabel||'this customer'} and {p.siteLabel||'this site'}.</label>
        <button className="button button-dark" type="button" disabled={busy||!confirmed} onClick={()=>void attach()}>Link this revision</button>
      </>}
    </div>}
    {error&&<p role="alert">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
  </details>;
}
