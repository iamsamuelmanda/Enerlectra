import { plainTime } from '@/lib/calendar-days';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {apiGet,apiPost} from '@/lib/api';
import type {SalesLine,StockLocation} from '@/lib/operational-api';

type Hold={id:string;product_id:string;location_id:string;quantity:number;expires_at:string;released_at:string|null;invalidated_at:string|null};
export type QuoteStockLevel={product_id:string;location_id:string;on_hand:number;reserved:number;available:number;checked_at:string};
export async function getQuoteStockAvailability(products:string[]){
  if(!products.length)return {levels:[] as QuoteStockLevel[]};
  return apiGet<{levels:QuoteStockLevel[]}>('/stock/quote-availability?products='+encodeURIComponent(products.join(',')));
}
export default function QuoteStockHolds({quoteId,status,lines,locations,onChange}:{
  quoteId:string;status:string;lines:SalesLine[];locations:StockLocation[];onChange:()=>Promise<void>;
}){
  const [holds,setHolds]=useState<Hold[]>([]);
  const [canReserve,setCanReserve]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [releasing,setReleasing]=useState('');
  const pending=useRef<{id:string;key:string}|null>(null);
  const products=[...new Map(lines.filter(line=>line.product_id).map(line=>[String(line.product_id),line.description])).entries()];
  const load=useCallback(async()=>{
    try{
      const result=await apiGet<{holds:Hold[];canReserve:boolean}>('/stock/quote-holds/'+encodeURIComponent(quoteId));
      if(Array.isArray(result.holds))setHolds(result.holds);
      setCanReserve(result.canReserve===true);
    }catch{setError('Could not load stock holds.');}
  },[quoteId]);
  useEffect(()=>{void load();},[load]);
  const reserve=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(busy||!canReserve)return;
    const body=new FormData(event.currentTarget),productId=String(body.get('product')),locationId=String(body.get('location')),quantity=Number(body.get('quantity'));
    const key=JSON.stringify([productId,locationId,quantity,quoteId]);
    const id=pending.current?.key===key?pending.current.id:crypto.randomUUID();
    pending.current={id,key};setBusy(true);setError('');
    try{await apiPost('/stock/quote-holds',{id,productId,locationId,quantity,quoteId});pending.current=null;await Promise.all([load(),onChange()]);}
    catch(e){setError(e instanceof Error?e.message:'Could not hold this stock.');}finally{setBusy(false);}
  };
  const release=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(busy||!canReserve||!releasing)return;
    const reason=String(new FormData(event.currentTarget).get('reason')??'').trim();
    if(!reason)return;
    setBusy(true);setError('');
    try{await apiPost('/stock/quote-holds/'+encodeURIComponent(releasing)+'/release',{reason});setReleasing('');await Promise.all([load(),onChange()]);}
    catch(e){setError(e instanceof Error?e.message:'Could not release this stock.');}finally{setBusy(false);}
  };
  if(!products.length&&!holds.length)return null;
  return <section className="panel form-stack" aria-label="Quote stock holds">
    <h3>Stock held for this quote</h3>
    <p className="muted">A quote alone does not reserve stock. A hold ends after seven days at most, or sooner if the quote closes or expires. Release before issuing held stock.</p>
    <ul>{holds.map(hold=>{
      const active=['SENT','ACCEPTED'].includes(status)&&!hold.released_at&&!hold.invalidated_at&&Date.parse(hold.expires_at)>Date.now();
      return <li key={hold.id}>
        <span>{hold.quantity} × {products.find(([id])=>id===hold.product_id)?.[1]??'Stock item'} · {locations.find(location=>location.id===hold.location_id)?.name??'Stock location'}</span>
        <span>{active?' Held until '+plainTime(hold.expires_at):' No longer held'}</span>
        {active&&canReserve&&<button type="button" className="button button-light" onClick={()=>setReleasing(hold.id)}>Release stock</button>}
      </li>;
    })}</ul>
    {releasing&&<form onSubmit={event=>void release(event)} className="form-stack">
      <label>Reason for release<input className="field" name="reason" maxLength={500} required/></label>
      <button className="button button-light" disabled={busy}>Confirm release</button>
    </form>}
    {canReserve&&products.length>0&&['SENT','ACCEPTED'].includes(status)&&<form onSubmit={event=>void reserve(event)} className="form-stack">
      <label>Product to hold<select className="field" name="product" aria-label="Product to hold" required><option value="">Choose a product</option>{products.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      <label>Stock location<select className="field" name="location" aria-label="Stock location" required><option value="">Choose stock location</option>{locations.filter(location=>location.status==='ACTIVE').map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
      <label>Quantity to hold<input className="field" type="number" min="0.001" step="0.001" name="quantity" required/></label>
      <button className="button button-dark" disabled={busy}>Hold stock</button>
    </form>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
