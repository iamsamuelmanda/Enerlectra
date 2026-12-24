import {useEffect,useId,useRef,useState} from 'react';
import {Search,X} from 'lucide-react';
import {getActiveOrganizationId} from '@/lib/api';
import {listCustomers,listSites,listAssets,type Customer,type Site,type Asset} from '@/lib/operational-api';

type Kind='customer'|'site'|'asset';
type Resource=Customer|Site|Asset;
type Props={kind:Kind;label:string;value:string;onChange:(id:string)=>void;initial:readonly Resource[];required?:boolean;canSearch:boolean;siteId?:string;searchOnly?:boolean};
function labelFor(row:Resource){return 'asset_type' in row?[row.asset_type.replaceAll('_',' '),row.manufacturer,row.model,row.serial_number].filter(Boolean).join(' · '):row.name;}
function detailFor(row:Resource){return 'asset_type' in row?row.status:'address' in row?row.address:'email' in row?[row.email,row.phone].filter(Boolean).join(' · '):'';}
export default function ResourcePicker({kind,label,value,onChange,initial,required,canSearch,siteId,searchOnly=false}:Props){
 const id=useId(),dialog=useRef<HTMLDialogElement>(null),searchInput=useRef<HTMLInputElement>(null),trigger=useRef<HTMLButtonElement>(null),select=useRef<HTMLSelectElement>(null),organization=useRef(getActiveOrganizationId());
 const [open,setOpen]=useState(false),[draft,setDraft]=useState(''),[search,setSearch]=useState(''),[page,setPage]=useState(1),[reload,setReload]=useState(0),[rows,setRows]=useState<Resource[]>([]),[selected,setSelected]=useState<Resource|null>(null),[total,setTotal]=useState(0),[loading,setLoading]=useState(false),[error,setError]=useState(''),[changed,setChanged]=useState(false),[selectedLoading,setSelectedLoading]=useState(false),[selectedError,setSelectedError]=useState('');
 const current=()=>organization.current===getActiveOrganizationId();
 useEffect(()=>{const reset=()=>{dialog.current?.close();setChanged(true);setOpen(false);setRows([]);setSelected(null);setDraft('');setSearch('');setPage(1);};window.addEventListener('enerlectra:organization-changed',reset);return()=>window.removeEventListener('enerlectra:organization-changed',reset);},[]);
 useEffect(()=>{setSelected(null);},[kind,siteId]);
 useEffect(()=>{
  if(!canSearch){dialog.current?.close();setOpen(false);setRows([]);setSelected(null);return;}
  if(!open||!current())return;
  let active=true;setLoading(true);setError('');setRows([]);
  void (async()=>{
   if(kind==='customer'){const r=await listCustomers({search,page,pageSize:20});return {rows:r.customers,total:r.total};}
   if(kind==='site'){const r=await listSites({search,page,pageSize:20});return {rows:r.sites,total:r.total??r.sites.length};}
   const r=await listAssets({search,page,pageSize:20,siteId});return {rows:r.assets,total:r.total??r.assets.length};
  })().then(result=>{if(active&&current()){setRows(result.rows);setTotal(result.total);}}).catch(()=>{if(active&&current()){setRows([]);setError('The records could not be loaded. Try again.');}}).finally(()=>{if(active&&current())setLoading(false);});
  return()=>{active=false;};
 },[open,canSearch,kind,siteId,search,page,reload]);
 useEffect(()=>{
  if(!value||!canSearch||initial.some(row=>row.id===value)||selected?.id===value||!current())return;
  let active=true;setSelectedLoading(true);setSelectedError('');
  void (async()=>{
   if(kind==='customer')return (await listCustomers({recordId:value,pageSize:1})).customers;
   if(kind==='site')return (await listSites({recordId:value,pageSize:1})).sites;
   return (await listAssets({recordId:value,pageSize:1,siteId})).assets;
  })().then(result=>{if(active&&current()){setSelected(result[0]??null);setSelectedLoading(false);setSelectedError(result.length?'':'This record is no longer available. Choose another record or clear the selection.');}}).catch(()=>{if(active&&current()){setSelectedLoading(false);setSelectedError('The selected record could not be loaded. Use Find to choose it again.');}});
  return()=>{active=false;};
 },[value,kind,siteId,initial,selected?.id,canSearch]);
 const known=initial.find(row=>row.id===value)??(selected?.id===value?selected:null);
 useEffect(()=>{select.current?.setCustomValidity(value&&!known?'Choose an available record before saving.':'');},[value,known]);
 const close=()=>{dialog.current?.close();setOpen(false);trigger.current?.focus();};
 const find=()=>{if(!current()||!canSearch)return;setLoading(true);setOpen(true);dialog.current?.showModal();searchInput.current?.focus();};
 const submitSearch=()=>{setPage(1);setSearch(draft.trim());setReload(n=>n+1);};
 const initialRows=kind==='asset'&&siteId?initial.filter(row=>'site_id' in row&&row.site_id===siteId):initial;
 const options=selected&&!initialRows.some(row=>row.id===selected.id)?[selected,...initialRows]:initialRows;
 if(changed||!current())return <p className="muted">Your workspace changed. Open this form in the selected business.</p>;
 return <div className={searchOnly?'resource-picker':'field-wrap resource-picker'}>
  {!searchOnly&&<label className="field-label" htmlFor={id}>{label}{required?' *':''}</label>}
  <div className="resource-picker-control">{!searchOnly&&<select ref={select} id={id} className="field" value={value} required={required} onChange={e=>onChange(e.target.value)}><option value="">Choose {label.toLowerCase()}</option>{value&&!known&&<option value={value} disabled>{selectedLoading?'Loading selected record…':'Selected record unavailable'}</option>}{options.map(row=><option key={row.id} value={row.id}>{labelFor(row)}</option>)}</select>}<button ref={trigger} type="button" className="button button-light" disabled={!canSearch} onClick={find} aria-label={'Find '+label.toLowerCase()}><Search size={16}/> {searchOnly?'Find '+label.toLowerCase():'Find'}</button></div>
  {value&&!known&&selectedError&&<small role="alert">{selectedError}</small>}
  {!canSearch&&<small className="muted">Access to these records is needed to search. Ask an administrator to review your access.</small>}
  <dialog ref={dialog} className="resource-picker-dialog" aria-labelledby={id+'-heading'} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}}} onClose={()=>{setOpen(false);trigger.current?.focus();}}>
   <div className="resource-picker-heading"><h2 id={id+'-heading'}>Find {label.toLowerCase()}</h2><button type="button" className="button button-light" onClick={close} aria-label="Close search"><X size={18}/></button></div>
   <label className="field-wrap"><span className="field-label">{kind==='customer'?'Name, email or phone':kind==='site'?'Location name or address':'Equipment type, maker, model or serial number'}</span><div className="resource-picker-control"><input ref={searchInput} className="field" type="search" maxLength={100} value={draft} onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();submitSearch();}}}/><button type="button" className="button button-dark" onClick={submitSearch}>Search</button></div></label>
   <div className="resource-picker-results" aria-live="polite" aria-busy={loading}>
    {loading?<p role="status">Searching…</p>:error?<div role="alert"><p>{error}</p><button type="button" className="button button-light" onClick={()=>setReload(n=>n+1)}>Try again</button></div>:rows.length===0?<p>No matching records. Try a different search.</p>:<><p className="muted">{total} {total===1?'record':'records'} found</p><ul>{rows.map(row=><li key={row.id}><button type="button" onClick={()=>{if(!current())return;setSelected(row);onChange(row.id);close();}}><strong>{labelFor(row)}</strong>{detailFor(row)&&<small>{detailFor(row)}</small>}</button></li>)}</ul></>}
   </div>
   <div className="resource-picker-pages"><button type="button" className="button button-light" disabled={loading||page===1} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page}</span><button type="button" className="button button-light" disabled={loading||!!error||page*20>=total} onClick={()=>setPage(p=>p+1)}>Next</button></div>
  </dialog>
 </div>;
}
