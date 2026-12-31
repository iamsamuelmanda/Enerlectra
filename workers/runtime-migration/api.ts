import {startServer} from '../../server/src/index.js';
import {httpServerHandler} from 'cloudflare:node';
import {WorkerEntrypoint} from 'cloudflare:workers';
export {RateCounter} from './rate-counter.mjs';
let initialized=false;
const internalPath=/^\/api\/integrations\/(whatsapp\/webhook|mobile-money\/lenco|mobile-money\/pawapay\/[0-9a-f-]{36})$/;
async function serve(request:Request,env:any,ctx:any,internal=false){
 if(!env.RATE_LIMITS)return Response.json({error:'RATE_LIMIT_STORE_UNAVAILABLE'},{status:503});
 if(!initialized){startServer({workerMode:true,rateNamespace:env.RATE_LIMITS});initialized=true;}
 const headers=new Headers(request.headers);
 const peer=internal?'192.0.2.254':headers.get('cf-connecting-ip');
 headers.delete('x-vercel-forwarded-for');headers.delete('x-forwarded-for');headers.delete('x-enerlectra-relay');
 if(peer){headers.set('x-forwarded-for',peer);headers.set('x-vercel-forwarded-for',peer);}
 if(internal)headers.set('x-enerlectra-relay','1');
 return httpServerHandler({port:Number(process.env.PORT||4000)}).fetch(new Request(request,{headers}),env,ctx);
}
export class SignedRelayIngress extends WorkerEntrypoint<any>{
 async fetch(request:Request){
  if(request.method!=='POST'||!internalPath.test(new URL(request.url).pathname))return new Response(null,{status:404});
  // No caller-supplied identity or relay authority; the Node canonical route still checks raw signature.
  return serve(request,this.env,this.ctx,true);
 }
}
export default {fetch(request:Request,env:any,ctx:any){return serve(request,env,ctx);}};
