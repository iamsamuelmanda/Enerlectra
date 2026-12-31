import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {makeDb} from './fixture.mjs';
import {createCipheriv} from 'node:crypto';
import assert from 'node:assert/strict';
const db=await makeDb();const q=(s,p=[])=>db.query(s,p);
const uuid=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const org=uuid(1),connection=uuid(2),customer=uuid(3),actor=uuid(4),obligation=uuid(5),reference=uuid(6);
const key=Buffer.alloc(32,7),iv=Buffer.alloc(12,8),enc=createCipheriv('aes-256-gcm',key,iv);
const encrypted=Buffer.concat([enc.update(JSON.stringify({api_token:'synthetic-token'}),'utf8'),enc.final()]);
const ciphertext=['v1',iv.toString('base64url'),enc.getAuthTag().toString('base64url'),encrypted.toString('base64url')].join('.');
await q('insert into public.organizations values($1)',[org]);
await q('insert into public.customers values($1,$2)',[customer,org]);
await q("insert into public.integration_connections values($1,$2,'PAWAPAY_MOBILE_MONEY','ACTIVE',$3,'{\"environment\":\"sandbox\"}','{\"read\":true}','API_KEY')",[connection,org,ciphertext]);
await q("insert into public.collection_obligations(id,organization_id,customer_id,description,amount_due,created_by) values($1,$2,$3,'test',100,$4)",[obligation,org,customer,actor]);
await q("select public.reserve_payment_request($1,$2,$3,$4,$5,10,'260971234567','airtel','sandbox')",[org,obligation,actor,connection,reference]);
await q("update public.integration_mobile_money_collections set initiated_at=now()-interval '10 minutes'");
const calls=[];let finished=0;const response=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'workers/runtime-migration/dist/payment.mjs',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],bindings:{SUPABASE_URL:'https://synthetic-db.invalid',SUPABASE_SERVICE_ROLE_KEY:'only-synthetic-fixture-key',BYOC_CREDENTIAL_ENCRYPTION_KEY:key.toString('base64'),PAYMENT_TEST_ORGANIZATION_ID:org},queueProducers:{WAKE:'payment-proof'},queueConsumers:{'payment-proof':{maxBatchSize:1,maxBatchTimeout:0.1,maxRetries:1}},outboundService:async(req)=>{
 const url=new URL(req.url);calls.push(url.hostname+' '+url.pathname);
 if(url.hostname==='api.sandbox.pawapay.io'){assert.equal(req.method,'GET');assert.equal(req.headers.get('authorization'),'Bearer synthetic-token');assert.equal(url.pathname,'/v2/deposits/'+reference);return response({status:'FOUND',data:{depositId:reference,status:'COMPLETED',amount:'10',currency:'ZMW',providerTransactionId:'synthetic-provider-ref',payer:{accountDetails:{provider:'AIRTEL_OAPI_ZMB'}}}});}
 assert.equal(url.hostname,'synthetic-db.invalid');
 if(url.pathname.endsWith('/claim_payment_watch')){const b=await req.json();return response((await q('select * from public.claim_payment_watch($1,$2)',[b.p_limit,b.p_lease_seconds])).rows);}
 if(url.pathname.endsWith('/integration_connections')){assert.equal(url.searchParams.get('organization_id'),'eq.'+org);assert.equal(url.searchParams.get('id'),'eq.'+connection);return response({id:connection,organization_id:org,provider_key:'PAWAPAY_MOBILE_MONEY',status:'ACTIVE',credential_ciphertext:ciphertext,configuration:{environment:'sandbox'},access_scopes:{read:true}});}
 if(url.pathname.endsWith('/finish_payment_watch')){const b=await req.json();const out=(await q('select public.finish_payment_watch($1,$2,$3,$4,$5,$6) r',[b.p_org,b.p_connection,b.p_reference,b.p_lease,b.p_result===null?null:JSON.stringify(b.p_result),b.p_test_balance])).rows[0].r;finished++;return response(out);}
 throw Error('unexpected endpoint '+url.pathname);
}}));
try{
 await mf.ready;const queue=await mf.getQueueProducer('WAKE');await queue.send({version:1,kind:'payment-watch'});await queue.send({version:1,kind:'payment-watch'});await queue.send({version:1,kind:'payment-watch',reference:'attacker'});
 for(let i=0;i<50;i++){if(calls.filter(x=>x.endsWith('/claim_payment_watch')).length===2&&finished===1)break;await new Promise(r=>setTimeout(r,200));}
 console.log(calls);assert.equal(calls.filter(x=>x.endsWith('/claim_payment_watch')).length,2);assert.equal(calls.filter(x=>x.startsWith('api.sandbox')).length,1);assert.equal(finished,1);
 const ledger=(await q('select amount_allocated from public.collection_obligations where id=$1',[obligation])).rows[0];assert.equal(Number(ledger.amount_allocated),10);
 assert.equal(Number((await q('select count(*) n from public.collection_allocations')).rows[0].n),1);
 console.log('PASS real workerd queue, real adapter synthetic HTTPS responses, real PostgreSQL posting once, forged wake rejected');
}finally{await mf.dispose().catch(()=>{});await db.close();}
