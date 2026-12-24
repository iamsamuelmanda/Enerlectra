#!/usr/bin/env node
// Real browser UI with deterministic isolated API fixtures. No provider or production requests.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4179';
const supabase = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(supabase).hostname.split('.')[0] + '-auth-token';
const org = { id: 'f659a22b-08c1-4ab5-927a-4ac56568786a', name: 'Sample Energy', roles: ['MEMBER'] };
const connectionId = '973869ad-46e5-41f7-b14e-550f18008b50';
const contactId = '7a44cf17-9b42-4369-9b29-554e984d49c7';
const gmailMessageId='501b2871-4b19-4980-a286-90616457c211';
const gmailCaseId='322a0ea1-4215-461c-ba91-fd3bb87dcc5d';
const routingBindingId='c3af09fa-2fb2-4410-bcef-7f9e8e862ed9';
const laterReply='c3af09fa-2fb2-4410-bcef-7f9e8e862eda';
const gmailLinkId='5398e48b-2b8e-49ab-b819-793ef292fcab';
const otherId = 'e733a01d-7c36-4528-9442-2fa7d7ba6110';
const user = { id: '79386309-8b53-4718-a16d-56159c57d568', aud: 'authenticated', role: 'authenticated', email: 'fixture@example.com', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
const session = { access_token: 'qa-access-token', token_type: 'bearer', expires_at: Math.floor(Date.now()/1000)+3600, refresh_token: 'qa-refresh-token', user };
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });

async function run(mode) {
  let routing=false, routingWrites=0, routingReadFailure=mode==='gmail-admin';
  const gmailPartial=mode==='gmail-partial';
  const gmailAdmin=mode==='gmail-admin'||gmailPartial;
  const gmailSaved=mode==='gmail-saved';
  const gmail=mode==='gmail'||gmailAdmin||gmailSaved;
  const permissions = ['organization.read', 'customer.read', ...(mode === 'denied' ? [] : ['communication.read']), ...(mode === 'reply' ? ['communication.send'] : []), ...(mode === 'relationships' ? ['relationship.read','relationship.write'] : []), ...(mode === 'identity' ? ['customer.write'] : []), ...(gmail?['recommendation.read','communication.send']:[]), ...(gmailAdmin?['organization.manage','customer.write']:[])];
  const contact = { id: contactId, connection_id: connectionId, external_contact_id: 'wa:11111111111', display_name: 'Sample Customer', verification_status: 'VERIFIED' };
  const unused = {...contact, id:otherId, display_name: 'Other Customer'};
  const available = !['denied','unready'].includes(mode);
  const source = { key: gmail?'google.gmail':'whatsapp.inbox', label: gmail?'Gmail inbox':'WhatsApp inbox', providerKey: gmail?'GOOGLE_WORKSPACE':'WHATSAPP_BUSINESS', connectionId,
    connectionName:'Service number', rendererKey:'connected-records', resourceKeys:[gmail?'gmail_messages':'whatsapp_messages'], access:'READ',
    ...(gmailSaved ? {savedOnly:true} : {}), canReply: mode === 'reply', requiredPermission:'communication.read', lastSyncAt: new Date().toISOString() };
  const native = [{ key: 'CUSTOMER_SUPPORT', kind:'NATIVE', label:'Customer support', enabled:true, authorized:true, readiness:'AVAILABLE' },
    { key: 'WARRANTY', kind:'NATIVE', label:'Warranty', enabled:true, authorized:false, readiness:'AVAILABLE' }];
  const state = { fail: mode === 'retry', outbound: [], sent: [], reads: 0, reviews: 0, recentInbound: mode!=='reply', inboundReads: 0, providerCalls: 0, syncCalls:0, accepted: new Set() };
  let releaseRefresh;
  let startRefresh;
  const refreshStarted=new Promise(resolve=>{startRefresh=resolve;});
  const refreshRelease=new Promise(resolve=>{releaseRefresh=resolve;});
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors=[];
  page.on('pageerror', error => errors.push(error.message));
  await context.addInitScript(({storageKey,session,organizationId})=>{
    localStorage.setItem(storageKey, JSON.stringify(session));
    sessionStorage.setItem('enerlectra.activeOrganizationId', organizationId);
  }, {storageKey,session,organizationId:org.id});
  await context.route('**/*', async route=>{
    const url = new URL(route.request().url());
    if (url.origin!==origin && !url.pathname.startsWith('/auth/v1/')) return route.abort();
    if (url.pathname.startsWith('/auth/v1/')) return route.fulfill({json:user});
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path=url.pathname.slice(4);
    if (path==='/onboarding/organizations') return route.fulfill({json:{organizations:[org]}});
    assert.equal(route.request().headers()['x-organization-id'],org.id);
    if (path==='/organization/context') return route.fulfill({json:{organizationId:org.id,permissions,canManage:gmailAdmin,capabilityActivation:[],operatingContext:{profileName:'Sample operations',capabilities:['CUSTOMER_SUPPORT'],capabilityConfiguration:{},capabilityStatuses:{CUSTOMER_SUPPORT:'ENABLED'},policies:{}}}});
    if (path==='/workspace/capabilities') {
      const degraded=gmailPartial&&state.syncCalls>0;
      if(degraded){startRefresh();await refreshRelease;}
      const show=available&&!degraded;
      return route.fulfill({json:{organizationId:org.id,capabilities:show?[source]:[],registry:{entries:[...native,...(available?[{...source,kind:'CONNECTED',enabled:true,authorized:true,readiness:show&&!gmailSaved?'AVAILABLE':'PARTIAL'}]:[])],connectionsVisible:true,connections:[{connectionId,providerKey:source.providerKey,connectorKey:source.providerKey,readiness:show?'AVAILABLE':'PARTIAL'}]}}});
    }
    if (gmail && path==='/integrations/connections/'+connectionId+'/sync') {
      assert.ok(gmailAdmin);assert.equal(route.request().method(),'POST');
      state.syncCalls++;
      return route.fulfill({json:{status:gmailPartial?'PARTIAL':'SUCCEEDED',recordsSeen:1,pages:1}});
    }
    if (!gmail && available && path==='/communications/conversations') {
      ++state.reads;
      if(state.fail)return route.fulfill({status:500,json:{error:'Message history unavailable'}});
      const at=new Date(Date.now()-(state.recentInbound?0:25*3600000)).toISOString();
      return route.fulfill({json:{syncWarnings:[],
        conversations:[{key:'customer:'+contactId,kind:'CUSTOMER',name:'Sample Customer',phone:'+11111111111',customerId:contactId,contactId,channels:['WHATSAPP'],replyContacts:{WHATSAPP:contactId},
          last:{text:'My sample inverter has stopped.',direction:'INBOUND',channel:'WHATSAPP',status:'RECEIVED',at},needsReply:true}],
        newContacts:mode==='identity'?[{key:'contact:'+otherId,kind:'NEW_CONTACT',name:'New contact',phone:'+22222222222',customerId:null,contactId:otherId,channels:['WHATSAPP'],replyContacts:{WHATSAPP:otherId},
          last:{text:'Is this the solar company?',direction:'INBOUND',channel:'WHATSAPP',status:'RECEIVED',at},needsReply:true}]:[]}});
    }
    if (!gmail && path==='/communications/messages' && (url.searchParams.has('customerId')||url.searchParams.has('contactId'))) {
      ++state.reads;
      const inboundAt=new Date(Date.now()-(state.recentInbound?0:25*3600000)).toISOString();
      const who=url.searchParams.get('customerId')||url.searchParams.get('contactId');
      const text=who===otherId?'Is this the solar company?':'My sample inverter has stopped.';
      return route.fulfill({json:{nextBefore:null,messages:[...state.outbound.map((t,i)=>({id:'out'+i,channel:'WHATSAPP',direction:'OUTBOUND',text_body:t,delivery_status:'SENT',occurred_at:new Date().toISOString()})).reverse(),
        {id:'msg1',channel:'WHATSAPP',direction:'INBOUND',text_body:text,delivery_status:'RECEIVED',occurred_at:inboundAt}]}});
    }
    if (path==='/communications/contacts') {
      assert.equal(url.searchParams.get('channel'),gmail?'EMAIL':'WHATSAPP');
      assert.equal(url.searchParams.get('connectionId'), connectionId);
      if(url.searchParams.get('status')==='REVIEW'){state.reviews++;return route.fulfill({json:{contacts:[{...unused,channel:gmail?'EMAIL':'WHATSAPP',display_name:'Unmatched QA contact',external_contact_id:gmail?'email:qa@example.invalid':unused.external_contact_id}]}});}
      return route.fulfill({json:{contacts:[contact,unused].filter(item=>!url.searchParams.has('contactId')||item.id===url.searchParams.get('contactId')).map(item=>({...item,channel:'WHATSAPP'}))}});
    }
    if(gmail && path==='/communications/support-routing/cues') {
      assert.equal(url.searchParams.get('connectionId'),connectionId);
      assert.equal(route.request().method(),'GET');
      return route.fulfill({json:{organizationId:org.id,cues:routing?[{connectionId,bindingId:routingBindingId,messageId:laterReply,caseId:gmailCaseId,title:'Gmail repair case',occurredAt:'2026-12-10T10:00:00Z'}]:[]}});
    }
    if(gmail && path.startsWith('/communications/messages/'+gmailMessageId+'/support-routing')) {
      if(route.request().method()==='GET'&&routingReadFailure)return route.fulfill({status:503,json:{error:'Fixture outage'}});
      if(route.request().method()==='POST'){
       assert.ok(gmailAdmin);
       routingWrites++;
       if(path.endsWith('/revoke')){assert.deepEqual(route.request().postDataJSON(),{bindingId:routingBindingId});routing=false;}
       else {assert.deepEqual(route.request().postDataJSON(),{caseId:gmailCaseId,confirm:true});routing=true;}
      }
      return route.fulfill({json:{organizationId:org.id,messageId:gmailMessageId,canConfirm:mode==='gmail-admin',binding:routing?{bindingId:routingBindingId,caseId:gmailCaseId}:null,cues:[]}});
    }
    if (gmail && path==='/communications/messages/'+gmailMessageId+'/support-links') return route.fulfill({json:{organizationId:org.id,messageId:gmailMessageId,canAttach:false,links:[{evidenceLinkId:gmailLinkId,caseId:gmailCaseId,title:'Gmail repair case',status:'OPEN',occurredAt:'2026-12-10T10:00:00Z'}]}});
    if (gmail && path==='/resources/customers/'+contactId+'/overview') return route.fulfill({json:{organizationId:org.id,customer:{id:contactId},operations:[{id:gmailCaseId,source:'CUSTOMER_SUPPORT',title:'Gmail repair case',status:'OPEN',occurredAt:'2026-12-10T10:00:00Z',dueAt:null}]}});
    if (path==='/communications/messages') {
      ++state.reads;
      assert.equal(url.searchParams.get('channel'),gmail?'EMAIL':'WHATSAPP');
      assert.equal(url.searchParams.get('connectionId'), connectionId);
      if(gmail) {
        const message={id:gmailMessageId,connection_id:connectionId,contact_id:contactId,contact:{...contact,channel:'EMAIL',customer_id:contactId},channel:'EMAIL',direction:'INBOUND',message_type:'email',occurred_at:new Date().toISOString(),delivery_status:'RECEIVED',text_body:'Email sample: the inverter fan has stopped.\n- First check: fuse\n- Second check: fan',
          content:{subject:'Repair request for old inverter',from:'Sample Customer <field@example.invalid>',to:'Support <support@example.invalid>',cc:'Ops <ops@example.invalid>',attachments:[{filename:'inverter-report.pdf'},{filename:''}] }};
        return route.fulfill({json:{messages:[message,{...message,id:'1caafe2f-2933-4baf-80a6-f770a8562772',contact:{...message.contact,customer_id:null},content:{subject:'A different repair request',from:'Sample Customer <different@example.invalid>',to:'Warranty <warranty@example.invalid>'}},{...message,channel:'WHATSAPP',content:{subject:'Wrong channel fixture'}},{...message,connection_id:otherId,content:{subject:'Wrong connection fixture'}}],nextBefore:null}});
      }
      if(state.fail)return route.fulfill({status:500,json:{error:'Message history unavailable'}});
      const filter=url.searchParams.get('contactId');
      const inbound = url.searchParams.get('direction')==='INBOUND';
      if (inbound) { assert.equal(url.searchParams.get('limit'),'1'); state.inboundReads++; }
      const direction = mode==='reply' && filter && !inbound ? 'OUTBOUND' : 'INBOUND';
      return route.fulfill({json:{nextBefore:null,messages:filter===otherId?[]:[{id:'msg1',connection_id:connectionId,contact_id:contact.id,contact:{...contact,channel:'WHATSAPP'},channel:'WHATSAPP',direction,message_type:'text',occurred_at:new Date(Date.now()-(inbound&&!state.recentInbound?25*3600000:0)).toISOString(),delivery_status:'RECEIVED',text_body:'My sample inverter has stopped.'}]}});
    }
    if (path==='/communications/whatsapp/send') {
      const body=route.request().postDataJSON();
      assert.equal(mode,'reply');
      assert.equal(body.contactId,contactId);
      assert.equal(body.textBody,'Synthetic QA reply');
      assert.match(body.idempotencyKey,/^inbox:[\da-f-]{36}$/);
      state.sent.push(body);
      if (state.accepted.has(body.idempotencyKey)) { state.outbound.push(body.textBody); return route.fulfill({json:{message:{delivery_status:'SENT'},alreadySubmitted:true}}); }
      state.providerCalls++;
      if(state.sent.length===1) {
        state.accepted.add(body.idempotencyKey);
        return route.fulfill({status:502,json:{error:'No confirmation from Meta',code:'WHATSAPP_META_SEND_OUTCOME_UNKNOWN',confirmedNotSent:false}});
      }
      if(state.sent.length===3) return route.fulfill({status:502,json:{error:'Meta rejected this reply',code:'WHATSAPP_META_ERROR',confirmedNotSent:true}});
      state.outbound.push(body.textBody);
      return route.fulfill({json:{message:{delivery_status:'SENT'}}});
    }
    return route.fulfill({json:{organizationId:org.id,items:[],records:[],parties:[],customers:[],engagements:[]}});
  });
  try {
    await page.goto(origin + '/workspace');
    await page.getByRole('button',{name:'Customer support',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Warranty',exact:true}).count(),0);
    if (gmail) {
      const connectedTools=page.getByRole('region',{name:'Tools'});
      if (gmailSaved) await connectedTools.getByText('Saved messages available. Latest sync incomplete.',{exact:true}).waitFor();
      await connectedTools.getByRole('button',{name:/^Gmail(?: ·|$)/}).click();
      await page.waitForURL('**/workspace/messages/google.gmail?connection='+connectionId);
      await page.getByRole('heading',{name:'Gmail',exact:true}).waitFor();
      if (gmailSaved) await page.getByText('Showing saved Gmail messages. The latest sync didn’t finish.',{exact:true}).waitFor();
      await page.getByText('Repair request for old inverter',{exact:true}).click();
      const first=page.locator('details.gmail-row').filter({hasText:'Repair request for old inverter'});
      const body=first.locator('.gmail-message-body');
      await body.waitFor();
      assert.equal(await body.textContent(),'Email sample: the inverter fan has stopped.\n- First check: fuse\n- Second check: fan');
      assert.equal(await body.evaluate(node=>getComputedStyle(node).whiteSpace),'pre-wrap');
      for(const header of ['From: Sample Customer <field@example.invalid>','To: Support <support@example.invalid>','Cc: Ops <ops@example.invalid>','Attachments: inverter-report.pdf']) {
        await first.getByText(header,{exact:true}).waitFor();
      }
      const second=page.locator('details.gmail-row').filter({hasText:'A different repair request'});
      await second.getByText('A different repair request',{exact:true}).click();
      await second.getByText('From: Sample Customer <different@example.invalid>',{exact:true}).waitFor();
      await second.getByText('To: Warranty <warranty@example.invalid>',{exact:true}).waitFor();
      assert.equal(await second.getByText('Attachments: inverter-report.pdf',{exact:true}).count(),0);
      assert.equal(await page.getByText(/Wrong (channel|connection) fixture/).count(),0);
      assert.equal(await page.getByRole('button',{name:/Send WhatsApp message/}).count(),0);
      const sync=page.getByRole('button',{name:'Sync now'});
      assert.equal(await sync.count(),0);
      assert.equal(state.syncCalls,0);
      assert.equal(await page.getByRole('heading',{name:'WhatsApp',exact:true}).count(),0);
      await page.getByRole('button',{name:'Find Support cases'}).click();
      assert.equal(await page.getByRole('link',{name:'Open linked case: Gmail repair case'}).getAttribute('href'),'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+gmailCaseId);
      assert.equal(await page.getByRole('link',{name:'Ask Ellie about linked cases'}).getAttribute('href'),'/workspace/ellie?messageId='+gmailMessageId);
      const cues=page.getByRole('region',{name:'New replies for your cases'});
      assert.equal(await cues.count(),0);
      assert.equal(routingWrites,0);
      if(mode==='gmail-admin'){
       const retryRouting=page.getByRole('button',{name:'Try routing check again'});
       await retryRouting.waitFor();routingReadFailure=false;await retryRouting.click();
       await page.getByRole('button',{name:'Route future replies to this case'}).click();
       await page.getByRole('button',{name:'Stop routing future replies'}).waitFor();
       assert.equal(routing,true);
       await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
       assert.equal(await cues.getByRole('link',{name:'Gmail repair case'}).getAttribute('href'),'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+gmailCaseId);
       await page.getByRole('button',{name:'Stop routing future replies'}).click();
       await page.getByRole('button',{name:'Route future replies to this case'}).waitFor();
       assert.equal(routing,false);assert.equal(routingWrites,2);
       await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
       await cues.waitFor({state:'hidden'});
      }else{
       assert.equal(await page.getByRole('button',{name:'Route future replies to this case'}).count(),0);
      }
      if(gmailAdmin){
        const review=page.getByText('Link contacts to customers',{exact:true});
        await review.waitFor();
        assert.equal(await page.getByRole('heading',{name:'Unmatched contacts'}).count(),0,'the inbox is not blocked by identity review');
        await review.click();
        await page.getByRole('heading',{name:'Unmatched contacts'}).waitFor();
        await page.getByText('Unmatched QA contact',{exact:true}).waitFor();
        await page.getByRole('searchbox',{name:'Find a contact'}).fill('nothing');
        await page.getByText('No contacts match this search.').waitFor();
        await page.getByRole('searchbox',{name:'Find a contact'}).fill('qa');
        await page.getByRole('button',{name:'Choose customer',exact:true}).click();
        await page.getByRole('button',{name:'Find customer',exact:true}).waitFor();
        assert.equal(await page.getByRole('button',{name:'Link to customer',exact:true}).isEnabled(),false);
        await page.getByRole('button',{name:'Cancel',exact:true}).click();
        await review.click();
      }
      const preSearchReads=state.reads;
      await page.getByRole('textbox',{name:'Search email'}).fill('unrelated');
      await page.getByText('No email matches that search.').waitFor();
      assert.equal(state.reads,preSearchReads);
      if(gmailAdmin) {
        if(gmailPartial){
          await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+61_000;window.dispatchEvent(new Event('focus'));});
          await refreshStarted;
          const warning=page.getByRole('status').filter({hasText:'some messages still need to be matched to the right contacts.'});
          await warning.waitFor();
          await page.getByRole('heading',{name:'Gmail',exact:true}).waitFor();
          assert.equal(await page.getByText('Checking your connected message sources…').count(),0);
          releaseRefresh();
          await page.getByRole('heading',{name:'This message source isn’t available here'}).waitFor();
          assert.equal(await warning.isVisible(),true);
          assert.equal(await page.getByRole('heading',{name:'Gmail',exact:true}).count(),0);
        } else {
          await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/communications/messages' && response.ok()),page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+61_000;window.dispatchEvent(new Event('focus'));})]);
          assert.ok(state.reads>preSearchReads);
        }
        assert.equal(state.syncCalls,1);
      }
    } else if (mode==='relationships') {
      await page.getByRole('button',{name:/^Messages/}).click();
      await page.getByRole('link',{name:'Call and meeting notes'}).click();
      await page.getByRole('heading',{name:'Call and meeting notes'}).waitFor();
      await page.getByRole('heading',{name:'Record an interaction'}).waitFor();
      assert.equal(await page.getByRole('heading',{name:'WhatsApp',exact:true}).count(),0);
      // The notes page reads no messages, and leaving Messages stops its live refresh.
      const readsOnNotes=state.reads;
      await page.waitForTimeout(9000);
      assert.equal(state.reads,readsOnNotes);
    } else if (mode==='denied') {
      assert.equal(await page.getByRole('button',{name:/^Messages/}).count(),0);
      await page.goto(origin+'/workspace/messages/whatsapp.inbox?connection='+connectionId);
      await page.getByText('Your role doesn’t include access to messages.',{exact:false}).waitFor();
      assert.equal(state.reads,0);
    } else {
      if (mode==='unready') {
        assert.equal(await page.getByRole('button',{name:/^Messages/}).count(),0);
        await page.goto(origin+'/workspace/messages');
        await page.getByRole('heading',{name:'Messages aren’t ready yet'}).waitFor();
        assert.equal(await page.getByRole('link',{name:/WhatsApp Business/}).count(),0);
        assert.equal(state.reads,0);
      } else {
        await page.getByRole('button',{name:/^Messages/}).click();
        await page.waitForURL('**/workspace/messages');
        await page.getByRole('link',{name:/WhatsApp Business/}).click();
        // WhatsApp Business opens the same chat screen, filtered to WhatsApp: list, chat, reply.
        const list=page.getByRole('region',{name:'WhatsApp Business'});
        if(mode==='retry'){
          await page.getByRole('alert').filter({hasText:'Could not load your conversations.'}).waitFor();
          state.fail=false;
          // The list heals itself on its next refresh; "Try again" only makes it sooner.
          await page.getByRole('button',{name:'Try again'}).click({timeout:3000}).catch(()=>undefined);
        }
        await list.getByRole('button',{name:/Sample Customer/}).waitFor();
        assert.equal(await page.getByRole('button',{name:/Check for new messages/}).count(),0,'No refresh button');
        assert.equal(await page.getByRole('heading',{name:'Unmatched contacts'}).count(),0);
        assert.equal(state.reviews,0);
        if(mode==='identity'){
          // New people sit in the same list, marked New; inside their chat staff say who they are.
          await list.getByRole('button',{name:/\+22222222222/}).getByText('New',{exact:true}).waitFor();
          await list.getByRole('button',{name:/\+22222222222/}).click();
          const stranger=page.getByRole('region',{name:'Conversation with +22222222222'});
          await stranger.getByText('Is this the solar company?').waitFor();
          await stranger.getByText('Who is this?').waitFor();
          await stranger.getByRole('button',{name:'In your records'}).waitFor();
          await stranger.getByRole('button',{name:'Not business'}).waitFor();
          await stranger.getByRole('button',{name:'Back to conversations'}).click();
        }
        await list.getByRole('button',{name:/Sample Customer/}).click();
        const chat=page.getByRole('region',{name:'Conversation with Sample Customer'});
        await chat.getByText('My sample inverter has stopped.').waitFor();
        if(mode==='reply'){
          await chat.getByText('WhatsApp lets you reply for 24 hours after their last message.',{exact:false}).waitFor();
          assert.equal(await chat.getByRole('button',{name:'Send'}).count(),0);
          // They write again: the chat notices on its own and the reply box opens.
          state.recentInbound=true;
          const composer=chat.getByLabel('Message by WhatsApp');
          await composer.waitFor({timeout:20000});
          const send=chat.getByRole('button',{name:'Send'});
          await composer.fill('Synthetic QA reply');
          await send.click();
          await chat.getByText('No confirmation from Meta',{exact:false}).waitFor();
          assert.equal(await composer.inputValue(),'Synthetic QA reply');
          // Unknown outcome: the retry reuses the same key, so it can't go out twice.
          await send.click();
          await chat.locator('.inbox-messages').getByText('Synthetic QA reply').first().waitFor();
          for(let i=0;i<50&&(await composer.inputValue())!=='';i++) await page.waitForTimeout(100);
          assert.equal(await composer.inputValue(),'');
          assert.equal(state.providerCalls,1);
          await composer.fill('Synthetic QA reply');
          await send.click();
          await chat.getByText('Meta rejected this reply',{exact:false}).waitFor();
          assert.equal(await composer.inputValue(),'Synthetic QA reply');
          await send.click();
          for(let i=0;i<50&&(await composer.inputValue())!=='';i++) await page.waitForTimeout(100);
          assert.equal(await composer.inputValue(),'');
          assert.equal(state.sent.length,4);
          assert.equal(state.providerCalls,3);
          assert.equal(state.sent[0].idempotencyKey,state.sent[1].idempotencyKey);
          assert.notEqual(state.sent[1].idempotencyKey,state.sent[2].idempotencyKey);
          assert.notEqual(state.sent[2].idempotencyKey,state.sent[3].idempotencyKey);
        } else {
          assert.equal(await chat.getByRole('button',{name:'Send'}).count(),0);
          await chat.getByText('Your role can read messages but not send them.').waitFor();
        }
        if (mode==='read') {
          assert.equal(await page.getByRole('link',{name:'Call and meeting notes'}).count(),0);
          const reads=state.reads;
          await page.goto(origin+'/workspace/messages/relationships');
          await page.getByText('Your role doesn’t include access to relationship activity.',{exact:false}).waitFor();
          assert.equal(state.reads,reads);
        }
      }
    }
    assert.deepEqual(errors,[]);
    console.log('PASS', mode);
  } finally { releaseRefresh(); await context.close(); }
}

try { for (const mode of ['denied','unready','read','retry','reply','relationships','identity','gmail','gmail-saved','gmail-admin','gmail-partial']) await run(mode); }
finally { await browser.close(); }
