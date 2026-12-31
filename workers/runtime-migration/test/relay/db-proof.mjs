import {makeDb} from './fixture.mjs';import assert from 'node:assert/strict';
const {db,secret}=await makeDb(),q=(s,p=[])=>db.query(s,p);let n=0;const check=(name,ok)=>{assert.ok(ok,name);n++;console.log('PASS',name);};
const add=async body=>(await q("select public.relay_webhook($1,'WHATSAPP','/api/integrations/whatsapp/webhook',$2,$3) r",[secret,JSON.stringify({'x-hub-signature-256':'sha256=synthetic','content-type':'application/json','authorization':'remove'}),Buffer.from(body).toString('base64')])).rows[0].r;
const claim=async()=>(await q('select * from public.claim_relayed_webhooks_fenced(1)')).rows;
const finish=async(r,status)=>(await q('select public.finish_relayed_webhook_fenced($1,$2,$3) ok',[r.id,r.delivery_lease,status])).rows[0].ok;
try{
 check('canonical relay stores bytes and deduplicates body',await add('{"id":1}')==='STORED'&&await add('{"id":1}')==='STORED'&&Number((await q('select count(*) n from public.webhook_relay_inbox')).rows[0].n)===1);
 const a=(await claim())[0];check('signature bytes preserved and nonallowlisted header stripped',Buffer.from(a.body_base64,'base64').toString()==='{"id":1}'&&a.headers['x-hub-signature-256']==='sha256=synthetic'&&!a.headers.authorization);
 check('second consumer cannot steal active lease',(await claim()).length===0);
 await q("update public.webhook_relay_inbox set next_attempt_at=now()-interval '1 second' where id=$1",[a.id]);const b=(await claim())[0];
 check('expired consumer reclaimed with new token',b.id===a.id&&b.delivery_lease!==a.delivery_lease);
 check('old token cannot acknowledge newer delivery',!(await finish(a,401)));
 await q('select public.finish_relayed_webhook($1,401)',[a.id]);
 check('legacy Node acknowledgment cannot alter fenced delivery',(await q('select status from public.webhook_relay_inbox where id=$1',[a.id])).rows[0].status==='DELIVERING');
 check('current failure schedules retry',await finish(b,503)&&(await q('select status from public.webhook_relay_inbox where id=$1',[a.id])).rows[0].status==='PENDING');
 check('retry not due immediately',(await claim()).length===0);
 await q("update public.webhook_relay_inbox set next_attempt_at=now()-interval '1 second' where id=$1",[a.id]);const c=(await claim())[0];check('retry success final and duplicate finish refused',await finish(c,200)&&!(await finish(c,503)));
 await add('{"id":2}');const legacy=(await q('select * from public.claim_relayed_webhooks(1)')).rows[0];await q('select public.finish_relayed_webhook($1,200)',[legacy.id]);check('legacy Node claim/finish preserved',(await q('select status from public.webhook_relay_inbox where id=$1',[legacy.id])).rows[0].status==='DELIVERED');
 await add('{"id":3}');const old=(await q('select * from public.claim_relayed_webhooks(1)')).rows[0];
 await q("update public.webhook_relay_inbox set next_attempt_at=now()-interval '1 second' where id=$1",[old.id]);const newcomer=(await claim())[0];
 await q('select public.finish_relayed_webhook($1,401)',[old.id]);check('expired legacy claim reclaimed; late legacy ack ignored',newcomer.id===old.id&&Boolean(newcomer.delivery_lease)&&(await q('select status from public.webhook_relay_inbox where id=$1',[old.id])).rows[0].status==='DELIVERING');await finish(newcomer,200);
 await db.exec('set role authenticated');let denied=false;try{await claim()}catch(e){denied=e.code==='42501'}check('authenticated cannot claim relay leases',denied);
 console.log('PASS',n);
}finally{await db.close()}
