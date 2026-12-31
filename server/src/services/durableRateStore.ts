import type { Store } from 'express-rate-limit';
import { createHash } from 'node:crypto';

export interface CounterNamespace { idFromName(name:string): unknown; get(id:any): {fetch(input:string,init:RequestInit):Promise<Response>} }
type Scope='api'|'ai-minute'|'ai-day'|'demo';
const scopeWindow: Record<Scope,number>={api:60_000,'ai-minute':60_000,'ai-day':86_400_000,demo:3_600_000};
export class DurableRateStore implements Store {
  readonly localKeys=false;
  readonly prefix:string;
  constructor(private ns:CounterNamespace, private scope:string, private windowMs=scopeWindow[scope as Scope]) { this.prefix=scope+':'; }
  private async call(key:string,action:'increment'|'decrement'|'reset') {
    // Namespace isolation and hashed identities; no raw subject or IP persisted.
    const name=createHash('sha256').update(this.prefix+key).digest('hex');
    const response=await this.ns.get(this.ns.idFromName(name)).fetch('https://counter.internal/'+action,{method:'POST',body:JSON.stringify({windowMs:this.windowMs}),headers:{'content-type':'application/json'}});
    if(!response.ok) throw Error('RATE_LIMIT_STORE_UNAVAILABLE');
    const value=await response.json() as {totalHits:number,resetAt:number};
    if(!Number.isSafeInteger(value.totalHits)||value.totalHits<0||!Number.isSafeInteger(value.resetAt)||value.resetAt<0||(action==='increment'&&(value.totalHits<1||value.resetAt<=0))) throw Error('RATE_LIMIT_STORE_INVALID');
    return {totalHits:value.totalHits,resetTime:new Date(value.resetAt)};
  }
  increment(key:string) {return this.call(key,'increment');}
  async decrement(key:string){await this.call(key,'decrement');}
  async resetKey(key:string){await this.call(key,'reset');}
}
