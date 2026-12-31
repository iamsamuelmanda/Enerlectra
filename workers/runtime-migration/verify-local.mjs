import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
const folder=fileURLToPath(new URL('.',import.meta.url));
const root=path.resolve(folder,'../..');
const dist=path.join(folder,'dist');
mkdirSync(dist,{recursive:true});
// Do not pass provider credentials, tokens, project IDs, proxy config, or any
// other ambient user configuration to test processes. All provider/DB I/O is
// intercepted by synthetic Miniflare outbound handlers; SQL is in-memory.
const env=Object.fromEntries(['PATH','HOME','USERPROFILE','TMP','TEMP','TMPDIR','SystemRoot','WINDIR'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
env.CI='true';env.NODE_ENV='test';
function run(command,args,label,timeout=120_000){
 console.log('\n=== '+label+' ===');
 const result=spawnSync(command,args,{cwd:root,env,stdio:'inherit',timeout});
 if(result.status!==0)throw new Error(label+' failed: '+(result.error?.message??result.signal??result.status));
}
run(process.execPath,[path.join(folder,'build.mjs')],'Build nine real Workers');
run(path.join(root,'node_modules/.bin/esbuild'),[path.join(folder,'test/ellie/test-worker.ts'),'--bundle','--platform=node','--format=esm','--external:cloudflare:*',
 '--banner:js=import {createRequire as __workerRequire} from "node:module"; const require = __workerRequire(import.meta.url);',
 '--outfile='+path.join(dist,'agent-test.mjs')],'Build synthetic-only Ellie fixture');
const proofs=[
 ['events/db-proof.mjs','Event lease SQL'],['gmail/db-proof.mjs','Gmail lease + cursor SQL'],
 ['payment/db-proof.mjs','Payment fence + ledger SQL'],['ellie/db-proof.mjs','Ellie lease SQL'],
 ['relay/db-proof.mjs','Raw webhook legacy/fenced SQL'],['events/queue.cjs','Integration event queue'],
 ['gmail/queue.cjs','Gmail queue with mock HTTPS'],['payment/queue.mjs','Payment queue with real isolated ledger SQL'],
 ['ellie/queue.mjs','Ellie queue with synthetic handler + real lease SQL'],['identity/queue.mjs','Identity queue + fenced SQL'],
 ['equipment/queue.mjs','Victron queue + scoped SQL'],['schedules/queue.mjs','PAYGo/learning schedules + due-state SQL'],
 ['relay/queue.mjs','Private relay queue + exact-byte HMAC canonical API'],
 ['api/rate-core.cjs','Cross-isolate core and AI rate limits'],['api/rate-routes.cjs','Eleven route limits'],
 ['api/routing.cjs','Production-mode API auth and no background timers'],
];
for(const [file,label] of proofs)run(process.execPath,[path.join(folder,'test',file)],label);
console.log('\nPASS '+proofs.length+'/'+proofs.length+' isolated runtime proof programs');
