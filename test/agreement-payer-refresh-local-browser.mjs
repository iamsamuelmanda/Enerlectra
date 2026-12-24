// Run with a local Playwright Chromium install or AGREEMENT_BROWSER_EXECUTABLE.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';

const client=path.resolve('client');
const requireClient=createRequire(path.join(client,'package.json'));
const {createServer}=await import(requireClient.resolve('vite'));
const vite=await createServer({root:client,configFile:path.join(client,'vite.config.ts'),server:{host:'127.0.0.1',port:0},define:{
  'import.meta.env.VITE_SUPABASE_URL':JSON.stringify('https://agreement-fixture.supabase.co'),
  'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('sb_publishable_ci_compile_fixture_only'),
}});
const launchArgs=process.env.AGREEMENT_BROWSER_EXECUTABLE?{executablePath:process.env.AGREEMENT_BROWSER_EXECUTABLE,args:['--no-sandbox']}:{};
let browser,releaseRead;
try{
  await vite.listen();
  const port=vite.httpServer.address().port;
  browser=await chromium.launch(launchArgs);
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.addInitScript(()=>{
    sessionStorage.setItem('enerlectra.activeOrganizationId','local-org');
    localStorage.setItem('sb-agreement-fixture-auth-token',JSON.stringify({access_token:'local-session',refresh_token:'local-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'sample'}}));
  });
  let payer={revision:1,party_id:'old-party',party_label:'Old payer'};
  let unrelatedReads=0,firstReads=0,holds=0;
  let markHeld,markReleased;
  const held=new Promise(resolve=>{markHeld=resolve;});
  const released=new Promise(resolve=>{markReleased=resolve;});
  const delayed=new Promise(resolve=>{releaseRead=resolve;});
  await page.route('https://agreement-fixture.supabase.co/**',r=>r.abort());
  await page.route('**/api/**',async r=>{
    const p=new URL(r.request().url()).pathname,org=r.request().headers()['x-organization-id'];
    const reply=payload=>r.fulfill({json:{organizationId:org,...payload}});
    if(p.endsWith('/parties')) return reply({parties:[{id:'new-party',display_name:'New payer'}]});
    if(p.endsWith('/other-agreement/expected-payer')){
      unrelatedReads++;
      return reply({payer:{revision:1,party_id:'separate-party',party_label:'Separate payer'}});
    }
    if(p.endsWith('/sample-agreement/expected-payer')){
      firstReads++;
      if(org==='other-org')return reply({payer:{revision:1,party_id:'second-org-party',party_label:'Other organisation payer'}});
      const read=payer;
      if(read?.party_id==='new-party'&&holds===0){
        holds++;
        markHeld();
        await delayed;
        try{return await reply({payer:read});}finally{markReleased();}
      }
      return reply({payer:payer?.party_id?payer:null});
    }
    if(p.endsWith('/operating-relationships')&&r.request().method()==='GET')return reply({editable:true,relationships:[{role:'PAYER',current:payer},{role:'SERVICE_CONTACT',current:null},{role:'END_USER',current:null}]});
    if(p.endsWith('/operating-relationships')&&r.request().method()==='POST'){
      const {role,partyId,expectedRevision}=r.request().postDataJSON();
      assert.equal(role,'PAYER');
      assert.equal(expectedRevision,payer.revision);
      payer={revision:payer.revision+1,party_id:partyId,party_label:partyId?'New payer':null};
      return reply({role:'PAYER',current:payer});
    }
    return r.fulfill({status:404,json:{}});
  });
  const wait=(promise,label)=>{
    let timer;
    return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(label)),6000);})]).finally(()=>clearTimeout(timer));
  };
  const panel=page.getByRole('region',{name:'First agreement'});
  const other=page.getByRole('region',{name:'Other agreement'});
  const payerSummary='Expected payer on this agreement';
  const replacement='New payer';
  const missing='No payer confirmed for an active agreement.';
  await page.goto('http://127.0.0.1:'+port+'/test/agreement-payer-refresh.html');
  await panel.getByText(payerSummary,{exact:true}).click();
  await other.getByText(payerSummary,{exact:true}).click();
  await panel.getByText('Old payer',{exact:true}).waitFor();
  await other.getByText('Separate payer',{exact:true}).waitFor();
  await page.getByText('People on this agreement',{exact:true}).click();
  await page.getByLabel('Role to update').selectOption('PAYER');
  await page.getByLabel('Find a person or organisation').fill('New');
  await page.getByRole('button',{name:'Find',exact:true}).click();
  await page.getByRole('option',{name:replacement,exact:true}).waitFor({state:'attached'});
  await page.getByLabel('Person or organisation for payer').selectOption('new-party');
  await page.getByLabel('Confirmation reference').fill('Fixture replacement');
  await page.getByRole('button',{name:'Save relationship'}).click();
  await wait(held,'Replacing the payer did not refresh the open panel');
  await panel.getByText('Checking the agreement…',{exact:true}).waitFor();
  assert.equal(await panel.getByText('Old payer',{exact:true}).count(),0);
  await page.getByLabel('Person or organisation for payer').selectOption('REMOVE');
  await page.getByLabel('Confirmation reference').fill('Fixture removal');
  await page.getByRole('button',{name:'Save relationship'}).click();
  await panel.getByText(missing,{exact:true}).waitFor();
  releaseRead();
  await wait(released,'Stale payer response did not complete');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  assert.equal(await panel.getByText(missing,{exact:true}).count(),1,'Late replacement response must not overwrite the removal');
  await page.getByLabel('Person or organisation for payer').selectOption('new-party');
  await page.getByLabel('Confirmation reference').fill('Fixture add back');
  await page.getByRole('button',{name:'Save relationship'}).click();
  await panel.getByText(replacement,{exact:true}).waitFor();
  // A switch forces a new scope and hides the previous organisation's payer.
  await page.getByRole('button',{name:'Switch organisation'}).click();
  await panel.getByText('Other organisation payer',{exact:true}).waitFor();
  assert.equal(await panel.getByText(replacement,{exact:true}).count(),0);
  assert.equal(firstReads,5);
  assert.equal(holds,1);
  assert.equal(unrelatedReads,2,'Other agreement should not re-request on a payer save');
  console.log('PASS: payer replacement and removal refresh the open view, delayed reads cannot restore stale data, and organization and agreement scope remain isolated.');
}finally{releaseRead?.();await browser?.close();await vite.close();}
