import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {subscribeToVisibleRecordReads} from '../client/src/lib/visible-record-revalidation.ts';
import {NATIVE_RECORD_DOMAINS} from '../server/src/services/nativeRecordDomains.ts';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');


test('capability writes are gated by organisation enablement and existing actor permissions', async () => {
  const source = await read('client/src/components/NativeCapabilityWorkspace.tsx');
  assert.match(source, /if\(!enabled\|\|!authorized\|\|!permissions\.includes\('site\.write'\)\)return/);
  assert.match(source, /if\(!enabled\|\|!authorized\|\|!permissions\.includes\('asset\.write'\)\|\|!permissions\.includes\('asset\.read'\)\)return/);
  assert.match(source, /partyRole==='CUSTOMER'&&\(!permissions\.includes\('customer\.write'\)\|\|!permissions\.includes\('customer\.read'\)\)/);
  assert.match(source, /enabled&&authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&capabilityKey!=='SITE_MANAGEMENT'&&capabilityKey!=='STOCK'&&capabilityKey!=='PAYGO'&&capabilityKey!=='SALES'&&<NativeDomainOperations/);
  assert.match(source, /enabled&&authorized&&capabilityKey==='PORTFOLIO_REPORTING'&&<PortfolioReportWorkspace/);
  assert.match(source, /activation\.missingWorkflows/);
});

test('Home opens the selected native capability instead of sending it to generic Work', async () => {
  const home = await read('client/src/components/HomeExperience.tsx');
  const consoleSource = await read('client/src/pages/Console.tsx');
  assert.match(home, /onOpenCapability\(item\.key, 'NATIVE'\)/);
  assert.match(consoleSource, /\/workspace\/capabilities\//);
  assert.match(consoleSource, /<NativeCapabilityWorkspace/);
  assert.doesNotMatch(home, /capability\.routeKey[^;]*onNavigate\('inbox'\)/);
});

test('WhatsApp conversation history opens through the same Messages workspace as Gmail', async () => {
  const page = await read('client/src/pages/Console.tsx');
  const messages = await read('client/src/components/WorkspaceMessages.tsx');
  assert.match(page, /<WorkspaceMessages/);
  assert.match(messages, /<CommunicationHistory[^>]+inbox=\{selected\}/);
  assert.match(messages, /<ConnectedWorkspaceTools[^>]+embedded/);
});

test('customer management exposes flexible party roles without deleting legacy customer records', async () => {
  const source = await read('client/src/components/NativeCapabilityWorkspace.tsx');
  const api = await read('client/src/lib/operational-api.ts');
  assert.match(source, /Add a customer or contact/);
  assert.match(source, /Customers and contacts/);
  assert.match(source, /makePartyCustomer\(/);
  assert.match(source, /Change roles/);
  assert.match(source, /createPartyRelationship\(/);
  assert.match(source, /createCustomer\(/);
  assert.match(api, /listParties\(/);
  assert.match(api, /listPartyRelationshipTypes\(/);
});

test('capability settings save once and keep the administrator in the selected settings section', async () => {
  const source = await read('client/src/pages/Console.tsx');
  assert.equal((source.match(/Switch on the work your team does\./g) || []).length, 1);
  assert.match(source, /setSelectedCapabilities\(selectedEnabledCapabilities\(response\.operatingContext\)\)/);
});

test('monitoring visibility is governed by the situation permission used by its operational view', async () => {
  assert.equal(NATIVE_RECORD_DOMAINS.MONITORING.read, 'situation.read');
  const component = await read('client/src/components/NativeCapabilityWorkspace.tsx');
  assert.match(component, /authorized&&capabilityKey==='MONITORING'&&permissions\.includes\('situation\.read'\)&&permissions\.includes\('work\.read'\)/);
});

test('Settings uses a business setup sequence and progressive capability groups', async () => {
  const source = await read('client/src/pages/Console.tsx');
  assert.match(source, /Business profile/);
  assert.match(source, /'Work areas'/);
  assert.match(source, /'Team'/);
  assert.match(source, /'Connections'/);
  assert.match(source, /settings-capability-group/);
  assert.equal((source.match(/Switch on the work your team does\./g) || []).length, 1);
});

test('connected app diagnostics are secondary and business-facing status is human-readable', async () => {
  const source = await read('client/src/components/ConnectionsCenter.tsx');
  const status = await read('client/src/lib/connection-status.ts');
  assert.match(source, /function connectionStatusLabel/);
  assert.match(status, /Finish sign-in/);
  assert.match(status, /Gmail needs setting up/);
  assert.match(source, /connectionScopeLabel/);
  assert.match(source, /<summary>Manage connection<\/summary>/);
  assert.match(source, /Open WhatsApp messages/);
});

test('selecting the Customer role creates one linked customer-party record, not a duplicate party', async () => {
  const component = await read('client/src/components/NativeCapabilityWorkspace.tsx');
  const api = await read('client/src/lib/operational-api.ts');
  const resources = await read('server/src/routes/resources.ts');
  assert.match(component, /if\(partyRole==='CUSTOMER'\)/);
  assert.match(component, /createCustomer\(\{name:partyName\.trim\(\)/);
  assert.match(component, /customerResult\.customer\.party_id/);
  assert.match(component, /createPartyRelationship\(partyId/);
  assert.match(api, /party_id\?: string/);
  assert.match(resources, /select\('id,organization_id,party_id,external_ref,name,phone,email,status,metadata,created_at,updated_at'\)/);
  assert.doesNotMatch(component, /onSubmit=\{submitCustomer\}/);
});

test('native capability views do not fetch or mutate records when the capability permission is absent', async () => {
  const source = await read('client/src/components/NativeCapabilityWorkspace.tsx');
  assert.match(source, /!authorized&&<div className="notice"/);
  assert.match(source, /enabled&&authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&capabilityKey!=='SITE_MANAGEMENT'&&capabilityKey!=='STOCK'&&capabilityKey!=='PAYGO'&&capabilityKey!=='SALES'&&<NativeDomainOperations/);
  assert.match(source, /if\(authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&\(!quiet\|\|capabilityKey==='CUSTOMER_MANAGEMENT'\)&&permissions\.includes\('customer\.read'\)\).*listCustomers/);
  assert.match(source, /if\(authorized&&\(!quiet\|\|capabilityKey==='CUSTOMER_MANAGEMENT'\)&&permissions\.includes\('relationship\.read'\)\).*listParties/);
});



test('manual communication recording lives with WhatsApp activity, not in Settings', async () => {
  const settings = await read('client/src/components/ConnectionsCenter.tsx');
  const activity = await read('client/src/components/CommunicationHistory.tsx');
  assert.doesNotMatch(settings, /RECORD A WHATSAPP INTERACTION/);
  assert.match(activity, /Add a note/);
  assert.match(activity, /communication\.read/);
  assert.match(activity, /createPartyEngagement/);
  assert.match(activity, /listPartyEngagements/);
  assert.match(activity, /Select a person or organisation/);
});

test('legacy Activity route redirects into Messages', async () => {
  const source = await read('client/src/pages/Console.tsx');
  assert.match(source, /path === '\/workspace\/activity'\) navigate\('\/workspace\/messages', \{ replace: true \}\)/);
  assert.match(source, /screen === 'activity'\) navigate\('\/workspace\/messages'\)/);
});

test('legacy Customers destination redirects into the Relationships capability', async () => {
  const source = await read('client/src/pages/Console.tsx');
  assert.match(source, /path === '\/workspace\/customers'\) navigate\('\/workspace\/capabilities\/CUSTOMER_MANAGEMENT', \{ replace: true \}\)/);
  assert.match(source, /screen === 'customers'\) navigate\('\/workspace\/capabilities\/CUSTOMER_MANAGEMENT'\)/);
});


// Domain-operation regressions added by the capability operations increment.
test('all fourteen native workspaces use domain-specific records and APIs',async()=>{const parent=await read('client/src/components/NativeCapabilityWorkspace.tsx');const ui=await read('client/src/components/NativeDomainOperations.tsx');const api=await read('client/src/lib/operational-api.ts');for(const key of ['CUSTOMER_MANAGEMENT','SITE_MANAGEMENT','INSTALLATION','COMMISSIONING','WARRANTY','MAINTENANCE','FIELD_SERVICE','PAYMENT_RECONCILIATION','COLLECTIONS','CUSTOMER_SUPPORT','REMOTE_SERVICE','MONITORING','CONTRACT_MANAGEMENT','PORTFOLIO_REPORTING'])assert.ok(parent.includes(key)||ui.includes(key),'missing '+key);assert.match(parent,/<NativeDomainOperations/);assert.match(ui,/createNativeCapabilityRecord/);assert.match(ui,/listNativeCapabilityRecords/);assert.match(ui,/transitionNativeCapabilityRecord/);assert.match(ui,/listNativeCapabilityEvents/);assert.match(ui,/View details/);assert.match(api,/\/capability-operations\//);assert.match(api,/\/collections\/obligations/);});
test('generic capability task creation and task register have been removed',async()=>{const source=await read('client/src/components/NativeCapabilityWorkspace.tsx');assert.doesNotMatch(source,/native-task-form|TASK REGISTER|createWorkItem\(/);});
test('native forms contain domain-specific fields and transitions',async()=>{const source=await read('client/src/components/NativeDomainOperations.tsx');for(const f of ['defectDescription','maintenanceType','providerTransactionReference','sessionType','contractType','scheduledStart','Repeat every (days)','First service date'])assert.ok(source.includes(f));assert.match(source,/evidence/);assert.match(source,/Installation owner/);assert.match(source,/listAssignableMembers/);assert.doesNotMatch(source,/Installation owner \(actor ID\)/);assert.match(source,/Target installation date/);});
test('operation records create traceable follow-up work with tenant links and open it in Work',async()=>{const source=await read('client/src/components/NativeDomainOperations.tsx');const parent=await read('client/src/components/NativeCapabilityWorkspace.tsx');const api=await read('client/src/lib/operational-api.ts');assert.match(source,/createWorkItem\(/);assert.ok(source.includes("description:'Made from '"));assert.doesNotMatch(source,/capability record '\+capabilityKey/,'the job description never shows an internal ID');assert.match(source,/customerId:typeof row\.customer_id/);assert.match(source,/siteId:typeof native\.site_id/);assert.match(source,/assetId:typeof native\.asset_id/);assert.match(source,/assignedActorId:permissions\.includes\('work\.assign'\)/);assert.match(source,/<summary>Add another job<\/summary>/);assert.doesNotMatch(source,/Add follow-up to Work/);assert.match(parent,/onOpenWork=\{onOpenWork\}/);assert.match(api,/idempotencyKey\?\s*:\s*string/);});
test('remote service sessions show recorded checks and block activation until each required check passes',async()=>{const ui=await read('client/src/components/NativeDomainOperations.tsx');const api=await read('client/src/lib/operational-api.ts');for(const item of ['operator_and_customer_authority','target_identity','customer_consent_and_scope','risk_assessment_and_controls','safe_state_and_control_measures','stop_and_recovery_plan','communications_and_supervision'])assert.ok(api.includes(item));assert.match(ui,/recordRemoteServiceSafetyCheck/);assert.match(ui,/Record each check with evidence/);assert.match(ui,/requiredComplete/);});
test('portfolio reports use exact tenant scoped counts, saved comparisons, editing, lifecycle actions and downloadable results',async()=>{const ui=await read('client/src/components/PortfolioReportWorkspace.tsx');const route=await read('server/src/routes/capabilityOperations.ts');const parent=await read('client/src/components/NativeCapabilityWorkspace.tsx');assert.match(ui,/getPortfolioReportSummary/);assert.match(ui,/runSavedPortfolioReport/);assert.match(ui,/transitionNativeCapabilityRecord/);assert.match(ui,/portfolio-report-comparison/);assert.match(ui,/createdFrom/);assert.match(ui,/createdTo/);assert.match(ui,/Save report/);assert.match(ui,/Run report/);assert.match(ui,/Pause report/);assert.match(ui,/Resume report/);assert.match(ui,/Archive report/);assert.match(ui,/Download CSV/);assert.match(route,/select\('id',\{count:'exact',head:true\}\)\.eq\('organization_id',t\.organizationId\)/);assert.match(route,/PORTFOLIO_REPORT_METRIC_ACCESS_REQUIRED/);assert.match(route,/reportRuns:history/);assert.match(parent,/enabled&&authorized&&capabilityKey==='PORTFOLIO_REPORTING'&&<PortfolioReportWorkspace/);assert.doesNotMatch(parent,/loaded \(up to 100\)/);});
test('collections support auditable manual confirmation and keep provider requests honest',async()=>{const source=await read('client/src/components/NativeDomainOperations.tsx');const api=await read('client/src/lib/operational-api.ts');assert.match(source,/createCollectionObligation/);assert.match(source,/createCollectionAttempt/);assert.match(source,/due date/i);assert.match(source,/Confirm payment received/);assert.match(source,/Only confirm after the funds have arrived/);assert.match(source,/No payment was requested or confirmed/);assert.match(api,/confirmCollectionPayment/);assert.match(api,/getCollectionObligationDetails/);});
test('sites and equipment can be updated from their registered records',async()=>{const ui=await read('client/src/components/NativeCapabilityWorkspace.tsx');const api=await read('client/src/lib/operational-api.ts');assert.match(ui,/Edit location/);assert.match(ui,/Edit equipment/);assert.match(ui,/saveSite/);assert.match(ui,/saveAsset/);assert.match(api,/updateSite/);assert.match(api,/updateAsset/);});

test('warranty coverage is managed by equipment and claim decisions use saved coverage',async()=>{const ui=await read('client/src/components/WarrantyCoverageWorkspace.tsx');const decision=await read('client/src/components/WarrantyClaimDecision.tsx');const parent=await read('client/src/components/NativeDomainOperations.tsx');const api=await read('client/src/lib/operational-api.ts');const route=await read('server/src/routes/capabilityOperations.ts');const migration=await read('supabase/v2/migrations/187_asset_warranty_coverage_records.sql');assert.match(parent,/WarrantyCoverageWorkspace/);assert.match(ui,/createWarrantyCoverage/);assert.match(ui,/Expires in/);assert.match(ui,/Expired/);assert.match(ui,/createExpiryReview/);assert.match(ui,/warranty-coverage-review:/);assert.match(ui,/Create coverage review work/);assert.match(decision,/Choose saved coverage/);assert.match(api,/listWarrantyCoverages/);assert.match(route,/WARRANTY_COVERAGE_ASSET_MISMATCH/);assert.match(migration,/enable row level security/);assert.match(migration,/foreign key \(organization_id,asset_id\)/);});

test('commissioning workspace exposes typed test execution and finalisation',async()=>{const ui=await read('client/src/components/NativeDomainOperations.tsx');const api=await read('client/src/lib/operational-api.ts');const migration=await read('supabase/v2/migrations/179_commissioning_test_execution.sql');assert.match(ui,/recordCommissioningTest/);assert.match(ui,/Record a test/);assert.match(ui,/Mark the run passed or failed from all required tests/);assert.match(api,/\/commissioning\//);assert.match(migration,/record_commissioning_test/);assert.match(migration,/COMMISSIONING_REQUIRED_TEST_CANNOT_BE_NOT_APPLICABLE/);});

test('field service scheduling rejects invalid or non-positive appointment windows',async()=>{const source=await read('server/src/routes/capabilityOperations.ts');assert.match(source,/FIELD_SERVICE_SCHEDULE_INVALID/);assert.match(source,/The job must end after it starts/);assert.match(source,/Date\.parse\(end\)<=Date\.parse\(start\)/);});

test('contract actions surface deadlines and can hand off to assigned Work',async()=>{const source=await read('client/src/components/ContractObligations.tsx');const registry=await read('server/src/services/organizationCapabilityRegistry.ts');assert.match(source,/Overdue by/);assert.match(source,/Due today/);assert.match(source,/Due in/);assert.match(source,/Overdue and upcoming dates are highlighted here for your team/);assert.match(source,/createContractActionWork/);assert.match(source,/Add action to Work/);assert.match(source,/Open related work/);assert.match(registry,/send an open contract action into Work/);});

test('Collections surfaces due and upcoming team reminders beside their payment obligations',async()=>{const source=await read('client/src/components/NativeDomainOperations.tsx');const api=await read('client/src/lib/operational-api.ts');assert.match(source,/listCollectionReminders/);assert.match(source,/Payment follow-ups/);assert.match(source,/Due now/);assert.match(source,/Upcoming/);assert.match(source,/Open payment details/);assert.match(api,/\/collections\/reminders/);});

test('installation crew selection is available inside each installation workflow',async()=>{const ui=await read('client/src/components/NativeDomainOperations.tsx');const crew=await read('client/src/components/InstallationCrewAssignment.tsx');const api=await read('client/src/lib/operational-api.ts');const route=await read('server/src/routes/capabilityOperations.ts');assert.match(ui,/InstallationCrewAssignment/);assert.match(crew,/Assign a team/);assert.match(crew,/listAssignableWorkTeams/);assert.match(api,/\/organization\/work-routing\/teams/);assert.match(route,/INSTALLATION_CREW_EMPTY/);assert.match(route,/INSTALLATION_CREW_CONCURRENT_UPDATE/);});

test('field service dispatch requires an assigned technician and valid appointment window',async()=>{const source=await read('server/src/routes/capabilityOperations.ts');assert.match(source,/FIELD_SERVICE_DISPATCH_ASSIGNEE_REQUIRED/);assert.match(source,/FIELD_SERVICE_DISPATCH_SCHEDULE_REQUIRED/);assert.match(source,/FIELD_SERVICE_DISPATCH_SCHEDULE_INVALID/);assert.match(source,/Set both appointment times before dispatch/);});

test('field service dispatch cannot bypass technician acceptance and only the assigned technician can accept',async()=>{const source=await read('server/src/routes/capabilityOperations.ts');assert.match(source,/DISPATCHED:\['ACCEPTED','CANCELLED'\]/);assert.match(source,/FIELD_SERVICE_ACCEPTANCE_ACTOR_MISMATCH/);assert.match(source,/current\.data\.assigned_to!==t\.actorId/);});

test('installation scheduling requires an accountable owner and future target date',async()=>{const source=await read('server/src/routes/capabilityOperations.ts');assert.match(source,/INSTALLATION_SCHEDULE_OWNER_REQUIRED/);assert.match(source,/INSTALLATION_SCHEDULE_DATE_REQUIRED/);assert.match(source,/INSTALLATION_SCHEDULE_DATE_INVALID/);assert.match(source,/current\.data\.owner_id/);assert.match(source,/current\.data\.due_at/);});

test('commissioning cannot be finalised as passed without at least one required test',async()=>{const migration=await read('supabase/v2/migrations/179_commissioning_test_execution.sql');assert.match(migration,/v_required_count=0/);assert.match(migration,/COMMISSIONING_REQUIRED_TESTS_MISSING/);assert.match(migration,/and is_required;/);});

test('commissioning acceptance requires an independent approver and immutable evidence',async()=>{const route=await read('server/src/routes/capabilityOperations.ts');const migration=await read('supabase/v2/migrations/180_commissioning_independent_acceptance.sql');assert.ok(route.includes('commissioning/:id/acceptance'));assert.ok(route.includes('organization.manage'));assert.match(route,/COMMISSIONING_ACCEPTANCE_REQUIRED/);assert.match(route,/accept_commissioning_run/);assert.match(migration,/COMMISSIONING_ACCEPTOR_MUST_BE_INDEPENDENT/);assert.match(migration,/performed_by=p_actor_id/);assert.match(migration,/COMMISSIONING_REQUIRED_TESTS_NOT_PASSED/);assert.match(migration,/commissioning_acceptances_append_only/);assert.match(migration,/status='ACCEPTED'/);});

test('commissioning workspace exposes independent acceptance only to authorised managers',async()=>{const ui=await read('client/src/components/NativeDomainOperations.tsx');const api=await read('client/src/lib/operational-api.ts');assert.ok(ui.includes('Accept these tests'));assert.ok(ui.includes("permissions.includes('organization.manage')"));assert.ok(ui.includes('acceptCommissioningRun'));assert.ok(api.includes('/commissioning/')&&api.includes('/acceptance'));});


test('native Sites validates coordinates and gives exact, opt-in Google Maps links', async () => {
  const { parseSitePin, siteDirectionsUrl, siteSatelliteUrl } = await import('../client/src/lib/site-pin.ts');
  assert.deepEqual(parseSitePin(' -15.4167 ', '28.2833'), {latitude:-15.4167,longitude:28.2833});
  assert.deepEqual(parseSitePin('0','0'), {latitude:0,longitude:0});
  assert.equal(parseSitePin(' ',''),undefined);
  for (const pair of [['-15',''],['91','28'],['0','-181'],['0x1','28'],['NaN','28'],['0','1e2']]) {
    assert.throws(()=>parseSitePin(...pair));
  }
  assert.equal(siteDirectionsUrl(null,28),undefined);
  assert.equal(siteSatelliteUrl(-15,181),undefined);
  const directions=new URL(siteDirectionsUrl(-15.4167,28.2833));
  assert.equal(directions.origin,'https://www.google.com');
  assert.equal(directions.pathname,'/maps/dir/');
  assert.equal(directions.searchParams.get('api'),'1');
  assert.equal(directions.searchParams.get('destination'),'-15.4167,28.2833');
  assert.equal(directions.searchParams.get('origin'),null);
  const satellite=new URL(siteSatelliteUrl(-15.4167,28.2833));
  assert.equal(satellite.origin,'https://www.google.com');
  assert.equal(satellite.searchParams.get('center'),'-15.4167,28.2833');
  assert.equal(satellite.searchParams.get('basemap'),'satellite');
  assert.equal(satellite.searchParams.get('map_action'),'map');
});

test('public place search opens Google Maps with only the typed place and town',async()=>{
  const {sitePlaceSearchUrl}=await import('../client/src/lib/site-pin.ts');
  assert.equal(sitePlaceSearchUrl('  '),undefined);
  assert.equal(sitePlaceSearchUrl('K'),undefined);
  assert.equal(sitePlaceSearchUrl('A'.repeat(161)),undefined);
  for (const query of ['Osaka, Lusaka','Kitwe Teaching Hospital, Kitwe','Shop & clinic? #2']) {
    const url=new URL(sitePlaceSearchUrl('  '+query+'  '));
    assert.equal(url.origin,'https://www.google.com');
    assert.equal(url.pathname,'/maps/search/');
    assert.deepEqual([...url.searchParams.keys()],['api','query']);
    assert.equal(url.searchParams.get('query'),query);
    assert.equal(url.searchParams.get('api'),'1');
  }
});

test('shared pin input uses exact coordinates, never silently selects a viewport or follows a short link',async()=>{
  const {parseSharedSitePin}=await import('../client/src/lib/site-pin.ts');
  const exact={latitude:-14.4265,longitude:28.4396};
  for (const text of [
    ' -14.4265, 28.4396 ', 'https://maps.google.com/?q=-14.4265%2C28.4396',
    'https://www.google.com/maps/search/?api=1&query=-14.4265%2C28.4396',
    'https://www.google.com/maps/place/Kabwe/@-14.42,28.43,17z/data=!3m1!4b1!4m2!3d-14.4265!4d28.4396',
  ]) assert.deepEqual(parseSharedSitePin(text),exact);
  for (const text of ['https://maps.app.goo.gl/abc','https://goo.gl/maps/abc']) {
    assert.throws(()=>parseSharedSitePin(text),/Open the short link/);
  }
  for (const text of [
    'https://www.google.com/maps/@-14.4265,28.4396,17z',
    'https://www.google.com/maps/dir/?destination=-14.4265,28.4396',
    'https://www.google.com/maps/@?api=1&map_action=map&center=-14.4265,28.4396',
    'https://www.google.com/maps/place/Test/data=!3d-14!4d28!3d-15!4d29',
    'https://google.com.example.test/maps?q=-14.4265,28.4396',
    'https://www.google.com@somewhere.example/maps?q=-14.4265,28.4396',
    'http://maps.google.com/?q=-14.4265,28.4396','91,28','', 'Kabwe',
  ]) assert.throws(()=>parseSharedSitePin(text));
});

test('Sites exposes optional Google Maps, pin capture and saved-site search without OpenStreetMap', async () => {
  const picker=await read('client/src/components/SitePinPicker.tsx');
  const ui=await read('client/src/components/NativeCapabilityWorkspace.tsx');
  const logic=await read('client/src/lib/site-pin.ts');
  for(const source of [picker,ui,logic,await read('client/vercel.json'),await read('vercel.json')]){
    assert.doesNotMatch(source,/openstreetmap|nominatim/i);
  }
  assert.doesNotMatch(picker+ui,/<iframe|mapTile/);
  assert.match(picker,/Paste a pin/);
  assert.match(picker,/Use my location/);
  assert.match(picker,/Enter coordinates manually/);
  assert.match(picker,/getCurrentPosition\(/);
  assert.match(picker,/Use or clear the pasted pin before saving/);
  assert.doesNotMatch(picker,/updateSiteLocation|createSite\(|type="submit"|fetch\(/);
  assert.equal((ui.match(/<SitePinPicker/g)??[]).length,2);
  assert.match(ui,/onSubmit=\{savePin\}/);
  assert.match(ui,/onSubmit=\{submitSite\}/);
  assert.match(ui,/Filter saved sites/);
  assert.match(picker,/const hasLiveMaps = Boolean\(GOOGLE_MAPS_API_KEY\)/);
  assert.match(picker,/SiteMapsProvider fallback=\{fallbackSearch\}/);
  assert.match(picker,/Find a place in Google Maps/);
  assert.match(ui,/Where is the site\?/);
  assert.match(picker,/Find a place in Google Maps/);
  assert.ok(ui.includes('updateSiteLocation(editingPin.id,pin.latitude,pin.longitude)'));
  assert.ok(ui.includes('listSites({search:siteSearch||undefined,page:sitePage,pageSize:25})'));
});

test('a late device location cannot replace a manually chosen or cancelled pin', async () => {
  const picker=await read('client/src/components/SitePinPicker.tsx');
  assert.match(picker,/const revision = \+\+locationRequest\.current/);
  assert.equal((picker.match(/if \(revision !== locationRequest\.current\) return/g)??[]).length,2);
  assert.match(picker,/function setPin\([^\n]+\) \{\n    cancelLocation\(\)/);
  assert.match(picker,/cancelLocation\(\); onLatitude\(/);
  assert.match(picker,/cancelLocation\(\); onLongitude\(/);
  assert.match(picker,/onClick=\{cancelLocation\}>\s*Cancel location lookup/);
  assert.match(picker,/useEffect\(\(\) => \(\) => \{ locationRequest\.current \+= 1;/);
});


test('foreground record reads coalesce in-flight events and skip hidden or stale views', async () => {
  const tab=Object.assign(new EventTarget(),{visibilityState:'visible'});
  const screen=new EventTarget();
  let now=1000,current=true,reads=0,finish;
  const inFlight=new Promise(resolve=>{finish=resolve;});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const dispose=subscribeToVisibleRecordReads({document:tab,window:screen,isSafe:()=>current,now:()=>now,
    read:()=>{reads++;return inFlight;}});
  screen.dispatchEvent(new Event('focus'));
  tab.dispatchEvent(new Event('visibilitychange'));
  screen.dispatchEvent(new Event('online'));
  await settle();
  assert.equal(reads,1);
  now+=2000;
  screen.dispatchEvent(new Event('focus'));
  await settle();
  assert.equal(reads,1);
  finish();
  await settle();
  tab.visibilityState='hidden';
  screen.dispatchEvent(new Event('online'));
  await settle();
  assert.equal(reads,1);
  tab.visibilityState='visible';
  screen.dispatchEvent(new Event('focus'));
  current=false;
  await settle();
  assert.equal(reads,1);
  current=true;
  now+=2000;
  screen.dispatchEvent(new Event('focus'));
  dispose();
  screen.dispatchEvent(new Event('online'));
  await settle();
  assert.equal(reads,1);
});

test('customer follow-ups use plain choices and status words; no screen asks for JSON', async () => {
  const source = await read('client/src/components/NativeDomainOperations.tsx');
  assert.match(source, /label:'What needs to happen',kind:'choice',required:true,options:customerFollowUpTypes/);
  for (const words of ['Call the customer back','Send a quote','Arrange a site survey','Remind about a payment']) assert.ok(source.includes(words), words);
  assert.match(source, /OPEN:'To do',CONTACTED:'Contacted',QUALIFIED:'Interested',ACTIVE:'In progress',INACTIVE:'On hold',CLOSED:'Done'/);
  assert.match(source, /statusLabel\(capabilityKey,row\.status\)/);
  assert.match(source, /statusLabel\(capabilityKey,x\)/);
  assert.doesNotMatch(source, /JSON\.parse|Enter a JSON object|Metrics JSON|kind:'json'/);
  assert.doesNotMatch(source, /label:'Operation type'/);
});

test('stock has its own work area and never goes through the generic record form', async () => {
  const ui = await read('client/src/components/NativeCapabilityWorkspace.tsx');
  const stock = await read('client/src/components/StockWorkspace.tsx');
  assert.match(ui, /capabilityKey==='STOCK'&&<StockWorkspace permissions=\{permissions\}/);
  assert.match(ui, /focusedRecord=capabilityKey!=='PORTFOLIO_REPORTING'&&capabilityKey!=='STOCK'&&capabilityKey!=='PAYGO'&&capabilityKey!=='SALES'/);
  for (const words of ['Receive from a supplier','Issue to a job or customer','Faulty, keep apart','Installed at a site (registers each unit as equipment)','Find a serial number']) assert.ok(stock.includes(words), words);
  assert.match(stock, /needsReason \? 'Reason \*'/);
  assert.match(stock, /setMovementId\(crypto\.randomUUID\(\)\)/);
});

test('pay-as-you-go accounts have their own screen and keep only a token hint', async () => {
  const ui = await read('client/src/components/NativeCapabilityWorkspace.tsx');
  const paygo = await read('client/src/components/PaygoWorkspace.tsx');
  assert.match(ui, /capabilityKey==='PAYGO'&&<PaygoWorkspace permissions=\{permissions\}/);
  for (const words of ['Out of credit since','Waiting for deposit','Record a payment','Last characters of the token','The full code stays in your PAYGo provider','Repossess or cancel']) assert.ok(paygo.includes(words), words);
  assert.match(paygo, /setPaymentRequest\(crypto\.randomUUID\(\)\)/);
});

test('quotes and invoices have their own screen; printed documents escape every value', async () => {
  const ui = await read('client/src/components/NativeCapabilityWorkspace.tsx');
  const sales = await read('client/src/components/SalesWorkspace.tsx');
  assert.match(ui, /capabilityKey==='SALES'&&<SalesWorkspace collectionsOn=\{collectionsOn\} permissions=\{permissions\} organizationName=\{organizationName\}/);
  for (const words of ['Accept and raise invoice','New invoice','Print or save as PDF','Receipts and payment follow-up for this invoice are in Payment follow-ups.','Void this invoice']) assert.ok(sales.includes(words), words);
  assert.doesNotMatch(sales,/document\.write|dangerouslySetInnerHTML/,'document preview renders through escaped React text');
  assert.match(sales,/\{previewDoc\.organizationName\}/);
  assert.match(sales,/\{row\.description\}/);
  assert.match(sales,/sales-document-preview/);
  const styles = await read('client/src/index.css');
  assert.match(styles,/body:has\(\.sales-document-preview\) \* \{ visibility: hidden/);
  assert.match(styles,/\.sales-print-hidden \{ display: none/);
  assert.match(sales, /setAcceptRequest\(crypto\.randomUUID\(\)\)/);
});

test('a payment check can credit the customer pay-as-you-go account once, with PAYGo write access', async () => {
  const panel = await read('client/src/components/PaymentCustomerAndToken.tsx');
  const apply = await read('client/src/components/PaygoPaymentApply.tsx');
  assert.match(panel, /areas\.paygo && <PaygoPaymentApply checkId=\{id\} customerId=\{savedCustomer\}/);
  assert.match(panel, /canWrite=\{areas\.paygoWrite\}/);
  assert.match(apply, /recordPaygoPayment\(accountId, \{ id: requestId, amount: Number\(value\), paymentCheckId: checkId/);
  assert.match(apply, /Number\(value\) > amount/);
  assert.match(apply, /Applied to pay-as-you-go account/);
});

test('stock screen keeps buying, receiving, counting and faulty stock as separate steps', async () => {
  const ops = await read('client/src/components/StockOperations.tsx');
  const stock = await read('client/src/components/StockWorkspace.tsx');
  assert.match(stock, /<StockOperations permissions=\{permissions\}/);
  assert.match(ops, /canOrder = permissions\.includes\('purchasing\.write'\), canStock = permissions\.includes\('stock\.write'\)/);
  assert.match(ops, /canStock && \['ORDERED', 'PARTLY_RECEIVED'\]\.includes\(order\.status\) && <button[\s\S]{0,300}?>Receive goods<\/button>/);
  for (const words of ['Count what is on the shelf without seeing the system figure','Someone other than the counter approves','Repaired, back into stock','Returned to the supplier','Swap a unit at a customer site','Close short']) assert.ok(ops.includes(words), words);
  assert.doesNotMatch(ops.slice(ops.indexOf("openCount.status === 'OPEN'"), ops.indexOf("openCount.status === 'SUBMITTED'")), /system_quantity|variance/, 'no system figure while counting');
});

test('invoices can be delivered from stock, credited and refunded', async () => {
  const sales = await read('client/src/components/SalesWorkspace.tsx');
  const after = await read('client/src/components/InvoiceAfterSales.tsx');
  assert.match(sales, /<InvoiceAfterSales invoice=\{openInvoice\.invoice\}/);
  for (const words of ['Deliver goods out of stock','Customer return or credit','first reduces what the customer still owes','Good, back into usable stock','Refund paid']) assert.ok(after.includes(words), words);
});
