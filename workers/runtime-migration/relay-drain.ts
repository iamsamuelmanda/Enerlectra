import type {SupabaseClient} from '@supabase/supabase-js';
const PATH=/^\/api\/integrations\/(whatsapp\/webhook|mobile-money\/lenco|mobile-money\/pawapay\/[0-9a-f-]{36})$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Row={id:string,path:string,headers:Record<string,unknown>|null,body_base64:string,delivery_lease:string};
type InternalApi={fetch(request:Request):Promise<Response>};
export async function drainFencedRelayedWebhooks(db:SupabaseClient,api:InternalApi,limit=3){
 let delivered=0,refused=0,retried=0;
 for(let i=0;i<Math.min(Math.max(limit,1),5);i++){
  const {data,error}=await db.rpc('claim_relayed_webhooks_fenced',{p_limit:1});
  if(error||!Array.isArray(data)||data.length>1)throw Error('RELAY_CLAIM_FAILED');
  const row=data[0] as Row|undefined;if(!row)break;
  if(!UUID.test(row.id)||!UUID.test(row.delivery_lease)||typeof row.body_base64!=='string')throw Error('RELAY_BAD_LEASE');
  let status=0;
  if(PATH.test(row.path)){
   const headers=new Headers({'x-enerlectra-relay':'1'});
   for(const [name,value] of Object.entries(row.headers??{}))if(typeof value==='string')headers.set(name,value);
   if(!headers.has('content-type'))headers.set('content-type','application/json');
   try{
    // Internal service binding, no public/loopback origin or redirect.
    const result=await api.fetch(new Request('https://enerlectra-internal.invalid'+row.path,{method:'POST',headers,body:new Uint8Array(Buffer.from(row.body_base64,'base64')),redirect:'manual'}));
    status=result.status;
   }catch{status=0;}
  }else status=404;
  const {data:accepted,error:finishError}=await db.rpc('finish_relayed_webhook_fenced',{p_id:row.id,p_lease:row.delivery_lease,p_status:status});
  if(finishError||accepted!==true)throw Error('RELAY_FINISH_LEASE_LOST');
  if(status>=200&&status<300)delivered++;else if([400,401,403,404].includes(status))refused++;else retried++;
 }
 return {delivered,refused,retried};
}
