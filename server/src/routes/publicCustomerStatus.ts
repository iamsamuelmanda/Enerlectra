import {routeLimiter} from '../services/ratePolicies.js';
import type {CounterNamespace} from '../services/durableRateStore.js';
import {createHash} from 'node:crypto';
import {Router,type Response} from 'express';
import {rateLimit} from 'express-rate-limit';
import type {SupabaseClient} from '@supabase/supabase-js';

export function createPublicCustomerStatusRouter(db:SupabaseClient, rateNamespace?:CounterNamespace):Router{
 const router=Router();
 const unavailable=(res:Response)=>res.status(404).json({error:'This update link has expired or is unavailable. Ask the business for a new one.'});
 router.use((_req,res,next)=>{res.set('Cache-Control','private, no-store').set('Referrer-Policy','no-referrer').set('X-Robots-Tag','noindex, nofollow, noarchive');next();});
 router.use(routeLimiter(rateNamespace,'customer-status',{windowMs:60_000,limit:30,standardHeaders:'draft-7',legacyHeaders:false,message:{error:'Too many attempts. Wait a minute, then try again.'}}));
 router.post('/resolve',async(req,res)=>{
   const b=req.body;
   if(!req.is('application/json')||!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).length!==1
     ||typeof b.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.token))return unavailable(res);
   try{
     const {data,error}=await db.rpc('resolve_customer_status_check',{p_token_hash:createHash('sha256').update(b.token).digest('hex')});
     if(error)return res.status(503).json({error:'Could not check this update right now. Try again later.'});
     if(!data||typeof data.title!=='string'||typeof data.status!=='string'||typeof data.expiresAt!=='string'||typeof data.checkedAt!=='string')return unavailable(res);
     // Only this explicitly whitelisted projection leaves the public route.
     return res.json({title:data.title,status:data.status,detail:typeof data.detail==='string'?data.detail:null,checkedAt:data.checkedAt,expiresAt:data.expiresAt});
   }catch{return res.status(503).json({error:'Could not check this update right now. Try again later.'});}
 });
 return router;
}
