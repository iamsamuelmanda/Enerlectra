import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {ORGANIZATION_CAPABILITY_KEYS} from '../../server/src/services/organizationCapabilityRegistry.ts';

const directory=path.resolve(process.argv[2]||'client/dist');
const html=await readFile(path.join(directory,'index.html'),'utf8');
if(!/<script[^>]+src=["'][^"']+\.js["']/.test(html))throw new Error('Frontend HTML has no application script');
async function scripts(directory){
  const files=await readdir(directory,{withFileTypes:true});
  const groups=await Promise.all(files.map(async file=>file.isDirectory()?scripts(path.join(directory,file.name)):file.name.endsWith('.js')?[await readFile(path.join(directory,file.name),'utf8')]:[]));
  return groups.flat();
}
const bundles=await scripts(directory),code=bundles.join('\n');
const required=['Switch on the work your team does.',...ORGANIZATION_CAPABILITY_KEYS];
const missing=required.filter(marker=>!code.includes(marker));
if(missing.length)throw new Error('Frontend omitted required workspace code: '+missing.join(', ')+'. Check the build-time browser configuration.');
console.log('[frontend-workspace] PASS: production scripts contain Settings activation and all '+ORGANIZATION_CAPABILITY_KEYS.length+' native work areas.');
