import { privateLinkToken } from '@/lib/private-link';
import { plainTime } from '@/lib/calendar-days';
import {useCallback,useEffect,useRef,useState} from 'react';

type CurrentStatus={title:string;status:string;detail:string|null;checkedAt:string;expiresAt:string};
const invalid='This update link has expired or is unavailable. Ask the business for a new one.';
export default function CustomerStatusCheck(){
 const [token]=useState(()=>privateLinkToken('customer-update'));
 const [record,setRecord]=useState<CurrentStatus|null>(null);
 const [error,setError]=useState('');const [busy,setBusy]=useState(true);
 const generation=useRef(0);
 const check=useCallback(async()=>{
   const current=++generation.current;setBusy(true);setError('');
   if(!/^[A-Za-z0-9_-]{43}$/.test(token)){setRecord(null);setError(invalid);setBusy(false);return;}
   try{
     const res=await fetch('/api/public/customer-status/resolve',{method:'POST',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
       headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({token})});
     const data=await res.json();
     if(!res.ok)throw new Error(typeof data?.error==='string'?data.error:invalid);
     if(current===generation.current)setRecord(data as CurrentStatus);
   }catch(e){if(current===generation.current){setRecord(null);setError(e instanceof Error?e.message:invalid);}}
   finally{if(current===generation.current)setBusy(false);}
 },[token]);
 useEffect(()=>{
   document.title='Check your update | Enerlectra';
   if(window.location.hash)window.history.replaceState(window.history.state,'',window.location.pathname);
   void check();return()=>{generation.current++;};
 },[check]);
 return <main className="mx-auto my-10 max-w-xl px-5"><p className="mb-3 text-sm font-medium">Enerlectra · Customer update</p>
   <section className="panel form-stack">
     {busy?<p role="status">Checking the latest status…</p>:error?<p role="alert">{error}</p>:record&&<>
       <h1>{record.title}</h1><p className="text-lg font-semibold">{record.status}</p>{record.detail&&<p>{record.detail}</p>}
       <small className="muted">Checked {plainTime(record.checkedAt)}. This link expires {plainTime(record.expiresAt)}.</small>
       <button type="button" className="button button-light" onClick={()=>void check()}>Check latest status</button>
       <p className="muted text-sm">This is a read-only record update. It does not take a payment, issue a token or confirm that equipment is working.</p>
     </>}
   </section></main>;
}
