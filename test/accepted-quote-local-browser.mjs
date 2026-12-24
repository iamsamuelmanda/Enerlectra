import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';

// Deliberately a local, mocked browser rehearsal, not a signed-in gate.
const browserTools=process.env.QUOTE_BROWSER_TOOLS_DIR;
assert.ok(browserTools&&isAbsolute(browserTools),'Set QUOTE_BROWSER_TOOLS_DIR to an isolated tool install');
const toolRequire=createRequire(join(browserTools,'package.json'));
const pkg=toolRequire('@sparticuz/chromium');
const chromium=pkg.default??pkg;
const {chromium:playwright}=toolRequire('playwright-core');
const cwd=process.cwd(), client=join(cwd,'client');
const {createServer}=await import(pathToFileURL(join(client,'node_modules/vite/dist/node/index.js')));
const vite=await createServer({root:client,configFile:join(client,'vite.config.ts'),server:{host:'127.0.0.1',port:0},define:{
  'import.meta.env.VITE_SUPABASE_URL':JSON.stringify('https://ci-placeholder.supabase.co'),
  'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('sb_publishable_ci_compile_fixture_only'),
}});
let browser;
try{
 await vite.listen();
 browser=await playwright.launch({executablePath:await chromium.executablePath(),headless:true,args:chromium.args});
 const page=await browser.newPage();
 await page.addInitScript(()=>{
   const session={access_token:'local-test',refresh_token:'local-refresh',expiry:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'local-user'}};
   window.localStorage.setItem('sb-ci-placeholder-auth-token',JSON.stringify(session));
 });
 await page.route('https://ci-placeholder.supabase.co/**',route=>route.abort());
 const quote=JSON.parse(readFileSync('docs/examples/accepted-quote-handoff.v1.json','utf8'));
 const row={id:'local-record',title:'Fixture installation',status:'OPEN',details:{steps:[]},customer_id:'local-customer',site_id:'local-site',created_at:'2026-11-09T00:00:00Z',updated_at:'2026-11-09T00:00:00Z'};
 const linked={quote,digest:'a'.repeat(64),linkedAt:'2026-11-10T00:00:00Z',agreementId:null};
 let reads=0,pageTwo=0,saves=0, releaseRefresh, notifyRefresh;
 const refreshArrived=new Promise(resolve=>{notifyRefresh=resolve;});
 await page.route('**/api/**',async route=>{
   const u=new URL(route.request().url());
   const p=u.pathname,method=route.request().method();
   const json=x=>route.fulfill({json:x});
   if(method==='POST'&&p.endsWith('/accepted-quotes')){
     saves++;
     assert.equal(route.request().postDataJSON().confirmed,true);
     row.details.acceptedQuoteHandoff=[linked];
     return json({snapshot:linked,duplicate:false});
   }
   if(p.endsWith('/accepted-quote-agreements')){
     const offset=u.searchParams.get('offset');
     if(offset==='0')return json({agreements:[{id:'recent',title:'Recent agreement',history:[linked]}],nextOffset:50});
     assert.equal(offset,'50');pageTwo++;
     return json({agreements:[{id:'older',title:'Older matching agreement',history:[linked]}],nextOffset:null});
   }
   if(p.endsWith('/INSTALLATION/records')){
     reads++;
     if(reads===2)await new Promise(resolve=>{releaseRefresh=resolve;notifyRefresh();});
     return json({records:[row],total:1,actorId:'local-user'});
   }
   if(p.endsWith('/steps'))return json({steps:[]});
   return json({events:[]});
 });
 const port=vite.httpServer.address().port;
 await page.goto('http://127.0.0.1:'+port+'/test/accepted-quote-local.html');
 const details=page.locator('details').filter({has:page.locator('summary',{hasText:'Accepted quote'})});
 await details.locator('summary').click();
 await page.getByRole('button',{name:'Find quotes on matching agreements'}).click();
 await page.getByRole('button',{name:'Show more matching agreements'}).click();
 await page.locator('option',{hasText:'Older matching agreement'}).waitFor({state:'attached'});
 assert.equal(pageTwo,1);
 await page.getByLabel('Accepted quote export (JSON)').setInputFiles({name:'sample.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(quote))});
 await page.getByRole('checkbox',{name:/I checked the acceptance reference/}).check();
 await page.getByRole('button',{name:'Link this revision'}).click();
 await refreshArrived;
 await page.getByText('Accepted quote linked. No equipment or record status was changed.').waitFor();
 assert.ok(await details.evaluate(el=>el.open));
 const refreshResponse=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/INSTALLATION/records'));
 releaseRefresh();
 await refreshResponse;
 await page.getByRole('list',{name:'Linked quote revisions'}).waitFor();
 assert.ok(await details.evaluate(el=>el.open));
 await page.getByText('Accepted quote linked. No equipment or record status was changed.').waitFor();
 assert.equal(saves,1);
 console.log('PASS: actual native screen selects older agreements and retains save confirmation before and after reload.');
}catch(e){console.error(e.message);process.exitCode=1;}
finally{await browser?.close();await vite.close();}
