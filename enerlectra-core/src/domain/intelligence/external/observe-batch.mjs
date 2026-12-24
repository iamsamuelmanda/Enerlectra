import { validateSource, normalizeObservation } from './observation.mjs';

// Inject a transport that enforces DNS/IP pinning, no redirects, timeout and streaming byte limits.
// No default network transport: fail closed until a reviewed adapter exists.
export async function observeBatch({sources,transport,store,clock=()=>new Date().toISOString()}) {
 if (!Array.isArray(sources) || sources.length>30) throw new Error('INVALID_BATCH');
 if (typeof transport !== 'function' || typeof store?.insertIfAbsent !== 'function') throw new Error('MISSING_ADAPTER');
 const results=[];
 for (const source of sources) {
   if (source.enabled!==true || source.accessReviewed!==true) {
     results.push({sourceId:source.id,status:'disabled'}); continue;
   }
   try {
     const url=validateSource(source);
     const response=await transport(url);
     const observation=normalizeObservation(source,response,clock());
     // Adapter must implement atomic unique-key insertion; never overwrite evidence.
     const inserted=await store.insertIfAbsent(observation);
     if (typeof inserted!=='boolean') throw new Error('INVALID_STORE_RECEIPT');
     results.push({sourceId:source.id,status:inserted?'candidate':'unchanged',idempotencyKey:observation.idempotencyKey});
   } catch {
     results.push({sourceId:source.id,status:'failed'});
   }
 }
 return results;
}
