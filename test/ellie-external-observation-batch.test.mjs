import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceCandidates } from '../enerlectra-core/src/domain/intelligence/external/source-registry.mjs';
import { observeBatch } from '../enerlectra-core/src/domain/intelligence/external/observe-batch.mjs';
test('unreviewed candidates never trigger retrieval',async()=>{
 const results=await observeBatch({sources:sourceCandidates,transport:()=>assert.fail('network called'),store:{insertIfAbsent:()=>assert.fail('store called')}});
 assert.equal(results.length,5); assert.ok(results.every(r=>r.status==='disabled'));
});
test('repeat evidence is unchanged; failure is not unchanged',async()=>{
 const source={...sourceCandidates[0],enabled:true,accessReviewed:true};
 const keys=new Set();
 const store={insertIfAbsent:async o=>{if(keys.has(o.idempotencyKey))return false;keys.add(o.idempotencyKey);return true;}};
 const args={sources:[source],store,transport:async url=>({url,status:200,text:'fixture',mediaType:'text/plain'})};
 assert.equal((await observeBatch(args))[0].status,'candidate');
 assert.equal((await observeBatch(args))[0].status,'unchanged');
 assert.equal((await observeBatch({...args,transport:async()=>{throw Error('offline')}}))[0].status,'failed');
});
