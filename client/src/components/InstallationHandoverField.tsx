import { useEffect, useState } from 'react';
import { apiGet } from '@/lib/api';

type Order = { id:string; title:string; resolved_at:string|null };
export default function InstallationHandoverField({site,value,onChange}:{
  site:string; value:string; onChange:(id:string)=>void;
}) {
  const [orders,setOrders]=useState<Order[]>([]);
  const [page,setPage]=useState(1);
  const [retry,setRetry]=useState(0);
  const [more,setMore]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState(false);
  useEffect(()=>{
    let active=true;
    setLoading(true);
    setError(false);
    apiGet<{orders:Order[];more:boolean}>('/capability-operations/commissioning/sites/'+encodeURIComponent(site)+'/handovers?page='+page)
      .then(result=>{
        if(!active)return;
        setOrders(previous=>page===1?result.orders:[...previous,...result.orders]);
        setMore(result.more);
      }).catch(()=>{if(active)setError(true);})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[site,page,retry]);
  return <div className="field-wrap"><label><span className="field-label">Installation handover (optional)</span>
    <select className="field" value={value} onChange={event=>onChange(event.target.value)}>
      <option value="">Continue without a handover</option>
      {orders.map(order=><option key={order.id} value={order.id}>{order.title}{order.resolved_at?' · '+new Date(order.resolved_at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}):''}</option>)}
    </select></label>
    {loading?<small>Loading handovers…</small>:error?<button type="button" onClick={()=>setRetry(retry+1)}>Retry loading handovers</button>:more?<button type="button" onClick={()=>setPage(page+1)}>Show more handovers</button>:orders.length===0?<small>No completed installations available for this site.</small>:null}
  </div>;
}
