import {DurableObject} from 'cloudflare:workers';
export class RateCounter extends DurableObject {
  constructor(ctx,env){super(ctx,env);this.sql=ctx.storage.sql;this.sql.exec('CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY CHECK(id=1), hits INTEGER NOT NULL, reset_at INTEGER NOT NULL)');}
  async fetch(request) {
    const path=new URL(request.url).pathname;
    if(request.method!=='POST'||!['/increment','/decrement','/reset'].includes(path))return new Response(null,{status:404});
    const {windowMs}=await request.json();
    if(!Number.isSafeInteger(windowMs)||windowMs<1||windowMs>86_400_000)return new Response(null,{status:400});
    const now=Date.now();
    let row;
    if(path==='/increment'){
      row=this.sql.exec(`INSERT INTO counter(id,hits,reset_at) VALUES(1,1,?)
        ON CONFLICT(id) DO UPDATE SET
          hits=CASE WHEN reset_at<=? THEN 1 ELSE min(hits+1,9007199254740991) END,
          reset_at=CASE WHEN reset_at<=? THEN excluded.reset_at ELSE reset_at END
        RETURNING hits,reset_at`,now+windowMs,now,now).one();
    }else if(path==='/decrement'){
      this.sql.exec('UPDATE counter SET hits=max(0,hits-1) WHERE id=1 AND reset_at>?',now);
      row=this.sql.exec('SELECT hits,reset_at FROM counter WHERE id=1').toArray()[0];
    }else{
      this.sql.exec('DELETE FROM counter WHERE id=1');
    }
    return Response.json({totalHits:row?.hits??0,resetAt:row?.reset_at??0});
  }
}
