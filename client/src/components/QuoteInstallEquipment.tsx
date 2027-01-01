import {useEffect,useState,type FormEvent} from 'react';
import {Link} from 'react-router-dom';
import {apiGet,apiPost} from '@/lib/api';

type Line={lineNumber:number;productId:string;description:string;quantity:number;tracksSerials:boolean;serialsInStock:{locationId:string;serialNumber:string}[]};
type View={enabled:boolean;canWrite?:boolean;installed?:{locationId:string;assetIds:string[];at:string}|null;lines?:Line[];locations?:{id:string;name:string}[];heldAt?:string[]};

// The equipment handed over from an accepted quote. Product, quantity, customer, site and invoice line come
// from the quote; the installer picks where it came from and which serial-numbered units went in.
export default function QuoteInstallEquipment({installationId,commissionTo='/workspace/capabilities/COMMISSIONING',onInstalled}:{installationId:string;commissionTo?:string;onInstalled?:()=>unknown}){
 const path='/stock/installations/'+encodeURIComponent(installationId)+'/quote-equipment';
 const [view,setView]=useState<View|null>(null),[reload,setReload]=useState(0);
 const [locationId,setLocationId]=useState(''),[serials,setSerials]=useState<Record<number,string[]>>({});
 const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 useEffect(()=>{
  let active=true;setError('');
  apiGet<View>(path).then(value=>{if(!active)return;setView(value);if(value.heldAt?.length===1)setLocationId(current=>current||value.heldAt![0]);})
   .catch(()=>{if(active)setError('Could not load the equipment from the quote.');});
  return()=>{active=false;};
 },[path,reload]);
 if(!view?.enabled)return error?<p role="alert">{error}</p>:null;
 const lines=view.lines??[];
 const place=(id:string)=>view.locations?.find(item=>item.id===id)?.name??'the chosen location';
 const ready=Boolean(locationId)&&confirmed&&lines.every(line=>!line.tracksSerials||(serials[line.lineNumber]??[]).length===line.quantity);
 const toggle=(line:Line,serial:string,on:boolean)=>setSerials(current=>{
  const list=current[line.lineNumber]??[];
  return {...current,[line.lineNumber]:on?[...list,serial].slice(0,line.quantity):list.filter(item=>item!==serial)};
 });
 const save=async(event:FormEvent)=>{
  event.preventDefault();if(busy||!ready)return;
  setBusy(true);setError('');setNotice('');
  try{
   const picked=Object.fromEntries(lines.filter(line=>line.tracksSerials).map(line=>[String(line.lineNumber),serials[line.lineNumber]??[]]));
   const result=await apiPost<{assetIds:string[]}>(path,{locationId,...(Object.keys(picked).length?{serials:picked}:{})});
   setNotice(result.assetIds.length?'Installed. '+result.assetIds.length+' piece'+(result.assetIds.length===1?' is':'s are')+' now site equipment and can be commissioned.':'Installed. The stock has left '+place(locationId)+'.');
   setReload(value=>value+1);
   // This also updates the installation itself. Without a fresh copy, the next edit here is refused as someone else’s change.
   void onInstalled?.();
  }catch(e){setError(e instanceof Error?e.message:'Could not record the installed equipment.');}
  finally{setBusy(false);}
 };
 return <section className="panel form-stack" aria-label="Equipment from the quote">
  <h4>Equipment from the quote</h4>
  <ul>{lines.map(line=><li key={line.lineNumber}>{line.quantity} × {line.description}</li>)}</ul>
  {view.installed?<>
   <p role="status">Installed from {place(view.installed.locationId)} on {new Date(view.installed.at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}. {view.installed.assetIds.length} piece{view.installed.assetIds.length===1?'':'s'} of site equipment recorded.</p>
   <Link className="button button-light" to={commissionTo}>Commission this equipment</Link>
  </>:!view.canWrite?<p className="muted">Someone with stock access records what was installed.</p>:
  <form className="form-stack" onSubmit={event=>void save(event)}>
   <label>Taken from<select className="field" aria-label="Taken from" value={locationId} onChange={event=>{setLocationId(event.target.value);setSerials({});}} required>
    <option value="">Choose the stock location</option>
    {(view.locations??[]).map(item=><option key={item.id} value={item.id}>{item.name}{view.heldAt?.includes(item.id)?' (held for this quote)':''}</option>)}
   </select></label>
   {locationId&&lines.filter(line=>line.tracksSerials).map(line=>{
    const here=line.serialsInStock.filter(unit=>unit.locationId===locationId),chosen=serials[line.lineNumber]??[];
    return <fieldset key={line.lineNumber}><legend>{line.description}: choose {line.quantity} serial number{line.quantity===1?'':'s'}</legend>
     {here.length?here.map(unit=><label key={unit.serialNumber} style={{display:'flex',alignItems:'center',gap:8,minHeight:44}}><input type="checkbox" checked={chosen.includes(unit.serialNumber)}
      disabled={!chosen.includes(unit.serialNumber)&&chosen.length>=line.quantity} onChange={event=>toggle(line,unit.serialNumber,event.target.checked)}/>{unit.serialNumber}</label>)
      :<p className="muted">No units of this item are in stock at {place(locationId)}.</p>}
    </fieldset>;
   })}
   <label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/> This equipment is installed at the customer’s site</label>
   <p className="muted">This takes the stock out once, releases what was held for this quote, and records serial-numbered items as site equipment. It doesn’t message the customer or change any payment.</p>
   <button className="button button-dark" disabled={busy||!ready}>{busy?'Recording…':'Record installed equipment'}</button>
  </form>}
  {notice&&<p role="status">{notice}</p>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
