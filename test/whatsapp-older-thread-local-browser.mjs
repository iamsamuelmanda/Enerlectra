import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const client=resolve('client'), cacheDir=await mkdtemp(join(tmpdir(),'whatsapp-older-thread-'));
const {createServer}=await import(join(client,'node_modules/vite/dist/node/index.js'));
const host='https://older-thread-fixture.supabase.co';
const org='10000000-0000-4000-a000-000000000001', connection='10000000-0000-4000-a000-000000000002';
const otherConnection='10000000-0000-4000-a000-000000000003';
const older='10000000-0000-4000-a000-000000000004', unreadable='10000000-0000-4000-a000-000000000005';
const before='fixture-cursor';
const scoped=(id,name,status='VERIFIED')=>({id,connection_id:connection,display_name:name,channel:'WHATSAPP',external_contact_id:'wa:260911100000',verification_status:status});
const valid=scoped(older,'Older verified contact');
const unverified=scoped(unreadable,'Older unverified contact','UNMATCHED');
const listed=Array.from({length:100},(_,i)=>scoped('10000000-0000-4000-a000-'+String(100+i).padStart(12,'0'),'Directory contact '+i));
const msg=(contact, text, selected=connection)=>({ id:contact.id, contact_id:contact.id, connection_id:selected, channel:'WHATSAPP',
  direction:'INBOUND', delivery_status:'RECEIVED', message_type:'text', text_body:text, occurred_at:new Date().toISOString(), contact });
process.chdir(client);
const vite=await createServer({root:client,cacheDir,configFile:join(client,'vite.config.ts'),server:{host:'127.0.0.1',port:0},define:{
  'import.meta.env.VITE_SUPABASE_URL':JSON.stringify(host),
  'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':JSON.stringify('sb_publishable_ci_compile_fixture_only'),
}});
let browser;
try{
  await vite.listen();
  browser=await chromium.launch({headless:true,executablePath:process.env.WHATSAPP_CHROMIUM,args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:360,height:800}});
  page.setDefaultTimeout(8000);
  await page.addInitScript(()=>{
    localStorage.setItem('sb-older-thread-fixture-auth-token',JSON.stringify({
      access_token:'fixture-token',refresh_token:'fixture-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,
      user:{id:'fixture-user',email:'fixture@example.test',aud:'authenticated'},
    }));
  });
  await page.route(host+'/**',route=>route.abort());
  const exact=[], sends=[];
  await page.route('**/api/**',route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    const permissions=['communication.read','communication.send'];
    const send=json=>route.fulfill({json});
    if(path==='/api/onboarding/organizations')return send({organizations:[{id:org,name:'Fixture',roles:['MEMBER']}]});
    if(path==='/api/organization/context')return send({organizationId:org,canManage:false,permissions,operatingContext:{capabilities:[]}});
    if(path==='/api/workspace/capabilities')return send({organizationId:org,capabilities:[{key:'whatsapp.inbox',providerKey:'WHATSAPP_BUSINESS',
      connectionId:connection,connectionName:'Fixture number',canReply:true,resourceKeys:['whatsapp_messages']}],registry:{entries:[]}});
    if(!path.startsWith('/api/communications/'))return send({});
    assert.equal(req.headers()['x-organization-id'],org);
    if(path==='/api/communications/whatsapp/send'){
      sends.push(req.postDataJSON());
      return send({message:{delivery_status:'SENT'}});
    }
    assert.equal(url.searchParams.get('connectionId'),connection);
    assert.equal(url.searchParams.get('channel'),'WHATSAPP');
    const id=url.searchParams.get('contactId');
    if(path==='/api/communications/contacts'){
      if(id)exact.push(id);
      return send({contacts:id ? [id===older?valid:unverified]:listed});
    }
    if(id) return send({messages:[msg(id===older?valid:unverified,'Selected thread history')],nextBefore:null});
    return url.searchParams.get('before')===before
      ? send({messages:[msg(valid,'Older thread found on page two'),msg(unverified,'Visible but not verified'),
        msg(scoped(otherConnection,'Foreign-connection contact'),'Not in this inbox',otherConnection)],nextBefore:null})
      : send({messages:[msg(listed[0],'Newest thread')],nextBefore:before});
  });
  const base='http://127.0.0.1:'+vite.httpServer.address().port;
  await page.goto(base+'/workspace/messages/whatsapp.inbox?connection='+connection);
  await page.getByRole('button',{name:'Load earlier activity'}).click();
  await page.getByText('Older thread found on page two',{exact:true}).waitFor();
  const conversation=page.getByRole('combobox',{name:'Conversation'});
  await conversation.selectOption(older);
  await page.getByText('Selected thread history',{exact:true}).waitFor();
  await page.getByRole('textbox',{name:'Message',exact:true}).fill('Fixture reply only');
  await page.getByRole('button',{name:'Send WhatsApp message'}).click();
  await page.getByText(/Sent to WhatsApp/).waitFor();
  assert.deepEqual(sends.map(({contactId,textBody})=>({contactId,textBody})),[{contactId:older,textBody:'Fixture reply only'}]);
  await conversation.selectOption(unreadable);
  await page.getByText('A free-form reply needs a confirmed contact and a recent incoming message.').waitFor();
  assert.equal(await page.getByRole('button',{name:'Send WhatsApp message'}).count(),0);
  await conversation.selectOption('');
  await page.getByText('Newest thread',{exact:true}).waitFor();
  await conversation.selectOption(older); // Still selectable without reloading page two.
  await page.getByRole('textbox',{name:'Message',exact:true}).waitFor();
  assert.equal(await page.locator('option',{hasText:'Foreign-connection contact'}).count(),0);
  assert.deepEqual(exact,[older,unreadable,older]);
  console.log('PASS recent directory + visible older thread, exact contact check, persistent choice, scoped mocked reply only.');
}finally{
  await browser?.close();
  await vite.close();
  await rm(cacheDir,{recursive:true,force:true});
}
