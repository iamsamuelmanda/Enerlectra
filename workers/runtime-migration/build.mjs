import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const folder=fileURLToPath(new URL('.',import.meta.url));
const root=path.resolve(folder,'../..');
mkdirSync(path.join(folder,'dist'),{recursive:true});
const esbuild=process.env.ENERLECTRA_ESBUILD||path.join(root,'node_modules/.bin/esbuild');
for(const name of ['api','integration-events','gmail','identity','equipment','agent','payment','relay','database-schedule']){
 execFileSync(esbuild,[path.join(folder,name+'.ts'),'--bundle','--platform=node','--format=esm','--external:cloudflare:*',
 '--banner:js=import {createRequire as __workerRequire} from "node:module"; const require = __workerRequire(import.meta.url);',
 '--outfile='+path.join(folder,'dist',name+'.mjs')],{cwd:root,stdio:'inherit'});
}
