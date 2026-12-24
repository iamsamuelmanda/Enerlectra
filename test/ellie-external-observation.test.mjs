import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeObservation, classifyObservation, MAX_BYTES } from '../enerlectra-core/src/domain/intelligence/external/observation.mjs';
const source = {id:'fixture',url:'https://example.org/news',allowedHosts:['example.org'],enabled:true,accessReviewed:true,method:'https'};
const response = {url:source.url,status:200,text:'Example announcement',mediaType:'text/plain'};
const now='2026-12-12T16:00:00.000Z';
test('stable evidence key across retrieval times; changes preserve distinct evidence',()=>{
 const a=normalizeObservation(source,response,now);
 const b=normalizeObservation(source,response,'2026-12-12T17:00:00.000Z');
 assert.equal(a.idempotencyKey,b.idempotencyKey);
 assert.equal(classifyObservation(b,new Set([a.idempotencyKey])),'unchanged');
 assert.equal(classifyObservation(normalizeObservation(source,{...response,text:'Changed'},now),new Set([a.idempotencyKey])),'candidate');
 assert.equal(a.publicationTime,null);
 assert.equal(a.trust,'unverified-source-content');
});
test('rejects unapproved source, unexpected URL, failed retrieval and oversized content',()=>{
 assert.throws(()=>normalizeObservation({...source,accessReviewed:false},response,now),/SOURCE_NOT_APPROVED/);
 assert.throws(()=>normalizeObservation(source,{...response,url:'https://other.example/'},now),/RETRIEVAL_FAILED/);
 assert.throws(()=>normalizeObservation(source,{...response,status:503},now),/RETRIEVAL_FAILED/);
 assert.throws(()=>normalizeObservation(source,{...response,text:'x'.repeat(MAX_BYTES+1)},now),/INVALID_CONTENT/);
 assert.throws(()=>normalizeObservation(source,response,'invalid'),/INVALID_TIMESTAMP/);
});
test('source provenance remains distinct for identical content',()=>{
 assert.notEqual(normalizeObservation(source,response,now).idempotencyKey,normalizeObservation({...source,id:'other'},response,now).idempotencyKey);
});
