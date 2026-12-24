import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const base=process.env.BASE_URL;
assert.equal(new URL(base).hostname,'127.0.0.1');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || undefined});
try{
 const page=await browser.newPage({viewport:{width:360,height:760}});
 page.setDefaultTimeout(10000);
 await page.addInitScript(()=>{
  sessionStorage.setItem('enerlectra.activeOrganizationId','review-fixture');
  localStorage.setItem('sb-stub-project-auth-token',JSON.stringify({
   access_token:'fixture-only',refresh_token:'fixture-only',expires_at:Math.floor(Date.now()/1000)+3000,user:{id:'review-fixture'},
  }));
 });
 const requested=[];let loads=0;
 const candidates=['first','second'].map(eventId=>({eventId,occurredAt:'2026-12-11T00:00:00Z',channel:'GMAIL',excerpt:'Sample '+eventId,attachedAt:null}));
 await page.route('https://stub-project.supabase.co/**',r=>r.abort());
 await page.route('**/api/**',async r=>{
  const req=r.request(),path=new URL(req.url()).pathname;
  assert.equal(req.headers()['x-organization-id'],'review-fixture');
  if(path.endsWith('/sample/evidence-candidates')){loads++;return r.fulfill({json:{candidates}});}
  if(path.endsWith('/sample/evidence-review')){
   requested.push(req.postDataJSON().eventId);
   return r.fulfill({json:{runId:'fixture-run-'+requested.length,duplicate:false}});
  }
  if(path.endsWith('/sample/evidence-history'))return r.fulfill({json:{attachments:[
   {id:'saved',excerpt:'Previously attached',channel:'GMAIL'},
   {id:'verified',excerpt:'Independently checked message',channel:'GMAIL',independentlyVerified:true},
  ],nextOffset:null}});
  throw new Error('Unexpected request: '+path);
 });
 await page.goto(base+'/test/support-evidence-review-local.html');
 await page.getByRole('button',{name:'Find connected evidence'}).click();
 await page.getByRole('combobox',{name:'Connected message',exact:true}).selectOption('first');
 await page.getByRole('button',{name:'Ask Ellie to prepare a proposal'}).click();
 await page.getByText(/^Review requested/).waitFor();
 await page.getByRole('button',{name:'Check attached evidence'}).click();
 await page.getByText('Previously attached · Attached',{exact:true}).waitFor();
 await page.getByText('Independently checked message · Attached · Attachment independently verified',{exact:true}).waitFor();
 assert.equal(await page.getByText(/Attachment independently verified/).count(),1);
 await page.getByRole('button',{name:'Find another message'}).click();
 await page.getByRole('option',{name:/Sample first/}).waitFor({state:'attached'});
 assert.equal(await page.getByRole('option',{name:/Sample first/}).isDisabled(),true);
 assert.equal(await page.getByText(/^Review requested/).count(),1);
 assert.equal(await page.getByText('Previously attached · Attached').count(),1);
 await page.getByRole('combobox',{name:'Connected message',exact:true}).selectOption('second');
 await page.getByRole('button',{name:'Ask Ellie to prepare a proposal'}).click();
 await page.getByRole('button',{name:'Find another message'}).waitFor();
 assert.deepEqual(requested,['first','second']);assert.equal(loads,2);
 console.log('PASS: two Support evidence requests on one page, no repeated message, previous evidence still visible.');
}finally{await browser.close();}
