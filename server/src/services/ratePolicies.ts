import rateLimit, {type Options} from 'express-rate-limit';
import {RateLimiterMemory} from 'rate-limiter-flexible';
import type {Request,Response,NextFunction,RequestHandler} from 'express';
import {rateLimitKey} from './rateLimitKey.js';
import {DurableRateStore,type CounterNamespace} from './durableRateStore.js';

function spendsAiAllowance(req:Request){return req.method!=='GET'&&req.method!=='HEAD';}
function tokenSubject(req:Request):string|null {
  const authorization=req.header('authorization');
  const token=authorization?.startsWith('Bearer ')?authorization.slice(7).trim():undefined;
  const payloadSegment=token?.split('.')[1];
  if(!payloadSegment)return null;
  try{const payload=JSON.parse(Buffer.from(payloadSegment,'base64url').toString('utf8')) as {sub?:unknown};return typeof payload.sub==='string'&&payload.sub.length>0?payload.sub:null;}
  catch{return null;}
}
function failClosed(limiter:RequestHandler):RequestHandler{
  return (req,res,next)=>{void limiter(req,res,(err?:unknown)=>{if(err){res.status(503).json({error:'RATE_LIMIT_STORE_UNAVAILABLE'});return;}next();});};
}
export function createRatePolicies(env:Record<string,string|undefined>=process.env,namespace?:CounterNamespace){
  const apiLimit=Number(env.API_RATE_LIMIT_PER_MINUTE||300),aiLimit=Number(env.AI_RATE_LIMIT_PER_MINUTE||20),dailyLimit=Number(env.AI_DAILY_QUOTA_PER_ACTOR||200);
  if(namespace&&[apiLimit,aiLimit,dailyLimit].some(n=>!Number.isSafeInteger(n)||n<=0))throw Error('INVALID_RATE_LIMIT_CONFIGURATION');
  const api=rateLimit({windowMs:60000,limit:apiLimit,keyGenerator:req=>rateLimitKey(req.header('authorization'),req.ip),standardHeaders:'draft-7',legacyHeaders:false,message:{error:'RATE_LIMITED'},...(namespace?{store:new DurableRateStore(namespace,'api'),passOnStoreError:false}:{})});
  const ai=rateLimit({windowMs:60000,limit:aiLimit,skip:req=>!spendsAiAllowance(req),keyGenerator:req=>rateLimitKey(req.header('authorization'),req.ip),standardHeaders:'draft-7',legacyHeaders:false,message:{error:'AI_RATE_LIMITED'},...(namespace?{store:new DurableRateStore(namespace,'ai-minute'),passOnStoreError:false}:{})});
  const dailyStore=namespace?new DurableRateStore(namespace,'ai-day'):undefined;
  const aiDailyQuota=namespace?undefined:new RateLimiterMemory({points:dailyLimit,duration:86400});
  const enforceAiDailyQuota=async(req:Request,res:Response,next:NextFunction)=>{
    if(!spendsAiAllowance(req))return next();
    const subject=tokenSubject(req);if(!subject)return next();
    try{
      if(dailyStore){
        const hit=await dailyStore.increment(subject);
        if(hit.totalHits>dailyLimit)return res.status(429).json({error:'AI_DAILY_QUOTA_EXCEEDED'});
      }else await aiDailyQuota!.consume(subject,1);
      next();
    }catch{res.status(namespace?503:429).json({error:namespace?'RATE_LIMIT_STORE_UNAVAILABLE':'AI_DAILY_QUOTA_EXCEEDED'});}
  };
  // Same existing demo limit/key and headers. Worker ingress must strip untrusted forwarded IP headers.
  const demo=rateLimit({windowMs:3600000,limit:8,legacyHeaders:false,standardHeaders:true,keyGenerator:req=>String(req.header('x-vercel-forwarded-for')||req.ip||'unknown').split(',')[0].trim().slice(0,64),...(namespace?{store:new DurableRateStore(namespace,'demo'),passOnStoreError:false}:{})});
  return {apiLimiter:namespace?failClosed(api):api,aiLimiter:namespace?failClosed(ai):ai,enforceAiDailyQuota,demoLimiter:namespace?failClosed(demo):demo};
}

/** Each route keeps its own exact window, key, header, and rejection response. */
export function routeLimiter(namespace:CounterNamespace|undefined,scope:string,options:Partial<Options>):RequestHandler{
  if(!namespace)return rateLimit(options);
  if(!options.windowMs)throw Error('RATE_LIMIT_WINDOW_REQUIRED');
  const keyGenerator=options.keyGenerator??((req:Request)=>String(req.ip||'unknown'));
  return failClosed(rateLimit({...options,keyGenerator,store:new DurableRateStore(namespace,scope,options.windowMs),passOnStoreError:false}));
}
