import {useEffect,useState} from 'react';
import {Link} from 'react-router-dom';
import {apiGet} from '@/lib/api';

type Item = {id:string;area:'PAYMENT_RECONCILIATION'|'CUSTOMER_SUPPORT';label:string};
export default function HomePaymentAttention({organizationId}:{organizationId:string}) {
  const [rows,setRows]=useState<Item[]>([]);
  useEffect(()=>{
    let active=true;setRows([]);
    apiGet<{organizationId:string;rows:Item[]}>('/capability-operations/payment-attention')
      .then(result=>{if(active&&result.organizationId===organizationId&&Array.isArray(result.rows))setRows(result.rows);})
      .catch(()=>{});
    return ()=>{active=false;};
  },[organizationId]);
  if(!rows.length)return null;
  return <section className="home-facelift-lead-section" aria-labelledby="home-payments-check">
    <h2 id="home-payments-check">Payments and tokens to check</h2>
    <div className="home-work-group"><ul>{rows.map(item=><li key={item.area+item.id}>
      <Link to={'/workspace/capabilities/'+item.area+'?recordId='+encodeURIComponent(item.id)}>{item.label}</Link>
    </li>)}</ul></div>
  </section>;
}
