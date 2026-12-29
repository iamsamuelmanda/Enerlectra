import { plainMoney } from '@/lib/calendar-days';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Link} from 'react-router-dom';
import {apiGet,apiPost} from '@/lib/api';
import type {Quote,SalesLine,Site} from '@/lib/operational-api';

type Handoff={enabled:boolean;installationId?:string|null;installations?:{id:string;title:string;status:string}[];payment?:{currency:string;applied:number;outstanding:number;status:string}|null};
export default function SalesQuoteInstallation({quote,lines,sites,canWrite,focusRequested=false}:{
 quote:Quote;lines:SalesLine[];sites:Site[];canWrite:boolean;focusRequested?:boolean;
}){
 const path='/sales/quotes/'+encodeURIComponent(quote.id)+'/installation-handoff';
 const section=useRef<HTMLElement>(null);
 useEffect(()=>{if(focusRequested){section.current?.scrollIntoView({block:'start'});section.current?.focus({preventScroll:true});}},[focusRequested]);
 const [result,setResult]=useState<Handoff|null>(null);
 const [siteId,setSiteId]=useState(quote.site_id??'');
 const [target,setTarget]=useState('');
 const [selected,setSelected]=useState<number[]>([]);
 const [confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const equipment=lines.filter(line=>line.product_id);
 useEffect(()=>{
  let active=true;setResult(null);setTarget('');setConfirmed(false);setError('');
  apiGet<Handoff>(path+(siteId?'?siteId='+encodeURIComponent(siteId):''))
   .then(value=>{if(active)setResult(value);}).catch(()=>{if(active)setError('Could not check this installation handoff.');});
  return ()=>{active=false;};
 },[path,siteId]);
 const save=async(event:FormEvent)=>{
  event.preventDefault();if(busy||!canWrite||!confirmed||!siteId||!selected.length||!target)return;
  setBusy(true);setError('');
  try{
   const data=await apiPost<{installationId:string}>(path,{siteId,expectedVersion:quote.updated_at,
    installationId:target==='new'?null:target,lineNumbers:selected});
   setResult({...result,enabled:true,installationId:data.installationId});
  }catch(e){setError(e instanceof Error?e.message:'Could not hand this quote to Installation.');}
  finally{setBusy(false);}
 };
 if(!result?.enabled)return focusRequested?<section ref={section} tabIndex={-1} className="panel form-stack" aria-label="Handoff to Installation"><h3>Plan installation</h3>{error?<p role="alert">{error}</p>:result?<p className="muted">Installation must be enabled and you need customer, site and work access to plan this job.</p>:<p role="status">Checking installation details…</p>}</section>:error?<p role="alert">{error}</p>:null;
 return <section ref={section} tabIndex={-1} className="panel form-stack" aria-label="Handoff to Installation">
  <h3>Handoff to Installation</h3>
  {result.payment?<p role="status">Invoice balance: {result.payment.currency} {plainMoney(result.payment.applied)} applied · {result.payment.currency} {plainMoney(result.payment.outstanding)} outstanding.</p>:
    <p className="muted">The invoice balance could not be confirmed here. Check with Finance.</p>}
  <p className="muted">This quote has no deposit rule in Enerlectra. Check any agreed payment terms before scheduling. The balance changes when a payment is applied to this invoice.</p>
  {result.installationId?<Link className="button button-light" to={'/workspace/capabilities/INSTALLATION?recordId='+encodeURIComponent(result.installationId)}>
   Open the linked installation</Link>:!canWrite?<p className="muted">Ask someone with Sales and Installation access to hand off this quote.</p>:
  !equipment.length?<><p className="muted">This quote has no stock product lines to hand off. You can still plan a separate installation using the customer and site already saved.</p><Link className="button button-light" to={'/workspace/capabilities/INSTALLATION?'+new URLSearchParams({start:'1',...(quote.customer_id?{customerId:quote.customer_id}:{}),...(quote.site_id?{siteId:quote.site_id}:{}),title:'Installation for '+quote.quote_number}).toString()}>Plan separate installation</Link></>:
  <form className="form-stack" onSubmit={event=>void save(event)}>
   {quote.site_id?<p>Site: {sites.find(site=>site.id===siteId)?.name??'Site on this quote'}</p>:
   <label>Installation site<select className="field" aria-label="Installation site" value={siteId} onChange={event=>setSiteId(event.target.value)} required>
    <option value="">Choose a site for this customer</option>{sites.filter(site=>site.customer_id===quote.customer_id&&site.status==='ACTIVE')
      .map(site=><option value={site.id} key={site.id}>{site.name}</option>)}</select></label>}
   <fieldset><legend>Equipment for this installation</legend>{equipment.map(line=><label key={line.line_number} className="field-wrap">
    <input type="checkbox" checked={selected.includes(line.line_number)} onChange={event=>setSelected(current=>event.target.checked?[...current,line.line_number]:current.filter(n=>n!==line.line_number))}/>
    {line.quantity} × {line.description}</label>)}</fieldset>
   <label>Installation order<select className="field" aria-label="Installation order" value={target} onChange={event=>setTarget(event.target.value)} required>
    <option value="">Choose an existing installation or start a new one</option>
    {(result.installations??[]).map(item=><option key={item.id} value={item.id}>{item.title}</option>)}<option value="new">Open a new installation order</option>
   </select></label>
   <label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/> I checked this customer’s site and equipment</label>
   <p className="muted">This links the quote. It does not reserve or issue stock, record a deposit, or start warranty coverage.</p>
   <button className="button button-dark" disabled={busy||!confirmed||!siteId||!selected.length||!target}>Hand off to Installation</button>
  </form>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
