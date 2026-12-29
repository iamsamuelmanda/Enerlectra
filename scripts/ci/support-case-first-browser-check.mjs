#!/usr/bin/env node
// Exercises the real React routes with all network and auth traffic isolated in memory.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4191';
const authOrigin = 'https://stub-project.supabase.co';
const orgId = 'f659a22b-08c1-4ab5-927a-4ac56568786a';
const caseId = '7a44cf17-9b42-4369-9b29-554e984d49c7';
const customerId = 'a3799ff0-49ee-4d0c-884f-0877a4d2bbc5';
const date = '2026-12-11T15:00:00.000Z';
const user = { id:'79386309-8b53-4718-a16d-56159c57d568', email:'fixture@example.com', aud:'authenticated', role:'authenticated', app_metadata:{}, user_metadata:{}, created_at:date };
const session = { access_token:'fixture-token', refresh_token:'fixture-refresh', expires_at:Math.floor(Date.now()/1000)+3600, token_type:'bearer', user };
const permissions = ['paygo.read','organization.read','site.read','site.write','asset.write','customer.read','situation.read','asset.read','relationship.read','organization.manage','payments.manage','work.read','work.execute','work.assign'];
const keys = ['PAYGO','CUSTOMER_SUPPORT','MONITORING','FIELD_SERVICE','INSTALLATION','SITE_MANAGEMENT','WARRANTY','CUSTOMER_MANAGEMENT','PAYMENT_RECONCILIATION','COMMISSIONING','COLLECTIONS'];
const assetId = '33fa2c4b-826e-45f5-b137-7bfc07bcd3e8';
const siteId = '23fa2c4b-826e-45f5-b137-7bfc07bcd3e8';
const capabilities = keys.map(key=>({key,label:key,kind:'NATIVE',enabled:true,authorized:true,readiness:'AVAILABLE'}));
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH?{executablePath:process.env.BROWSER_PATH}:{}),args:['--no-sandbox'] });

try {
  for (const width of [390,1360]) {
    let teamUnavailable=true;
    let commissionWrites=0, recordedCheck;
    let historyLoads=0, paymentAttempts=0, paymentConfirms=0, amountReceived=0;
    const collection={id:caseId,description:'Sample overdue payment',currency:'ZMW',amount_due:250,amount_allocated:0,status:'OPEN'};
    const attempts=[{id:siteId,channel:'CASH',amount_requested:50,currency:'ZMW',status:'CREATED',created_at:date}];
    let supportError = false, monitoringError = true, monitorReads = 0;
    let createdRecord, savedVisit, finishVisit, finishCase, savedPayment;
    let paymentCheckPosts=0, readOnly=false;
    let releaseUnfiltered, installBlocked=false, installReads=0;
    let siteReads=0, warrantyReads=0, partyReads=0;
    let claimReads=0, claimDecided=false, releaseClaimRead, pauseClaimRead=false, savedCoverage, newCoverage;
    const pendingClaimRead=new Promise(resolve=>{releaseClaimRead=resolve;});
    const pendingUnfiltered=new Promise(resolve=>{releaseUnfiltered=resolve;});
    let visitPosts=0, siteOutsideDirectory=false, exactCaseSiteReads=0;
    const pendingVisit=new Promise(resolve=>{finishVisit=resolve;});
    const pendingCase=new Promise(resolve=>{finishCase=resolve;});
    const errors = [];
    const context = await browser.newContext({viewport:{width,height:925}});
    await context.addInitScript(({session,orgId})=>{
      localStorage.setItem('sb-stub-project-auth-token',JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId',orgId);
    },{session,orgId});
    await context.route('**/*', async route => {
      const req=route.request(), url=new URL(req.url()), path=url.pathname;
      if(url.origin===authOrigin&&path==='/auth/v1/user')return route.fulfill({json:user});
      if(url.origin!==origin)return route.abort();
      if(!path.startsWith('/api/'))return route.continue();
      if(path==='/api/onboarding/organizations')return route.fulfill({json:{organizations:[{id:orgId,name:'Sample solar team',roles:['OPERATOR']}]}});
      const record={id:caseId,title:'Existing inverter case',status:'OPEN',created_at:date,updated_at:date,customer_id:customerId,site_id:siteId,asset_id:assetId,details:{description:'Known inverter fault',internalFixture:'not user-facing'}};
      if(path==='/api/organization/context')return route.fulfill({json:{organizationId:orgId,canManage:false,permissions:readOnly?permissions.filter(permission=>!['work.execute','work.assign','organization.manage','payments.manage'].includes(permission)):permissions,capabilityActivation:keys.map(key=>({key,state:'AVAILABLE',supportedWorkflows:[],missingWorkflows:[],explanation:'Fixture'})),operatingContext:{profileName:'Service',capabilities:keys,capabilityConfiguration:{},capabilityStatuses:Object.fromEntries(keys.map(key=>[key,'ENABLED'])),policies:{}}}});
      if(path==='/api/workspace/capabilities')return route.fulfill({json:{organizationId:orgId,capabilities:[],registry:{entries:capabilities,connectionsVisible:true,connections:[]}}});
      if(path==='/api/capability-operations/assignable-members'){
        if(teamUnavailable)return route.fulfill({status:500,json:{error:'Could not load assignable team members',code:'ASSIGNABLE_MEMBERS_FAILED'}});
        return route.fulfill({json:{members:[{actorId:user.id,name:'Demo technician',label:'Demo technician'}]}});
      }
      if(path==='/api/paygo/summary'){
        const accounts=['LSK-001','KAB-002'].filter(n=>n.includes(url.searchParams.get('search')||'')).map(n=>({id:n,account_number:n,customer_id:customerId,status:'PAID_OFF',currency:'ZMW',amount_paid:50,full_price:50}));
        return route.fulfill({json:{accounts,counts:{active:0,paidOff:accounts.length,awaitingDeposit:0,outOfCredit:0},plans:[],canWrite:false}});
      }
      if(path==='/api/resources/customers')return route.fulfill({json:{customers:[{id:customerId,name:'Sample client'}]}});
      if(path==='/api/resources/sites'){
        if(url.searchParams.get('pageSize')==='25')siteReads++;
        const exact=url.searchParams.get('recordId')===siteId;if(exact)exactCaseSiteReads++;
        return route.fulfill({json:{sites:(!siteOutsideDirectory||exact)?[{id:siteId,name:'Sample site',status:'ACTIVE'}]:[]}});
      }
      if(path==='/api/resources/parties'){
        partyReads++;
        return route.fulfill({json:{parties:[]}});
      }
      if(path==='/api/resources/assets')return route.fulfill({json:{assets:[{id:assetId,asset_type:'INVERTER',status:'ACTIVE',serial_number:'WARRANTY-ASSET'}]}});
      if(path==='/api/collections/obligations')return route.fulfill({json:{obligations:[{...collection,amount_allocated:amountReceived}]}});
      if(path==='/api/collections/reminders')return route.fulfill({json:{reminders:[]}});
      const collectionPath='/api/collections/obligations/'+caseId;
      if(path===collectionPath){
        if(++historyLoads===1)return route.fulfill({status:503,json:{error:'Fixture outage'}});
        const allocations=amountReceived?[{id:assetId,currency:'ZMW',amount:amountReceived,payment_reference:'Sample receipt 50',confirmed_at:date}]:[];
        return route.fulfill({json:{obligation:collection,attempts,allocations,events:[],reminders:[]}});
      }
      if(path===collectionPath+'/attempts'&&req.method()==='POST'){
        paymentAttempts++;const body=req.postDataJSON();
        assert.equal(body.channel,'CASH');assert.equal(body.amountRequested,50);assert.equal(body.currency,'ZMW');
        return route.fulfill({status:201,json:{attempt:{id:customerId,status:'CREATED'}}});
      }
      if(path===collectionPath+'/confirm-payment'&&req.method()==='POST'){
        paymentConfirms++;const body=req.postDataJSON();
        assert.equal(body.attemptId,customerId);assert.equal(body.paymentReference,'Sample receipt 50');
        assert.equal(body.amount,50);assert.equal(body.currency,'ZMW');
        amountReceived=50;
        return route.fulfill({status:201,json:{allocation:{allocationId:assetId,outstanding:200}}});
      }
      if(path==='/api/capability-operations/PAYMENT_RECONCILIATION/records'){
        if(req.method()==='POST'){
          paymentCheckPosts++;
          const body=req.postDataJSON();
          assert.deepEqual(body,{title:'Supplier invoice 82',details:{},providerTransactionReference:'TX-82',transactionAmount:175,currency:'ZMW',providerKey:'Sample provider'});
          if(paymentCheckPosts===1)return route.fulfill({status:503,json:{error:'Payment check unavailable'}});
          savedPayment={...record,id:assetId,title:body.title,status:'OPEN',details:body.details};
          return route.fulfill({status:201,json:{record:savedPayment}});
        }
        const history={id:assetId,decision:'MATCHED',recordedAt:date,recordedBy:user.id,transactionCurrency:'ZMW',transactionAmount:150,settlementReference:'BANK-34',settlementCurrency:'ZMW',settlementAmount:150,note:'Provider receipt matched the statement.',evidenceReference:'Statement line PAY-34'};
        const earlier={...history,id:siteId,decision:'UNMATCHED',recordedAt:'2026-12-10T15:00:00Z',settlementReference:null,settlementCurrency:null,settlementAmount:null,note:'No statement line yet.',evidenceReference:'First provider receipt'};
        return route.fulfill({json:{actorId:user.id,records:[{...record,title:'Saved supplier payment',status:'RESOLVED',outcome:'Finance closed this check after its review.',provider_transaction_reference:'TX-34',transaction_amount:150,currency:'ZMW',settlement_reference:'BANK-34',settlement_amount:150,evidence:[{type:'SETTLEMENT_REVIEW',reference:'Statement line PAY-34'},{type:'OPERATIONAL_RECORD',reference:'Finance closure sign-off',actor_id:user.id}],details:{description:'Payment notes from finance',csvImport:{batchId:caseId,fileName:'December statement.csv',rowNumber:4},reconciliationReviews:[earlier,history],debugToken:'unnecessary provider detail'}},...(savedPayment?[savedPayment]:[])],total:savedPayment?2:1}});
      }
      if(path==='/api/capability-operations/COMMISSIONING/records'){
        return route.fulfill({json:{actorId:user.id,records:[{...record,title:'Commissioning acceptance checks',status:'IN_PROGRESS'}],total:1}});
      }
      if(path==='/api/capability-operations/commissioning/'+caseId+'/tests'){
        if(req.method()==='POST'){
          commissionWrites++;
          const check=req.postDataJSON();
          assert.equal(check.measuredValue,'230 V');
          assert.deepEqual(check.acceptanceCriteria,{expectedResult:'Between 220 and 240 V'});
          assert.equal(check.testCode,'voltage-verification');
          assert.equal(check.result,'FAIL');
          assert.equal(check.isRequired,true);
          assert.deepEqual(check.evidence,[{type:'COMMISSIONING_TEST',reference:'Meter photo 24'}]);
          recordedCheck={id:siteId,test_name:check.testName,test_code:check.testCode,result:check.result,is_required:check.isRequired,measured_value:check.measuredValue,acceptance_criteria:check.acceptanceCriteria,evidence:check.evidence,performed_at:date};
          return route.fulfill({status:201,json:{test:recordedCheck,runStatus:'IN_PROGRESS'}});
        }
        const checks=[{id:assetId,test_name:'Earlier meter reading',test_code:'meter-earlier',result:'PASS',is_required:true,measured_value:{voltage:232,unit:'V'},acceptance_criteria:{limits:{min:220,max:240}},evidence:[{reference:'Earlier meter photo'}],performed_at:date},recordedCheck].filter(Boolean);
        return route.fulfill({json:{attempts:checks,total:checks.length}});
      }
      if(path==='/api/capability-operations/WARRANTY/records'){
        claimReads++;
        if(pauseClaimRead)await pendingClaimRead;
        const showClaim=!claimDecided||!url.searchParams.has('status');
        return route.fulfill({json:{actorId:user.id,records:showClaim?[{...record,title:'Sample claim for review',status:claimDecided?'APPROVED':'UNDER_REVIEW'}]:[],total:Number(showClaim)}});
      }
      if(path==='/api/capability-operations/warranty/coverages'){
        if(req.method()==='POST'){
          const fields=req.postDataJSON();
          assert.equal(fields.assetId,assetId);
          savedCoverage={id:assetId,asset_id:assetId,policy_reference:fields.policyReference,coverage_type:fields.coverageType,starts_on:fields.startsOn,ends_on:fields.endsOn,evidence_reference:fields.evidenceReference,status:'ACTIVE',created_at:date,updated_at:date};
          return route.fulfill({status:201,json:{coverage:savedCoverage}});
        }
        warrantyReads++;
        return route.fulfill({json:{coverages:[savedCoverage,newCoverage].filter(Boolean)}});
      }
      if(path==='/api/capability-operations/INSTALLATION/records'){
        installReads++;
        const filtered=url.searchParams.has('status');
        if(!filtered)await pendingUnfiltered;
        if(installBlocked)return route.fulfill({status:503,json:{error:'Fixture outage'}});
        return route.fulfill({json:{actorId:user.id,records:[{...record,title:filtered?'Current filtered job':'Stale unfiltered job',status:filtered?'IN_PROGRESS':'OPEN'}],total:1}});
      }

      if(path==='/api/capability-operations/service-cases/WARRANTY/'+caseId+'/visits')return route.fulfill({json:{organizationId:orgId,available:true,canCreate:true,visits:[],total:0}});
      if(path==='/api/capability-operations/service-cases/CUSTOMER_SUPPORT/'+caseId+'/visits'){
        if(req.method()==='GET')return route.fulfill({json:{organizationId:orgId,available:true,canCreate:true,visits:[],total:0}});
        visitPosts++;
        const body=req.postDataJSON();
        assert.equal(body.purpose,'Check the sample inverter');
        assert.equal(body.siteId,siteId);
        await pendingVisit;
        savedVisit={...record,id:body.id,title:'Arranged sample visit',site_id:siteId,status:'UNSCHEDULED'};
        return route.fulfill({status:201,json:{organizationId:orgId,visit:savedVisit}});
      }
      if(savedVisit&&path==='/api/capability-operations/field-service/'+savedVisit.id+'/reports'){
        return route.fulfill({json:{organizationId:orgId,visit:{id:savedVisit.id,status:savedVisit.status,assigned_to:null,latest_completion_report_id:null,completion_report_id:null},reports:[],latest:null,canRecord:false,canComplete:false,page:1,total:0}});
      }
      if(path==='/api/capability-operations/FIELD_SERVICE/records')return route.fulfill({json:{actorId:user.id,records:savedVisit?[savedVisit]:[],total:savedVisit?1:0}});
      if(path==='/api/capability-operations/CUSTOMER_SUPPORT/records'){
        if(req.method()==='POST'){
          assert.equal(createdRecord,undefined);
          assert.equal(req.postDataJSON().title,'A new inverter case');
          await pendingCase;
          createdRecord={...record,id:customerId,title:req.postDataJSON().title};
          return route.fulfill({status:201,json:{record:createdRecord}});
        }
        if(supportError)return route.fulfill({status:503,json:{error:'Test unavailable'}});
        const focused=url.searchParams.has('recordId');
        const records=url.searchParams.has('q')||url.searchParams.has('status')?[]:[record,...(createdRecord&&!focused?[createdRecord]:[])];
        return route.fulfill({json:{actorId:user.id,records,total:focused?records.length:(records.length?51:0)}});
      }
      if(path==='/api/capability-operations/MONITORING/records'){
        monitorReads++;
        if(monitoringError)return route.fulfill({status:503,json:{error:'Test unavailable'}});
        return route.fulfill({json:{actorId:user.id,records:[{...record,title:'Inverter alert',next_step:'Check the inverter'}],total:1}});
      }
      assert.equal(req.method(),'GET', 'No other writes expected');
      return route.fulfill({json:{organizationId:orgId,items:[],records:[],customers:[],sites:[],assets:[],members:[],imports:[]}});
    });
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/workspace/capabilities/PAYGO');
    const accountSearch=page.getByRole('textbox',{name:'Find by account number'});
    const resultCount=n=>page.getByText(n+' shown',{exact:true}).waitFor();
    await resultCount(2);
    await accountSearch.fill('LSK');
    await resultCount(1);
    await page.getByText(/LSK-001/).waitFor();
    await accountSearch.fill('none');
    await page.getByRole('button',{name:'Search',exact:true}).click();
    await page.getByText('No accounts match.').waitFor();
    await page.getByRole('button',{name:'Clear filters'}).click();
    await resultCount(2);
    assert.equal(await accountSearch.inputValue(),'');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.goto(origin+'/workspace');
    await page.getByRole('button',{name:'Customer support',exact:true}).click();
    const existing=page.getByText('Existing inverter case',{exact:true});
    await existing.waitFor();
    const create=page.getByRole('button',{name:'Create support case',exact:true});
    assert.equal(await page.getByRole('textbox',{name:'Case title'}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Add follow-up to Work'}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
    await page.getByRole('link',{name:'Open case'}).waitFor();
    await create.click();
    const title=page.getByRole('textbox',{name:'Case title'});
    assert.equal(await title.evaluate(el=>el===document.activeElement),true);
    assert.equal(await existing.evaluate(el=>Boolean(el.compareDocumentPosition(document.querySelector('#create-support-case')) & Node.DOCUMENT_POSITION_FOLLOWING)),true);
    await title.fill('Abandoned entry');
    teamUnavailable=false;
    await page.getByRole('button',{name:'Retry team list'}).click();
    await page.getByRole('combobox',{name:'Responsible person'}).selectOption(user.id);
    assert.equal(await title.inputValue(),'Abandoned entry');
    await page.getByRole('form',{name:'New support case'}).getByRole('button',{name:'Cancel'}).click();
    await title.waitFor({state:'hidden'});
    assert.equal(await create.evaluate(el=>el===document.activeElement),true);
    assert.equal(createdRecord,undefined);
    await create.click();
    assert.equal(await title.inputValue(),'');
    await page.getByRole('form',{name:'New support case'}).getByRole('button',{name:'Cancel'}).click();

    await page.getByRole('searchbox',{name:'Search by title'}).fill('No matching title');
    // Search by title filters automatically in this work area.
    await page.getByText('No cases match your search.').waitFor();
    await page.getByRole('button',{name:'Clear filters'}).click();
    await existing.waitFor();
    assert.equal(await page.getByRole('searchbox',{name:'Search by title'}).inputValue(),'');
    assert.equal(await page.getByRole('combobox',{name:'Status',exact:true}).inputValue(),'');
    supportError=true;
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.getByText('Couldn’t load support cases.',{exact:false}).waitFor();
    await existing.waitFor();
    await page.getByText('51 records · page 1 of 2').waitFor();
    assert.equal(await page.getByText('No support cases yet.').count(),0);
    supportError=false;
    await page.getByRole('button',{name:'Try again'}).click();
    await existing.waitFor();
    await create.click();
    const form=page.getByRole('form',{name:'New support case'});
    await title.fill('A new inverter case');
    await form.getByRole('combobox',{name:'Customer'}).selectOption(customerId);
    await form.getByRole('combobox',{name:/^What kind of problem/}).selectOption('Fault');
    await form.getByRole('button',{name:'Save case'}).click();
    await page.getByRole('combobox',{name:'Status',exact:true}).selectOption('IN_PROGRESS');
    await page.getByText('No cases match your search.').waitFor();
    const readback=page.waitForResponse(res=>res.url().includes('/CUSTOMER_SUPPORT/records')&&new URL(res.url()).searchParams.get('status')==='IN_PROGRESS');
    finishCase();
    await form.waitFor({state:'hidden'});
    await readback;
    await page.getByText('No cases match your search.').waitFor();
    await page.getByRole('button',{name:'Clear filters'}).click();
    await page.getByText('A new inverter case',{exact:true}).waitFor();
    assert.equal(createdRecord?.title,'A new inverter case');
    await page.reload();
    await page.getByText('A new inverter case',{exact:true}).waitFor();

    siteOutsideDirectory=true;
    await page.getByRole('article').filter({hasText:'Existing inverter case'}).getByRole('link',{name:'Open case'}).click();
    await page.reload();
    await page.getByRole('button',{name:'Book service or repair'}).click();
    const visitDialog=page.getByRole('dialog',{name:'Book service or repair'});
    const purpose=visitDialog.getByRole('textbox',{name:'What needs servicing or repairing?'});
    await purpose.fill('Check the sample inverter');
    await visitDialog.getByText('Sample client',{exact:true}).waitFor();
    await visitDialog.getByText('Sample site',{exact:true}).waitFor();
    await visitDialog.getByText(/WARRANTY-ASSET/).waitFor();
    assert.equal(await visitDialog.getByRole('combobox',{name:'Location'}).count(),0);
    assert.equal(await page.getByText('not user-facing',{exact:false}).count(),0);
    assert.equal(await page.getByText(siteId,{exact:true}).count(),0);
    assert.equal(await visitDialog.getByLabel('Appointment starts').isVisible(),false);
    await visitDialog.getByText('Technician and appointment (optional now)').click();
    assert.equal(await visitDialog.getByLabel('Appointment starts').isVisible(),true);

    const failedRead=()=>page.waitForResponse(res=>res.url().includes('/capability-operations/CUSTOMER_SUPPORT/records')&&res.status()===503);
    supportError=true;
    let failed=failedRead();
    const foreground=()=>page.evaluate(()=>{const before=Date.now;Date.now=()=>before()+((window.__fixtureFocus=(window.__fixtureFocus||0)+1)*1500);window.dispatchEvent(new Event('focus'));queueMicrotask(()=>{Date.now=before;});});
    await foreground();
    await failed;
    await page.getByText(/Showing previously loaded records/).waitFor();
    assert.equal(await purpose.inputValue(),'Check the sample inverter');

    await visitDialog.getByRole('button',{name:'Save job'}).click();
    await visitDialog.getByText('Saving your job…').waitFor();
    failed=failedRead();
    await foreground();
    await failed;
    await page.getByText(/Showing previously loaded records/).waitFor();
    await visitDialog.getByRole('button',{name:'Confirming…'}).waitFor();
    finishVisit();
    await page.waitForURL(/capabilities\/FIELD_SERVICE\?recordId=/);
    assert.ok(savedVisit);
    assert.equal(new URL(page.url()).searchParams.get('recordId'),savedVisit.id);
    assert.equal(visitPosts,1);
    assert.ok(exactCaseSiteReads>0,'An older linked site is resolved through the exact authorized lookup');
    siteOutsideDirectory=false;

    await page.getByRole('region',{name:'Visit report',exact:true}).getByText('Assign a technician before recording the report.',{exact:true}).waitFor();
    await page.getByRole('link',{name:'View all service & repair jobs',exact:true}).click();
    await page.getByText('Arranged sample visit',{exact:true}).waitFor();
    const bookVisit=page.getByRole('button',{name:'Book service or repair',exact:true});
    const newVisit=page.getByRole('form',{name:'Book service or repair',exact:true});
    assert.equal(await newVisit.count(),0);
    assert.equal(await page.getByText('Add another job',{exact:true}).count(),0);
    await bookVisit.click();
    const visitPurpose=newVisit.getByLabel(/Job or repair purpose/);
    assert.equal(await visitPurpose.evaluate(el=>document.activeElement===el),true);
    assert.equal(await newVisit.getByText('Assigned technician',{exact:true}).isVisible(),false);
    await newVisit.getByText('Add schedule or team details (optional)',{exact:true}).click();
    await newVisit.getByText('Assigned technician',{exact:true}).waitFor({state:'visible'});
    await newVisit.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await newVisit.count(),0);
    assert.equal(await bookVisit.evaluate(el=>document.activeElement===el),true);
    assert.equal(visitPosts,1);

    await page.goto(origin+'/workspace/capabilities/MONITORING?recordId='+caseId);
    await page.getByText('Couldn’t load monitoring alerts.',{exact:false}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
    monitoringError=false;
    await page.getByRole('button',{name:'Try again'}).click();
    await page.getByText('Inverter alert',{exact:true}).waitFor();
    await page.getByText('Check the inverter',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Assign alert'}).waitFor();
    const before=monitorReads;
    const refresh=page.waitForResponse(res=>res.url().includes('/capability-operations/MONITORING/records'));
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await refresh;
    assert.ok(monitorReads>before);
    const initialInstallation=page.waitForRequest(req=>req.url().includes('/INSTALLATION/records')&&!new URL(req.url()).searchParams.has('status'));
    await page.goto(origin+'/workspace/capabilities/INSTALLATION');
    await page.getByRole('heading',{name:'Installations',exact:true}).waitFor();
    await initialInstallation;
    await page.getByText('Loading…',{exact:true}).waitFor();
    assert.equal(await page.getByText('No records found.',{exact:true}).count(),0);
    await page.getByRole('combobox',{name:'Status',exact:true}).selectOption('IN_PROGRESS');
    await page.getByText('Current filtered job',{exact:true}).waitFor();
    const staleResponse=page.waitForResponse(res=>res.url().includes('/INSTALLATION/records')&&!new URL(res.url()).searchParams.has('status'));
    releaseUnfiltered();
    await (await staleResponse).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.getByText('Stale unfiltered job',{exact:true}).count(),0);
    await page.getByText('Current filtered job',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
    assert.equal(await page.locator('#native-create-record').getByRole('textbox').first().count(),0);
    await page.getByRole('button',{name:'Plan an installation'}).click();
    const draft=page.locator('#native-create-record').getByRole('textbox').first();
    await draft.fill('Keep this draft');
    const beforeDraft=installReads;
    await foreground();
    assert.equal(await draft.inputValue(),'Keep this draft');
    assert.equal(installReads,beforeDraft);
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    installBlocked=true;
    await foreground();
    await page.getByText('Couldn’t load these records.',{exact:false}).waitFor();
    await page.getByText('Current filtered job',{exact:true}).waitFor();
    assert.equal(await page.getByText('No records found.',{exact:true}).count(),0);
    installBlocked=false;
    await page.getByRole('button',{name:'Try again'}).click();
    await page.getByText('Couldn’t load these records.',{exact:false}).waitFor({state:'hidden'});

    await page.goto(origin+'/workspace/capabilities/SITE_MANAGEMENT');
    await page.getByRole('heading',{name:'Sites and equipment',level:1,exact:true}).waitFor();
    await page.getByRole('article').filter({hasText:'Sample site'}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Refresh records',exact:true}).count(),0);
    assert.equal(await page.getByRole('textbox',{name:'Site name'}).isVisible(),false);
    await page.getByText('Add a site',{exact:true}).first().click();
    assert.equal(await page.getByRole('textbox',{name:'Site name'}).isVisible(),true);
    await page.getByText('Add a site',{exact:true}).first().click();
    const firstSiteReads=siteReads;
    const siteResult=page.waitForResponse(res=>res.url().includes('/resources/sites')&&new URL(res.url()).searchParams.get('pageSize')==='25');
    await foreground();
    await siteResult;
    assert.equal(siteReads,firstSiteReads+1);

    await page.goto(origin+'/workspace/capabilities/WARRANTY');
    await page.getByText('No equipment coverage saved yet.',{exact:true}).waitFor();
    await page.getByRole('heading',{name:'Equipment coverage',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
    const coverage=page.getByRole('region',{name:'Equipment warranty coverage'});
    assert.equal(await coverage.getByLabel('Equipment *',{exact:true}).isVisible(),false);
    await coverage.getByText('Add equipment coverage',{exact:true}).click();
    await coverage.getByLabel('Equipment *',{exact:true}).selectOption(assetId);
    await coverage.getByLabel('Policy or warranty reference *').fill('QAP-17');
    await coverage.getByLabel('Coverage type *').fill('Equipment cover');
    await coverage.getByLabel('Coverage starts *').fill('2026-12-01');
    await coverage.getByLabel('Coverage ends *').fill('2028-12-01');
    await coverage.getByLabel('Policy document or evidence reference *').fill('fixture-receipt');
    await coverage.getByRole('button',{name:'Save coverage'}).click();
    await coverage.getByText(/QAP-17/).waitFor();
    assert.equal(await coverage.getByLabel('Equipment *',{exact:true}).inputValue(),'');
    newCoverage={...savedCoverage,id:siteId,policy_reference:'QAP-18'};
    const firstWarrantyReads=warrantyReads;
    const warrantyResult=page.waitForResponse(res=>res.url().includes('/warranty/coverages'));
    await foreground();
    await warrantyResult;
    await coverage.getByText(/QAP-18/).waitFor();
    assert.equal(warrantyReads,firstWarrantyReads+1);

    await page.getByRole('combobox',{name:'Status',exact:true}).selectOption('UNDER_REVIEW');
    await page.getByText('Sample claim for review',{exact:true}).waitFor();
    pauseClaimRead=true;
    const pendingClaimGet=page.waitForRequest(req=>req.url().includes('/WARRANTY/records?')&&new URL(req.url()).searchParams.get('status')==='UNDER_REVIEW');
    await foreground();await pendingClaimGet;
    await page.getByRole('button',{name:'View details',exact:true}).click();
    const claim=page.getByRole('region',{name:'Warranty coverage decision'});
    await claim.getByLabel('Decision reason *').fill('Unsent claim decision');
    await claim.getByLabel(/^Additional evidence reference/).fill('The evidence is still being copied');
    claimDecided=true;
    const delayedClaimResult=page.waitForResponse(res=>res.url().includes('/WARRANTY/records?'));
    pauseClaimRead=false;releaseClaimRead();
    await (await delayedClaimResult).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await claim.getByLabel('Decision reason *').inputValue(),'Unsent claim decision');
    assert.equal(await claim.getByLabel(/^Additional evidence reference/).inputValue(),'The evidence is still being copied');
    const previousClaimReads=claimReads;
    await foreground();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(claimReads,previousClaimReads);
    await page.getByRole('button',{name:'Hide details',exact:true}).click();
    const updatedClaims=page.waitForResponse(res=>res.url().includes('/WARRANTY/records?'));
    await foreground();await updatedClaims;
    await page.getByText('Sample claim for review',{exact:true}).waitFor({state:'hidden'});

    await page.goto(origin+'/workspace/capabilities/CUSTOMER_MANAGEMENT');
    await page.getByText('No customers yet.',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Refresh records',exact:true}).count(),0);
    const firstPartyReads=partyReads;
    const partyResult=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/resources/parties');
    await foreground();
    await partyResult;
    assert.equal(partyReads,firstPartyReads+1);

    await page.goto(origin+'/workspace/capabilities/PAYMENT_RECONCILIATION');
    await page.getByText('Saved supplier payment',{exact:true}).waitFor();
    const paymentForm=page.getByRole('form',{name:'Start payment check',exact:true});
    assert.equal(await paymentForm.count(),0);
    assert.equal(await page.getByText('Add another job',{exact:true}).count(),0);

    await page.getByRole('button',{name:'View details',exact:true}).click();
    const paymentView=page.getByRole('region',{name:'Payment reconciliation'});
    await paymentView.getByRole('heading',{name:'Payment check result: Resolved',exact:true}).waitFor();
    await paymentView.getByText('Your team recorded this review. It does not confirm settlement automatically.',{exact:true}).waitFor();
    const evidenceHeading=paymentView.getByRole('heading',{name:'Latest team review',exact:true});
    assert.equal(await evidenceHeading.evaluate(heading=>heading.compareDocumentPosition(heading.closest('section').querySelector('dl'))===Node.DOCUMENT_POSITION_FOLLOWING),true);
    await paymentView.getByText('Finance closure sign-off',{exact:true}).waitFor();
    await paymentView.getByText(/Finance closed this check after its review/).waitFor();
    await paymentView.getByText('BANK-34',{exact:true}).waitFor();
    await paymentView.getByText('December statement.csv · Row 4',{exact:true}).waitFor();
    assert.equal(await paymentView.getByText(/Statement line PAY-34/).count(),1);
    assert.equal(await paymentView.getByText(/First provider receipt/).isVisible(),false);
    await paymentView.getByText('Earlier reviews (1)',{exact:true}).click();
    await paymentView.getByText(/First provider receipt/).waitFor();
    assert.equal(await paymentView.getByText(/recordedBy|SETTLEMENT_REVIEW|batchId|actor_id/).count(),0);
    assert.equal(await paymentView.getByText(user.id,{exact:false}).count(),0);

    await paymentView.getByText(/Provider receipt matched/).waitFor();
    await paymentView.getByText(/Evidence: Statement line PAY-34/).waitFor();
    await page.getByText(/Payment notes from finance/).waitFor();
    assert.equal(await page.getByText(/reconciliationReviews|unnecessary provider detail/).count(),0);
    assert.equal(await page.getByText(customerId,{exact:true}).count(),0);
    assert.equal(await paymentView.getByRole('button',{name:'Save payment review'}).count(),0);
    await page.getByRole('button',{name:'Start payment check',exact:true}).click();
    const paymentPurpose=paymentForm.getByLabel(/What is this payment for/);
    assert.equal(await paymentPurpose.evaluate(el=>document.activeElement===el),true);
    await paymentPurpose.fill('Supplier invoice 82');
    await paymentForm.getByLabel(/Transaction reference/).fill('TX-82');
    await paymentForm.getByLabel(/Transaction amount/).fill('175');
    await paymentForm.getByLabel(/Currency/).fill('ZMW');
    const provider=paymentForm.getByLabel('Provider',{exact:true});
    assert.equal(await provider.isVisible(),false);
    await paymentForm.getByText('Add provider or settlement details (optional)',{exact:true}).click();
    await provider.fill('Sample provider');
    await paymentForm.getByRole('button',{name:'Save',exact:true}).click();
    await page.getByText('Payment check unavailable',{exact:true}).waitFor();
    assert.equal(await paymentPurpose.inputValue(),'Supplier invoice 82');
    assert.equal(await provider.inputValue(),'Sample provider');
    await paymentForm.getByRole('button',{name:'Save',exact:true}).click();
    await page.getByText('Supplier invoice 82',{exact:true}).waitFor();
    assert.equal(await paymentForm.count(),0);
    assert.equal(paymentCheckPosts,2);
    await page.goto(origin+'/workspace/capabilities/PAYMENT_RECONCILIATION?recordId='+caseId,{waitUntil:'domcontentloaded'});
    await paymentView.getByRole('heading',{name:'Payment check result: Resolved',exact:true}).waitFor();
    await paymentView.getByText(/Evidence: Statement line PAY-34/).waitFor();
    assert.equal(await paymentView.getByRole('button',{name:'Save payment review'}).count(),0);


    readOnly=true;
    await page.goto(origin+'/workspace/capabilities/FIELD_SERVICE');
    await page.getByText('Arranged sample visit',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Book service or repair',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Edit details',exact:true}).count(),0);

    await page.goto(origin+'/workspace/capabilities/PAYMENT_RECONCILIATION');
    await page.getByText('Your role doesn’t include these records. Ask the business owner if you need them.',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Start payment check',exact:true}).count(),0);
    assert.equal(await page.getByText('Saved supplier payment',{exact:true}).count(),0);
    readOnly=false;



    await page.goto(origin+'/workspace/capabilities/COLLECTIONS');
    const followup=page.getByRole('article').filter({hasText:'Sample overdue payment'});
    await followup.waitFor();
    assert.equal(await page.getByRole('button',{name:'Add follow-up to Work'}).count(),0);
    assert.equal(await page.getByText('Choose an obligation',{exact:true}).count(),0);
    await followup.getByRole('button',{name:'History and reminders'}).click();
    const history=followup.getByRole('region',{name:'History for Sample overdue payment'});
    await history.getByText('Couldn’t load this payment’s history.').waitFor();
    await history.getByRole('button',{name:'Try again'}).click();
    await history.getByText('Cash · Not confirmed',{exact:true}).waitFor();
    await history.getByRole('heading',{name:'Team reminders'}).waitFor();
    assert.equal(paymentAttempts,0);assert.equal(paymentConfirms,0);
    await followup.getByRole('button',{name:'Record a payment'}).click();
    await followup.getByLabel('Amount (ZMW)',{exact:true}).fill('50');
    await followup.getByLabel('How was it paid?',{exact:true}).selectOption('CASH');
    await followup.getByRole('button',{name:'Continue to confirmation'}).click();
    const confirmPayment=page.getByRole('button',{name:'Confirm payment received'});
    await confirmPayment.waitFor();
    assert.equal(paymentAttempts,1);assert.equal(paymentConfirms,0);
    const receipt=page.getByLabel('Receipt or transaction reference *',{exact:true});
    assert.notEqual(await receipt.inputValue(),'','Cash gets a receipt number so nobody has to invent one');
    await receipt.fill('');
    assert.equal(await confirmPayment.isEnabled(),false,'A payment is never confirmed without a reference');
    await receipt.fill('Sample receipt 50');
    await confirmPayment.click();
    await history.getByText(/Reference Sample receipt 50/).waitFor();
    assert.equal(paymentConfirms,1);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    await followup.getByRole('button',{name:'Hide history'}).click();
    await history.waitFor({state:'hidden'});

    await page.goto(origin+'/workspace/capabilities/COMMISSIONING');
    await page.getByText('Commissioning acceptance checks',{exact:true}).waitFor();
    await page.getByRole('button',{name:'View details',exact:true}).click();
    const testHistory=page.getByRole('region',{name:'Commissioning test history'});
    await testHistory.getByText(/Reading: Voltage: 232 · Unit: V/).waitFor();
    await testHistory.getByText(/Limits: Min: 220 · Max: 240/).waitFor();
    await testHistory.getByText(/Evidence: Earlier meter photo/).waitFor();
    assert.equal(await testHistory.getByText(/"voltage"|"limits"/).count(),0);
    await page.getByRole('button',{name:'Record commissioning test'}).click();
    assert.equal(await page.getByText(/JSON object|text or JSON/).count(),0);
    await page.getByLabel('What did you check? *').fill('Voltage verification');
    assert.equal(await page.getByLabel('Result',{exact:true}).inputValue(),'');
    await page.getByLabel('Result',{exact:true}).selectOption('FAIL');
    await page.getByLabel('Measured reading (optional)').fill('230 V');
    await page.getByLabel('Expected result (optional)').fill('Between 220 and 240 V');
    const recordTest=page.getByRole('button',{name:'Record test',exact:true});
    assert.equal(await recordTest.isEnabled(),false);
    await page.getByLabel('Proof *').fill('Meter photo 24');
    await recordTest.evaluate(button=>{button.click();button.click();});
    await testHistory.getByText(/Expected result: Between 220 and 240 V/).waitFor();
    await testHistory.getByText(/Evidence: Meter photo 24/).waitFor();
    assert.equal(commissionWrites,1);
    assert.equal(await page.getByRole('button',{name:'Accept commissioning run'}).count(),0);

    assert.deepEqual(errors,[]);
    await context.close();
    console.log('Native lists, Support, Monitoring and active/stale form checks passed at '+width+'px');
  }
} finally { await browser.close(); }
