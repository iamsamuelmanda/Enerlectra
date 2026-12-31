import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import {createHash} from 'node:crypto';
import {Router,type Response} from 'express';
import {rateLimit} from 'express-rate-limit';
import type {SupabaseClient} from '@supabase/supabase-js';

// A token is taken only in a JSON body, never the path or query string.
// Return a generic response for expired, unknown, revoked and changed links.
export function createPublicQuoteReviewRouter(db:SupabaseClient, rateNamespace?:CounterNamespace):Router{
 const router=Router();
 const unavailable=(res:Response)=>res.status(404).json({error:'This quote link is no longer available. Ask the business for a new link.'});
 router.use((_req,res,next)=>{res.set('Cache-Control','private, no-store').set('Referrer-Policy','no-referrer').set('X-Robots-Tag','noindex, nofollow, noarchive');next();});
 router.use(routeLimiter(rateNamespace,'quote-review',{windowMs:60_000,limit:30,standardHeaders:'draft-7',legacyHeaders:false,
  message:{error:'Too many attempts. Wait a minute, then try again.'}}));
 for(const route of ['resolve','decide'] as const){
  router.post('/'+route,async(req,res)=>{
   const b=req.body;
   if(!req.is('application/json')||!b||typeof b!=='object'||Array.isArray(b)||
     Object.keys(b).some(key=>!(route==='resolve'?['token']:['token','decision','name']).includes(key))||
     typeof b.token!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(b.token))return unavailable(res);
   if(route==='decide'&&(!['APPROVED','DECLINED'].includes(b.decision)||typeof b.name!=='string'||
     b.name.trim().length<2||b.name.trim().length>100||/[\x00-\x1f\x7f]/.test(b.name)))
     return res.status(422).json({error:'Enter your name and choose a decision.'});
   try{
    const {data,error}=await db.rpc('respond_to_quote_review',{
     p_token_hash:createHash('sha256').update(b.token).digest('hex'),
     p_decision:route==='decide'?b.decision:null,p_name:route==='decide'?b.name.trim():null,
    });
    if(error){
     if(String(error.message).includes('QUOTE_REVIEW_UNAVAILABLE'))return unavailable(res);
     return res.status(503).json({error:'Could not confirm the quote response. Reopen the link before trying again.'});
    }
    if(!data||typeof data!=='object'||Array.isArray(data))return unavailable(res);
    if((data.decision==='APPROVED'||data.decision==='DECLINED')&&typeof data.decidedAt==='string')
     return res.json({decision:data.decision,decidedAt:data.decidedAt});
    if(route==='decide'||typeof data.quoteNumber!=='string'||!Array.isArray(data.lines))return unavailable(res);
    return res.json({businessName:data.businessName,quoteNumber:data.quoteNumber,currency:data.currency,
     subtotal:data.subtotal,tax:data.tax,total:data.total,expiresAt:data.expiresAt,
     lines:data.lines.map(line=>({description:line.description,quantity:line.quantity,unitPrice:line.unitPrice,lineTotal:line.lineTotal}))});
   }catch{return res.status(503).json({error:'Could not confirm the quote response. Reopen the link before trying again.'});}
  });
 }
 return router;
}
