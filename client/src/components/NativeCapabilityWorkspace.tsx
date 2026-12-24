import {subscribeToVisibleRecordReads} from '@/lib/visible-record-revalidation';
import {getActiveOrganizationId} from '@/lib/api';
import SitePinPicker from './SitePinPicker';
import CustomerSentLocations from './CustomerSentLocations';
import ResourcePicker from './ResourcePicker';
import { parseSitePin, siteDirectionsUrl, siteSatelliteUrl } from '../lib/site-pin';
import CustomerImport from './CustomerImport';
import {Link, useLocation, useSearchParams} from 'react-router-dom';
import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Building2, ChevronRight, Package, FileUp, Plus, UserRound } from 'lucide-react';
import NativeDomainOperations from './NativeDomainOperations';
import PortfolioReportWorkspace from './PortfolioReportWorkspace';
import WorkspaceResourceRecord from './WorkspaceResourceRecord';
import toast from 'react-hot-toast';
import StockWorkspace from './StockWorkspace';
import PaygoWorkspace from './PaygoWorkspace';
import SalesWorkspace from './SalesWorkspace';
import {
  createAsset, createCustomer, createSite, updateAsset, updateSite, updateSiteLocation, getOperationHistory, listAssets, listCustomers, listSites,
  getOperationalQueue, listParties, listPartyRelationshipTypes, makePartyCustomer, createParty, createPartyRelationship, type OperationHistoryRecord, type OperationalQueueItem, type Party, type PartyRelationshipType, type Asset, type Customer, type Site, type WorkCentreItem,
} from '@/lib/operational-api';

type CapabilityKey =
  | 'CUSTOMER_MANAGEMENT' | 'SITE_MANAGEMENT' | 'INSTALLATION' | 'COMMISSIONING' | 'WARRANTY'
  | 'MAINTENANCE' | 'FIELD_SERVICE' | 'PAYMENT_RECONCILIATION' | 'COLLECTIONS' | 'CUSTOMER_SUPPORT'
  | 'REMOTE_SERVICE' | 'MONITORING' | 'CONTRACT_MANAGEMENT' | 'PORTFOLIO_REPORTING' | 'STOCK' | 'PAYGO' | 'SALES';

type Activation = { state: 'AVAILABLE'|'PARTIAL'|'NOT_AVAILABLE'; supportedWorkflows: string[]; missingWorkflows: string[]; explanation: string };
const operationHistoryLabels:Record<string,string>={WORK:'Work',SITE_MANAGEMENT:'Inspection',INSTALLATION:'Installation',COMMISSIONING:'Commissioning',WARRANTY:'Warranty',MAINTENANCE:'Maintenance',FIELD_SERVICE:'Site visit',CUSTOMER_SUPPORT:'Customer support',REMOTE_SERVICE:'Remote service',MONITORING:'Monitoring',CONTRACT_MANAGEMENT:'Contract'};
type Props = {
  capabilityKey: CapabilityKey;
  organizationName: string;
  activation: Activation;
  enabled: boolean;
  authorized: boolean;
  permissions: string[];
  // Retained for compatibility with existing callers. The workspace uses the main navigation.
  onBack?: () => void;
  onOpenWork: (item: WorkCentreItem) => void;
  onOpenSituation: (item: OperationalQueueItem) => void;
  onOpenCustomer: (customerId: string) => void;
};

const definitions: Record<CapabilityKey, { title: string; description: string; taskTitle: string; taskDescription: string; workType: string; operation: string }> = {
  CUSTOMER_MANAGEMENT: { title:'Customers', description:'Find a customer, see their records and messages together, and assign follow-ups.', taskTitle:'Customer follow-up', taskDescription:'Record a specific task for this customer.', workType:'CONTACT_CUSTOMER', operation:'Create a party or customer record, assign a relationship role, or record a follow-up.' },
  SITE_MANAGEMENT: { title:'Sites', description:'Keep locations and equipment organised, and record site inspections with evidence.', taskTitle:'Site or asset work', taskDescription:'Review the existing site or asset record.', workType:'VISIT_SITE', operation:'Register a site, register an asset, and link the records to work.' },
  INSTALLATION: { title:'Installations', description:'Create installation orders, assign an owner, set a target date, and track progress with evidence.', taskTitle:'Installation work request', taskDescription:'Describe the installation activity, site requirements and expected outcome.', workType:'VISIT_SITE', operation:'Create and track an installation work request.' },
  COMMISSIONING: { title:'Commissioning', description:'Record checks and evidence, finalise test results, and have a separate manager review a passed handover.', taskTitle:'Commissioning visit', taskDescription:'Describe the system to be tested, checks required and evidence expected.', workType:'VISIT_SITE', operation:'Create and track a commissioning visit.' },
  WARRANTY: { title:'Warranty', description:'Record claims, manage equipment coverage and create review work when coverage is near expiry. Automatic expiry notifications are not available yet.', taskTitle:'Warranty investigation', taskDescription:'Describe the reported defect, product and warranty question to investigate.', workType:'INVESTIGATE', operation:'Create and track a warranty investigation.' },
  MAINTENANCE: { title:'Maintenance', description:'Create one time or repeating maintenance plans, schedule the next service, and create traceable work for your team.', taskTitle:'Maintenance work order', taskDescription:'Describe the maintenance required, observed condition and expected result.', workType:'VISIT_SITE', operation:'Create and track maintenance work.' },
  FIELD_SERVICE: { title:'Site visits', description:'Schedule site visits, assign an active technician, dispatch the visit for acceptance, and record its outcome.', taskTitle:'Field visit', taskDescription:'Describe the site visit, technician instructions and expected outcome.', workType:'VISIT_SITE', operation:'Create, track and close field visit work.' },
  PAYMENT_RECONCILIATION: { title:'Payment reconciliation', description:'Record transaction and settlement details, investigate differences, and document the reconciliation outcome. Automatic matching to payment providers is not connected.', taskTitle:'Payment reconciliation task', taskDescription:'Include the payment reference, amount, payer and discrepancy to investigate.', workType:'RECONCILE_PAYMENT', operation:'Create and track a payment reconciliation task.' },
  COLLECTIONS: { title:'Payment follow-ups', description:'Record payment obligations, track receipts, and schedule in workspace reminders for your team. Automatic customer messages and ageing reports are not available yet.', taskTitle:'Payment follow-up', taskDescription:'Record the outstanding amount, due context and agreed next contact.', workType:'CONTACT_CUSTOMER', operation:'Create and track a collection follow-up.' },
  CUSTOMER_SUPPORT: { title:'Customer support', description:'Manage cases, assign the next step, reply on WhatsApp from a case when the customer’s chat is linked, note replies made any other way, and see the time to first reply.', taskTitle:'Customer support case', taskDescription:'Describe the issue reported, impact and next action required.', workType:'INVESTIGATE', operation:'Create and track a customer support case.' },
  REMOTE_SERVICE: { title:'Remote service', description:'Plan remote diagnostic sessions, record safety checks, and track approval and outcome. Live remote access is not connected.', taskTitle:'Remote diagnostic investigation', taskDescription:'Describe the system, symptoms, evidence and diagnostic question.', workType:'INVESTIGATE', operation:'Create and track a remote diagnostic investigation.' },
  MONITORING: { title:'Monitoring', description:'Review recorded alerts and update their status with an outcome and evidence. Live device readings and alert rules are not available yet.', taskTitle:'Monitoring follow-up', taskDescription:'Describe the event or condition that needs investigation.', workType:'INVESTIGATE', operation:'Review recorded operational situations and create follow-up work.' },
  CONTRACT_MANAGEMENT: { title:'Contracts', description:'Keep contracts in a searchable register, assign agreed actions to your team and review overdue or upcoming dates.', taskTitle:'Contract review task', taskDescription:'Identify the parties, contract reference, review question and due date.', workType:'INVESTIGATE', operation:'Create and track a contract review task.' },
 PORTFOLIO_REPORTING: { title:'Reports', description:'Choose measures, save a report, run it against current records you can access, and download the results.', taskTitle:'Portfolio review', taskDescription:'Record an action arising from this portfolio review.', workType:'INVESTIGATE', operation:'Build and run a report using current business and work records.' },
  STOCK: { title:'Stock', description:'See what you hold and where, record every movement, and trace serial-numbered units to the site where they are installed.', taskTitle:'Stock task', taskDescription:'Describe the stock check or delivery.', workType:'GENERAL', operation:'stock' },
  PAYGO: { title:'Pay-as-you-go accounts', description:'Set up plans, open accounts for customers and devices, record payments and tokens, and see who is out of credit.', taskTitle:'Account follow-up', taskDescription:'Describe the follow-up for this account.', workType:'GENERAL', operation:'paygo' },
  SALES: { title:'Quotes and invoices', description:'Write quotes, record acceptance, raise invoices and collect them through Collections.', taskTitle:'Sales follow-up', taskDescription:'Describe the follow-up for this quote or invoice.', workType:'GENERAL', operation:'sales' },
};

function Field({label,value,onChange,placeholder,type='text',required=false}:{label:string;value:string;onChange:(v:string)=>void;placeholder?:string;type?:string;required?:boolean}) {
  return <label className="field-wrap"><span className="field-label">{label}</span><input className="field" type={type} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder} required={required}/></label>;
}

export default function NativeCapabilityWorkspace(props:Props) {
  const [params]=useSearchParams();
  if(props.capabilityKey==='SITE_MANAGEMENT'&&(params.has('siteId')||params.has('assetId'))) {
    const kind=params.has('assetId')?'asset':'site';
    const recordId=params.has('siteId')&&params.has('assetId')?'':params.get(kind==='asset'?'assetId':'siteId')||'';
    const organizationId=getActiveOrganizationId();
    const read=props.permissions.includes(kind==='asset'?'asset.read':'site.read');
    return <div className="cp-native-surface" data-native-capability={props.capabilityKey} data-native-view={kind}>
      <WorkspaceResourceRecord key={JSON.stringify([organizationId,kind,recordId,read,props.permissions])} kind={kind} recordId={recordId} permissions={props.permissions} organizationId={organizationId}/>
    </div>;
  }
  return <div className="cp-native-surface" data-native-capability={props.capabilityKey} data-native-view={params.has('recordId') ? 'record' : params.get('view') === 'import' ? 'import' : 'directory'}>
    <NativeCapabilityDirectory {...props}/>
  </div>;
}

function NativeCapabilityDirectory({capabilityKey,organizationName,activation,enabled,authorized,permissions,onBack,onOpenWork,onOpenSituation,onOpenCustomer}:Props) {
  const definition=definitions[capabilityKey];
  const location=useLocation();
  const [routeParams,setRouteParams]=useSearchParams();
  void onBack; // Console owns Back navigation.
  const focusedRecord=capabilityKey!=='PORTFOLIO_REPORTING'&&capabilityKey!=='STOCK'&&capabilityKey!=='PAYGO'&&capabilityKey!=='SALES'&&routeParams.has('recordId');
  const customerImportOpen=capabilityKey==='CUSTOMER_MANAGEMENT'&&routeParams.get('view')==='import'&&enabled&&authorized&&permissions.includes('customer.read')&&permissions.includes('customer.write');
  const importViewRef=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(capabilityKey!=='CUSTOMER_MANAGEMENT')return;
    window.scrollTo({top:0,left:0,behavior:'auto'});
    document.querySelector<HTMLElement>('.main-area')?.scrollTo({top:0,left:0,behavior:'auto'});
    if(customerImportOpen)importViewRef.current?.querySelector<HTMLElement>('h2')?.focus({preventScroll:true});
  },[capabilityKey,customerImportOpen]);
  const [situations,setSituations]=useState<OperationalQueueItem[]>([]);
  const [customers,setCustomers]=useState<Customer[]>([]);
  const [parties,setParties]=useState<Party[]>([]);
  const [partiesTruncated,setPartiesTruncated]=useState(false);
  const [partySearchInput,setPartySearchInput]=useState('');
  const [partySearch,setPartySearch]=useState('');
  const [partyFilter,setPartyFilter]=useState('');
  const [partySearchBusy,setPartySearchBusy]=useState(false);
  const [partySearchError,setPartySearchError]=useState('');
  const partyQuery=useRef('');
  const partyRead=useRef(0);
  const [relationshipTypes,setRelationshipTypes]=useState<PartyRelationshipType[]>([]);
  const [sites,setSites]=useState<Site[]>([]);
  const [assets,setAssets]=useState<Asset[]>([]);
  const [editingSite,setEditingSite]=useState<Site|null>(null);
  const [editingAsset,setEditingAsset]=useState<Asset|null>(null);
  const [historyTarget,setHistoryTarget]=useState<{kind:'site'|'asset';id:string;name:string}|null>(null);
  const [operationHistory,setOperationHistory]=useState<OperationHistoryRecord[]>([]);
  const [historyBusy,setHistoryBusy]=useState(false);
  const [busy,setBusy]=useState(true);
  const [saving,setSaving]=useState(false);
  const [customerId,setCustomerId]=useState('');
// The site form keeps its own customer, so choosing one there doesn't fill the equipment form.
const [siteCustomerId,setSiteCustomerId]=useState('');
  const [siteId,setSiteId]=useState('');
  const [siteName,setSiteName]=useState('');
  const [siteAddress,setSiteAddress]=useState('');
  const [siteLatitude,setSiteLatitude]=useState('');
  const [siteLongitude,setSiteLongitude]=useState('');
  const [editingPin,setEditingPin]=useState<{id:string;latitude:string;longitude:string}|null>(null);
  const [siteSearchInput,setSiteSearchInput]=useState('');
  const [siteSearch,setSiteSearch]=useState('');
  const [sitePage,setSitePage]=useState(1);
  const [siteRevision,setSiteRevision]=useState(0);
  const [siteDirectory,setSiteDirectory]=useState<{sites:Site[];total:number;pages:number}>({sites:[],total:0,pages:1});
  const [siteDirectoryBusy,setSiteDirectoryBusy]=useState(true);
  const [siteDirectoryError,setSiteDirectoryError]=useState('');
  const [siteDirectoryLoadedView,setSiteDirectoryLoadedView]=useState('');
  const [siteDirectoryFailedView,setSiteDirectoryFailedView]=useState('');
  const [directoryError,setDirectoryError]=useState('');
  const latestDirectoryRead=useRef(0),latestSiteRead=useRef(0);
  const canReadSites=authorized&&permissions.includes('site.read')&&capabilityKey==='SITE_MANAGEMENT';
  const [assetType,setAssetType]=useState('');
  const [manufacturer,setManufacturer]=useState('');
  const [model,setModel]=useState('');
  const [serialNumber,setSerialNumber]=useState('');
  const [partyName,setPartyName]=useState('');
  const [partyKind,setPartyKind]=useState<'PERSON'|'ORGANIZATION'|'UNCLASSIFIED'>('ORGANIZATION');
  const [partyEmail,setPartyEmail]=useState('');
  const [partyPhone,setPartyPhone]=useState('');
  const [partyRole,setPartyRole]=useState(()=>permissions.includes('customer.write')?'CUSTOMER':'CLIENT');
  const [partyRoleSelections,setPartyRoleSelections]=useState<Record<string,string>>({});
  const [editingRoles,setEditingRoles]=useState(false);
  const [addingParty,setAddingParty]=useState(false);
  const [partyRoleBusy,setPartyRoleBusy]=useState('');

  const organizationAtView=getActiveOrganizationId();
  const siteView=JSON.stringify([organizationAtView,siteSearch,sitePage,canReadSites]);
  const siteReadKey=JSON.stringify([siteView,siteRevision]);
  const activeSiteView=useRef(siteReadKey);
  useLayoutEffect(()=>{activeSiteView.current=siteReadKey;},[siteReadKey]);
  const keepSitesVisible=siteDirectoryLoadedView===siteView;
  const siteReadFailed=siteDirectoryFailedView===siteView;
  const directoryScope=JSON.stringify([organizationAtView,capabilityKey,authorized,permissions]);
  const activeDirectoryScope=useRef(directoryScope);
  useLayoutEffect(()=>{activeDirectoryScope.current=directoryScope;},[directoryScope]);
  // Search the full tenant directory, not merely the first locally loaded 100.
  // An in-flight result cannot replace a newer query, including background refresh.
  const readParties=useCallback(async(search:string,quiet=false)=>{
    const request=++partyRead.current;
    const current=()=>request===partyRead.current&&partyQuery.current===search&&activeDirectoryScope.current===directoryScope&&getActiveOrganizationId()===organizationAtView;
    if(!quiet)setPartySearchBusy(true);
    setPartySearchError('');
    try {
      const result=await listParties(search);
      if(current()){setParties(result.parties||[]);setPartiesTruncated(Boolean(result.truncated));setPartySearch(search);}
    }catch{
      if(current())setPartySearchError('Could not search customers and contacts. Try again.');
    }finally{if(current())setPartySearchBusy(false);}
  },[directoryScope,organizationAtView]);
  useEffect(()=>{
    if(capabilityKey!=='CUSTOMER_MANAGEMENT'||!authorized||!permissions.includes('relationship.read'))return;
    const search=partySearchInput.trim();
    if(search===partyQuery.current)return;
    partyQuery.current=search;
    partyRead.current++;
    setPartySearchBusy(true);
    const timer=window.setTimeout(()=>void readParties(search),250);
    return()=>{window.clearTimeout(timer);};
  },[partySearchInput.trim(),capabilityKey,authorized,permissions.join('|'),readParties]);
  const load=useCallback(async(quiet=false)=>{
    if(activeDirectoryScope.current!==directoryScope||getActiveOrganizationId()!==organizationAtView)return;
    const request=++latestDirectoryRead.current;
    const current=()=>request===latestDirectoryRead.current&&activeDirectoryScope.current===directoryScope&&getActiveOrganizationId()===organizationAtView;
    if(!quiet)setBusy(true);
    setDirectoryError('');
    try {
      const jobs:Promise<unknown>[]=[];
      if(!quiet&&authorized&&capabilityKey==='MONITORING'&&permissions.includes('situation.read')&&permissions.includes('work.read')) jobs.push(getOperationalQueue().then(r=>{if(current())setSituations(r.situations||[]);}));
      if(authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&(!quiet||capabilityKey==='CUSTOMER_MANAGEMENT')&&permissions.includes('customer.read')) jobs.push(listCustomers({page:1,pageSize:100}).then(r=>{if(current())setCustomers(r.customers||[]);}));
      if(authorized&&(!quiet||capabilityKey==='CUSTOMER_MANAGEMENT')&&permissions.includes('relationship.read')) jobs.push(listPartyRelationshipTypes().then(t=>{if(current())setRelationshipTypes(t.relationshipTypes||[]);}));
      if(authorized&&capabilityKey==='CUSTOMER_MANAGEMENT'&&permissions.includes('relationship.read'))jobs.push(readParties(partyQuery.current,quiet));
      else if(authorized&&!quiet&&permissions.includes('relationship.read'))jobs.push(listParties().then(p=>{if(current()){setParties(p.parties||[]);setPartiesTruncated(Boolean(p.truncated));}}));
      if(!quiet&&authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&permissions.includes('site.read')) jobs.push(listSites().then(r=>{if(current())setSites(r.sites||[]);}));
      if(authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&(!quiet||capabilityKey==='SITE_MANAGEMENT')&&permissions.includes('asset.read')) jobs.push(listAssets().then(r=>{if(current())setAssets(r.assets||[]);}));
      const results=await Promise.allSettled(jobs);
      const failed=results.find(result=>result.status==='rejected');
      if(failed?.status==='rejected')throw failed.reason;
    } catch(error) {
      if(!current())return;
      const message=error instanceof Error?error.message:'Could not load capability records';
      if(capabilityKey==='SITE_MANAGEMENT'||capabilityKey==='CUSTOMER_MANAGEMENT')setDirectoryError(message);
      else toast.error(message);
    } finally { if(current())setBusy(false); }
  },[authorized,capabilityKey,permissions.join('|'),organizationAtView,directoryScope,readParties]);
  useEffect(()=>{void load();return()=>{latestDirectoryRead.current++;partyRead.current++;};},[load]);
  const visibleDirectoryLoad=useRef(load);
  useLayoutEffect(()=>{visibleDirectoryLoad.current=load;return()=>{visibleDirectoryLoad.current=async()=>{};};},[load]);
  const reloadDirectory=useCallback(()=>visibleDirectoryLoad.current(),[]);


  const loadSites=useCallback(async(quiet=false)=>{
    if(!canReadSites||activeSiteView.current!==siteReadKey||getActiveOrganizationId()!==organizationAtView)return;
    const request=++latestSiteRead.current;
    const current=()=>request===latestSiteRead.current&&activeSiteView.current===siteReadKey&&getActiveOrganizationId()===organizationAtView;
    if(!quiet)setSiteDirectoryBusy(true);
    setSiteDirectoryError('');setSiteDirectoryFailedView('');
    try{
      const result=await listSites({search:siteSearch||undefined,page:sitePage,pageSize:25});
      if(!current())return;
      setSiteDirectory({sites:result.sites,total:result.total??result.sites.length,pages:Math.max(1,result.totalPages??1)});
      setSiteDirectoryLoadedView(siteView);
    }catch(error){
      if(current()){setSiteDirectoryError(error instanceof Error?error.message:'Could not load locations');setSiteDirectoryFailedView(siteView);}
    }finally{if(current())setSiteDirectoryBusy(false);}
  },[canReadSites,siteSearch,sitePage,siteView,siteReadKey,organizationAtView]);
  useEffect(()=>{void loadSites();return()=>{latestSiteRead.current++;};},[loadSites,siteRevision]);
  const canRevalidateDirectories=enabled&&authorized&&!focusedRecord&&!customerImportOpen&&(capabilityKey==='SITE_MANAGEMENT'||capabilityKey==='CUSTOMER_MANAGEMENT');
  const editingDirectory=Boolean(editingSite||editingPin||editingAsset||siteName.trim()||assetType.trim()||manufacturer.trim()||model.trim()||serialNumber.trim()||partyName.trim()||partyEmail.trim()||partyPhone.trim()||Object.values(partyRoleSelections).some(Boolean));
  useEffect(()=>{
    if(!canRevalidateDirectories)return;
    return subscribeToVisibleRecordReads({document,window,isSafe:()=>!busy&&!saving&&!partyRoleBusy&&!partySearchBusy&&!editingDirectory&&(!canReadSites||!siteDirectoryBusy)&&getActiveOrganizationId()===organizationAtView,
      read:async()=>{await Promise.all([load(true),canReadSites?loadSites(true):null]);}});
  },[canRevalidateDirectories,busy,saving,partyRoleBusy,partySearchBusy,editingDirectory,canReadSites,siteDirectoryBusy,organizationAtView,load,loadSites]);

  const submitSite=async(event:FormEvent)=>{
    event.preventDefault();
    if(!enabled||!authorized||!permissions.includes('site.write'))return;
    setSaving(true);
    try {
      const pin=parseSitePin(siteLatitude,siteLongitude);
      await createSite({name:siteName.trim(),address:siteAddress.trim()||undefined,customerId:siteCustomerId||undefined,...(pin??{})});
      toast.success('Site registered.');setSiteName('');setSiteCustomerId('');setSiteAddress('');setSiteLatitude('');setSiteLongitude('');setSiteRevision(value=>value+1);await reloadDirectory();
    } catch(error){toast.error(error instanceof Error?error.message:'Could not register site');}
    finally{setSaving(false);}
  };

  const submitAsset=async(event:FormEvent)=>{
    event.preventDefault();
    if(!enabled||!authorized||!permissions.includes('asset.write')||!permissions.includes('asset.read'))return;
    setSaving(true);
    try {
      await createAsset({assetType:assetType.trim(),manufacturer:manufacturer.trim()||undefined,model:model.trim()||undefined,serialNumber:serialNumber.trim()||undefined,customerId:customerId||undefined,siteId:siteId||undefined});
      toast.success('Asset registered.');setCustomerId('');setSiteId('');setAssetType('');setManufacturer('');setModel('');setSerialNumber('');await reloadDirectory();
    } catch(error){toast.error(error instanceof Error?error.message:'Could not register asset');}
    finally{setSaving(false);}
  };

  const saveSite=async(event:FormEvent)=>{
    event.preventDefault();
    if(!editingSite||!enabled||!authorized||!permissions.includes('site.write'))return;
    setSaving(true);
    try{await updateSite(editingSite.id,{name:editingSite.name,address:editingSite.address||null,status:editingSite.status as 'ACTIVE'|'INACTIVE'|'ARCHIVED'});toast.success('Location updated.');setEditingSite(null);setSiteRevision(value=>value+1);await reloadDirectory();}
    catch(error){toast.error(error instanceof Error?error.message:'Could not update location');}
    finally{setSaving(false);}
  };

  const savePin=async(event:FormEvent)=>{
    event.preventDefault();
    if(!editingPin||!enabled||!authorized||!permissions.includes('site.write'))return;
    setSaving(true);
    try {
      const pin=parseSitePin(editingPin.latitude,editingPin.longitude);
      if(!pin)throw new Error('Enter both coordinates before saving a map pin.');
      const result=await updateSiteLocation(editingPin.id,pin.latitude,pin.longitude);
      if(result.site.id!==editingPin.id||result.site.latitude!==pin.latitude||result.site.longitude!==pin.longitude)throw new Error('The saved pin could not be confirmed. Reload the locations before trying again.');
      toast.success('Map pin saved.');setEditingPin(null);setSiteRevision(value=>value+1);await reloadDirectory();
    } catch(error){toast.error(error instanceof Error?error.message:'Could not save map pin');}
    finally{setSaving(false);}
  };

  const saveAsset=async(event:FormEvent)=>{
    event.preventDefault();
    if(!editingAsset||!enabled||!authorized||!permissions.includes('asset.write'))return;
    setSaving(true);
    try{await updateAsset(editingAsset.id,{assetType:editingAsset.asset_type,manufacturer:editingAsset.manufacturer||null,model:editingAsset.model||null,serialNumber:editingAsset.serial_number||null,status:editingAsset.status as 'ACTIVE'|'INACTIVE'|'FAULTED'|'RETIRED',customerId:editingAsset.customer_id,siteId:editingAsset.site_id,installedAt:editingAsset.installed_at||null});toast.success('Equipment record updated.');setEditingAsset(null);await reloadDirectory();}
    catch(error){toast.error(error instanceof Error?error.message:'Could not update equipment record');}
    finally{setSaving(false);}
  };

  const toggleOperationHistory=async(kind:'site'|'asset',id:string,name:string)=>{
    if(historyTarget?.id===id&&historyTarget.kind===kind){setHistoryTarget(null);setOperationHistory([]);return;}
    setHistoryBusy(true);
    try{
      const result=await getOperationHistory(kind==='site'?{siteId:id}:{assetId:id});
      setHistoryTarget({kind,id,name});setOperationHistory(result.history||[]);
    }catch(error){toast.error(error instanceof Error?error.message:'Could not load activity');}
    finally{setHistoryBusy(false);}
  };

  const addPartyRole=async(partyId:string)=>{
    const role=partyRoleSelections[partyId];
    if(!role||!enabled||!authorized||!permissions.includes('relationship.write'))return;
    setPartyRoleBusy(partyId);
    try {
      await createPartyRelationship(partyId,{relationshipType:role});
      toast.success('Relationship role added.');
      setPartyRoleSelections(current=>({...current,[partyId]:''}));
      await reloadDirectory();
    } catch(error){toast.error(error instanceof Error?error.message:'Could not add relationship role');}
    finally{setPartyRoleBusy('');}
  };

  const makeCustomer=async(party:Party)=>{
    if(!enabled||!authorized||!permissions.includes('relationship.write')||!permissions.includes('customer.write'))return;
    setPartyRoleBusy(party.id);
    try {
      const result=await makePartyCustomer(party.id);
      toast.success(party.display_name+' is now a customer.');
      await reloadDirectory();
      if(result.customer?.id)onOpenCustomer(result.customer.id);
    } catch(error){toast.error(error instanceof Error?error.message:'Could not make this contact a customer');}
    finally{setPartyRoleBusy('');}
  };

  const submitParty=async(event:FormEvent)=>{
    event.preventDefault();
    if(!enabled||!authorized||!permissions.includes('relationship.write'))return;
    if(partyRole==='CUSTOMER'&&(!permissions.includes('customer.write')||!permissions.includes('customer.read'))){toast.error('Your membership cannot create customer records.');return;}
    setSaving(true);
    try {
      let partyId:string;
      if(partyRole==='CUSTOMER'){
        const customerResult=await createCustomer({name:partyName.trim(),email:partyEmail.trim()||undefined,phone:partyPhone.trim()||undefined});
        partyId=customerResult.customer.party_id||'';
        if(!partyId)throw new Error('The customer record was created without its linked party identifier.');
      }else{
        const partyResult=await createParty({partyKind,displayName:partyName.trim(),email:partyEmail.trim()||undefined,phone:partyPhone.trim()||undefined});
        partyId=partyResult.party.id;
      }
      try {
        if(partyRole) await createPartyRelationship(partyId,{relationshipType:partyRole});
      } catch(roleError) {
        await reloadDirectory();
        toast.error((partyRole==='CUSTOMER'?'The customer was added':'The contact was added')+', but their role was not saved. Try “Change roles” to add it.');
        return;
      }
      toast.success(partyRole==='CUSTOMER'?'Customer added.':'Contact added.');
      setPartyName('');setPartyEmail('');setPartyPhone('');setPartyRole(permissions.includes('customer.write')?'CUSTOMER':'CLIENT');setAddingParty(false);await reloadDirectory();
    } catch(error){toast.error(error instanceof Error?error.message:'Could not create relationship record');}
    finally{setSaving(false);}
  };

  if(customerImportOpen) {
    return <div className="native-capability" ref={importViewRef}>
      <button type="button" className="back-link" onClick={()=>{const next=new URLSearchParams(routeParams);next.delete('view');setRouteParams(next);}}><ArrowLeft size={15}/> Back to customers</button>
      <section className="panel"><CustomerImport onImported={()=>void reloadDirectory()}/></section>
    </div>;
  }

  if(focusedRecord&&enabled&&authorized)return <div className="native-capability"><NativeDomainOperations capabilityKey={capabilityKey} permissions={permissions} customers={customers} sites={sites} assets={assets} onChanged={reloadDirectory} onOpenWork={onOpenWork}/></div>;

  return <div className="native-capability">
    <header className="page-title"><div><h1>{definition.title}</h1><p>{definition.description}</p></div></header>
    {!authorized&&<div className="notice"><strong>You don’t have access to this work area.</strong> Ask the business owner if you need it.</div>}
    {authorized&&!enabled&&<div className="notice"><strong>This work area is switched off for {organizationName}.</strong> {permissions.includes('organization.manage')?<><span>Switch it on in </span><Link to={'/workspace/settings/capabilities?returnTo='+encodeURIComponent(location.pathname+location.search)}>Work areas</Link><span>. You will come straight back here when you save.</span></>:<span>Ask the business owner to switch it on.</span>}</div>}
    {directoryError&&<div className="notice" role="alert"><p>{directoryError}</p><button className="button button-light" type="button" disabled={busy||saving} onClick={()=>void load()}>Try again</button></div>}
    {capabilityKey==='CUSTOMER_MANAGEMENT'&&enabled&&authorized&&permissions.includes('customer.read')&&<div className="button-row">
      {!permissions.includes('relationship.read')&&<ResourcePicker searchOnly kind="customer" label="customers" value="" initial={[]} canSearch={permissions.includes('customer.read')} onChange={onOpenCustomer}/>}
      {permissions.includes('relationship.write')&&<button type="button" className="button button-dark" aria-expanded={addingParty} onClick={()=>setAddingParty(open=>!open)}><Plus size={15}/> Add a customer</button>}
      {permissions.includes('customer.write')&&<Link className="button button-light" to="?view=import"><FileUp size={15}/> Import customers</Link>}
    </div>}
    <div className="native-capability-content">
      {capabilityKey==='CUSTOMER_MANAGEMENT'&&enabled&&authorized&&permissions.includes('relationship.write')&&addingParty&&<form className="panel form-stack" aria-label="Add a customer or contact" onSubmit={submitParty}>
        <h2>Add a customer or contact</h2>
        <Field label="Name" value={partyName} onChange={setPartyName} placeholder="Person or organisation" required/>
        <div className="two-fields"><label className="field-wrap"><span className="field-label">Person or organisation?</span><select className="field" value={partyKind} onChange={e=>setPartyKind(e.target.value as typeof partyKind)}><option value="PERSON">Individual</option><option value="ORGANIZATION">Organisation</option></select></label>
        <label className="field-wrap"><span className="field-label">How do you work with them?</span><select className="field" value={partyRole} onChange={e=>setPartyRole(e.target.value)}>{relationshipTypes.filter(item=>item.is_active&&(item.key!=='CUSTOMER'||permissions.includes('customer.write'))).map(item=><option key={item.id} value={item.key}>{item.label}</option>)}</select></label></div>
        <div className="two-fields"><Field label="Email (optional)" value={partyEmail} onChange={setPartyEmail} type="email"/><Field label="Phone (optional)" value={partyPhone} onChange={setPartyPhone}/></div>
        <div className="button-row"><button className="button button-dark" disabled={saving||relationshipTypes.length===0}>Save</button><button type="button" className="button button-light" onClick={()=>setAddingParty(false)}>Cancel</button></div>
        {relationshipTypes.length===0&&<small className="muted">Relationship roles are not available to this organisation yet.</small>}
      </form>}
      {capabilityKey==='CUSTOMER_MANAGEMENT'&&permissions.includes('relationship.read')&&(()=>{const shown=parties.filter(party=>!partyFilter||(partyFilter==='CUSTOMER'?Boolean(party.customerId)||party.relationships?.some(role=>role.status==='ACTIVE'&&role.type?.key==='CUSTOMER'):party.relationships?.some(role=>role.status==='ACTIVE'&&role.type?.key===partyFilter)));return <section className="native-capability-section"><header><div><h2>Customers and contacts</h2></div><span className="muted">{partySearchBusy||partySearchError?'':shown.length+(partiesTruncated?'+':'')+' '+(partySearch?'found':'people and businesses')}</span>{enabled&&permissions.includes('relationship.write')&&<button type="button" className="button button-light" aria-pressed={editingRoles} onClick={()=>setEditingRoles(on=>!on)}>{editingRoles?'Done':'Change roles'}</button>}</header>
        <form className="form-stack" role="search" aria-label="Customers and contacts" onSubmit={event=>{event.preventDefault();void readParties(partyQuery.current);}}>
          <div className="two-fields"><Field label="Find a customer or contact" value={partySearchInput} onChange={setPartySearchInput} placeholder="Name, phone or email"/><label className="field-wrap"><span className="field-label">Show</span><select className="field" value={partyFilter} onChange={event=>setPartyFilter(event.target.value)}><option value="">Everyone</option><option value="CUSTOMER">Customers only</option>{relationshipTypes.filter(role=>role.is_active&&role.key!=='CUSTOMER').map(role=><option key={role.id} value={role.key}>{role.label}</option>)}</select></label></div>
          {partySearchInput&&<button className="button button-light" type="button" onClick={()=>setPartySearchInput('')}>Clear search</button>}
          {partySearchError&&<div role="alert"><p>{partySearchError}</p><button className="button button-light" type="button" onClick={()=>void readParties(partyQuery.current)}>Try again</button></div>}
        </form>
        {partySearchBusy||partySearchInput.trim()!==partySearch&&!partySearchError?<p className="muted" role="status">Searching customers and contacts…</p>:partySearchError?null:parties.length===0&&busy?<p className="muted" role="status">Loading customers and contacts…</p>:parties.length===0&&directoryError?null:shown.length===0?<p className="muted">{partySearch||partyFilter?'Nobody matches this search.':'No customers yet. Add your first one, or import a spreadsheet.'}</p>:<div className="native-record-list">{shown.map(party=>{const activeRoles=party.relationships?.filter(role=>role.status==='ACTIVE')||[];const isCustomer=Boolean(party.customerId)||customers.some(customer=>customer.party_id===party.id);const availableRoles=relationshipTypes.filter(role=>role.is_active&&!activeRoles.some(active=>active.relationship_type_id===role.id)&&(role.key!=='CUSTOMER'||isCustomer));const roleNames=activeRoles.map(role=>role.type?.label||'Contact');if(isCustomer&&!activeRoles.some(role=>role.type?.key==='CUSTOMER'))roleNames.unshift('Customer');const meta=[roleNames.join(', ')||'Contact',party.phone||party.email||''].filter(Boolean).join(' · ');const Icon=party.party_kind==='PERSON'?UserRound:Building2;const opens=Boolean(party.customerId&&permissions.includes('customer.read'));
          if(opens&&!editingRoles)return <button type="button" key={party.id} className="native-record-open" onClick={()=>onOpenCustomer(party.customerId!)}><Icon size={18} aria-hidden="true"/><span className="native-record-copy"><b>{party.display_name}</b><small>{meta}</small></span><ChevronRight size={16} aria-hidden="true"/></button>;
          return <article key={party.id} style={{flexWrap:'wrap'}}><Icon size={18}/><div className="native-record-copy" style={{flex:'1 1 220px',minWidth:0}}><b>{party.display_name}</b><small>{meta}</small></div><div className="button-row" style={{flexWrap:'wrap'}}>{opens&&<button className="button button-light" type="button" onClick={()=>onOpenCustomer(party.customerId!)}>Open</button>}{!isCustomer&&enabled&&permissions.includes('relationship.write')&&permissions.includes('customer.write')&&<button className="button button-light" type="button" disabled={partyRoleBusy===party.id} onClick={()=>void makeCustomer(party)}>Make customer</button>}{editingRoles&&enabled&&permissions.includes('relationship.write')&&availableRoles.length>0&&<div className="native-role-add"><select className="field" aria-label={'Add a role for '+party.display_name} value={partyRoleSelections[party.id]||''} onChange={event=>setPartyRoleSelections(current=>({...current,[party.id]:event.target.value}))}><option value="">Add role…</option>{availableRoles.map(role=><option key={role.id} value={role.key}>{role.label}</option>)}</select><button className="button button-light" type="button" disabled={!partyRoleSelections[party.id]||partyRoleBusy===party.id} onClick={()=>void addPartyRole(party.id)}>Add</button></div>}</div></article>;})}</div>}
        {partiesTruncated&&!partySearchBusy&&!partySearchError&&<p className="muted">Showing the first 100 by name. Search to find anyone else.</p>}
      </section>;})()}

      {enabled&&authorized&&capabilityKey==='PORTFOLIO_REPORTING'&&<PortfolioReportWorkspace permissions={permissions}/>}
      {enabled&&authorized&&capabilityKey==='STOCK'&&<StockWorkspace permissions={permissions} sites={sites} customers={customers}/>}
      {enabled&&authorized&&capabilityKey==='PAYGO'&&<PaygoWorkspace permissions={permissions} customers={customers} sites={sites} assets={assets}/>}
      {enabled&&authorized&&capabilityKey==='SALES'&&<SalesWorkspace permissions={permissions} organizationName={organizationName} customers={customers} sites={sites}/>}
      {enabled&&authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&capabilityKey!=='SITE_MANAGEMENT'&&capabilityKey!=='STOCK'&&capabilityKey!=='PAYGO'&&capabilityKey!=='SALES'&&<NativeDomainOperations capabilityKey={capabilityKey} permissions={permissions} customers={customers} sites={sites} assets={assets} onChanged={reloadDirectory} onOpenWork={onOpenWork}/>}
    </div>
    {capabilityKey==='SITE_MANAGEMENT'&&<section className="native-capability-section">
      <header><div><h2>All sites</h2></div>{canReadSites&&keepSitesVisible&&<span className="muted">{siteDirectory.total} {siteSearch?(siteDirectory.total===1?'match':'matches'):(siteDirectory.total===1?'record':'records')}</span>}</header>
      {canReadSites&&<form className="form-stack" role="search" aria-label="Registered sites" onSubmit={event=>{event.preventDefault();setSiteSearch(siteSearchInput.trim());setSitePage(1);setEditingSite(null);setEditingPin(null);}}>
        <Field label="Find a site by name or address" value={siteSearchInput} onChange={setSiteSearchInput} placeholder="e.g. Kabwe or warehouse"/>
        <div className="button-row"><button className="button button-dark" type="submit">Search saved sites</button>{(siteSearch||siteSearchInput)&&<button className="button button-light" type="button" onClick={()=>{setSiteSearchInput('');setSiteSearch('');setSitePage(1);setEditingSite(null);setEditingPin(null);}}>Clear search</button>}</div>
      </form>}
      {enabled&&authorized&&permissions.includes('site.write')&&<details><summary>Register a site</summary><form className="panel form-stack" onSubmit={submitSite}><Field label="Site name" value={siteName} onChange={setSiteName} placeholder="e.g. Main office or warehouse" required/><Field label="Where is the site?" value={siteAddress} onChange={setSiteAddress} placeholder="e.g. Near the market in Kitwe, behind the clinic"/><SitePinPicker latitude={siteLatitude} longitude={siteLongitude} onLatitude={setSiteLatitude} onLongitude={setSiteLongitude} onPin={(latitude,longitude)=>{setSiteLatitude(latitude);setSiteLongitude(longitude);}}/><ResourcePicker kind="customer" label="Customer" value={siteCustomerId} initial={customers} canSearch={permissions.includes('customer.read')} onChange={setSiteCustomerId}/><CustomerSentLocations customerId={siteCustomerId} canRead={['communication.read','customer.read'].every(permission=>permissions.includes(permission))} hasPin={Boolean(siteLatitude.trim()||siteLongitude.trim())} onUse={(latitude,longitude)=>{setSiteLatitude(latitude);setSiteLongitude(longitude);}}/><button className="button button-dark" disabled={saving}>Save site <ArrowRight size={15}/></button></form></details>}
      {siteReadFailed&&<div className="notice" role="alert"><p>{siteDirectoryError}{keepSitesVisible?' Showing the last loaded locations.':''}</p><button className="button button-light" type="button" disabled={siteDirectoryBusy||saving} onClick={()=>void loadSites(keepSitesVisible)}>Try again</button></div>}
      {!canReadSites?<p className="muted">Your membership cannot view registered sites.</p>:!keepSitesVisible?(siteReadFailed?null:<p className="muted" role="status">Loading sites…</p>):siteDirectory.sites.length===0?<p className="muted">{siteSearch?'No sites match this name or address.':'No sites registered yet.'}</p>:<div className="native-record-list">{siteDirectory.sites.map(site=>{const directions=siteDirectionsUrl(site.latitude,site.longitude);const satellite=siteSatelliteUrl(site.latitude,site.longitude);return <article key={site.id} className="site-row"><Building2 size={18}/><div className="native-record-copy"><b>{site.name}</b><small>{[site.address||'No address yet',site.status&&site.status!=='ACTIVE'?site.status.charAt(0)+site.status.slice(1).toLowerCase():'',directions?'Map pin saved':'No map pin yet'].filter(Boolean).join(' · ')}</small></div><div className="site-row-actions">{directions&&satellite&&<div className="button-row" aria-label={'Google Maps links for '+site.name}><a className="button button-light" href={directions} target="_blank" rel="noopener noreferrer">Directions</a><a className="button button-light" href={satellite} target="_blank" rel="noopener noreferrer">View satellite</a></div>}<button className="button button-light" type="button" onClick={()=>void toggleOperationHistory('site',site.id,site.name)}>{historyTarget?.id===site.id&&historyTarget.kind==='site'?'Hide activity':'View activity'}</button>{enabled&&permissions.includes('site.write')&&<div className="button-row"><button className="button button-light" type="button" onClick={()=>{setEditingPin(null);setEditingSite(site);}}>Edit location</button><button className="button button-light" type="button" onClick={()=>{setEditingSite(null);setEditingPin({id:site.id,latitude:site.latitude?.toString()??'',longitude:site.longitude?.toString()??''});}}>{directions?'Edit pin':'Add pin'}</button></div>}</div>{editingSite?.id===site.id&&<form className="form-stack" style={{flexBasis:'100%'}} onSubmit={saveSite}><Field label="Location name" value={editingSite.name} onChange={name=>setEditingSite(current=>current?{...current,name}:null)} required/><Field label="Where is the site?" value={editingSite.address||''} onChange={address=>setEditingSite(current=>current?{...current,address}:null)}/><label className="field-wrap"><span className="field-label">Status</span><select className="field" value={editingSite.status} onChange={event=>setEditingSite(current=>current?{...current,status:event.target.value}:null)}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="ARCHIVED">Archived</option></select></label><div className="button-row"><button className="button button-dark" disabled={saving}>Save location</button><button className="button button-light" type="button" onClick={()=>setEditingSite(null)}>Cancel</button></div></form>}{editingPin?.id===site.id&&<form className="form-stack" style={{flexBasis:'100%'}} onSubmit={savePin}><SitePinPicker key={site.id} latitude={editingPin.latitude} longitude={editingPin.longitude} onPin={(latitude,longitude)=>setEditingPin(current=>current?.id===site.id?{...current,latitude,longitude}:current)} onLatitude={latitude=>setEditingPin(current=>current?{...current,latitude}:null)} onLongitude={longitude=>setEditingPin(current=>current?{...current,longitude}:null)}/>{typeof site.customer_id==='string'&&<CustomerSentLocations customerId={site.customer_id} canRead={['communication.read','customer.read'].every(permission=>permissions.includes(permission))} hasPin={Boolean(editingPin.latitude.trim()||editingPin.longitude.trim())} onUse={(latitude,longitude)=>setEditingPin(current=>current?.id===site.id?{...current,latitude,longitude}:current)}/>}<div className="button-row"><button className="button button-dark" disabled={saving}>Save map pin</button><button className="button button-light" type="button" onClick={()=>setEditingPin(null)}>Cancel</button></div></form>}</article>;})}</div>}
      {canReadSites&&keepSitesVisible&&siteDirectory.pages>1&&<div className="button-row"><button className="button button-light" type="button" disabled={sitePage<=1} onClick={()=>setSitePage(page=>page-1)}>Previous locations</button><span>Page {sitePage} of {siteDirectory.pages}</span><button className="button button-light" type="button" disabled={sitePage>=siteDirectory.pages} onClick={()=>setSitePage(page=>page+1)}>Next locations</button></div>}
      <header><div><h2>Equipment</h2></div><span className="muted">{assets.length} records</span></header>
      {enabled&&authorized&&permissions.includes('asset.write')&&permissions.includes('asset.read')&&<details><summary>Register equipment</summary><form className="panel form-stack" onSubmit={submitAsset}><Field label="Asset type" value={assetType} onChange={setAssetType} placeholder="e.g. Delivery vehicle or production machine" required/><div className="two-fields"><Field label="Manufacturer" value={manufacturer} onChange={setManufacturer}/><Field label="Model" value={model} onChange={setModel}/></div><Field label="Serial number" value={serialNumber} onChange={setSerialNumber}/><ResourcePicker kind="site" label="Location" value={siteId} initial={sites} canSearch={permissions.includes('site.read')} onChange={setSiteId}/><ResourcePicker kind="customer" label="Customer" value={customerId} initial={customers} canSearch={permissions.includes('customer.read')} onChange={setCustomerId}/><button className="button button-dark" disabled={saving}>Save asset <ArrowRight size={15}/></button></form></details>}
      {busy?<p className="muted">Loading equipment…</p>:assets.length===0&&directoryError?null:assets.length===0?<p className="muted">No equipment registered yet. Add equipment and link it to a site.</p>:<div className="native-record-list">{assets.map(asset=><article key={asset.id}><Package size={18}/><div className="native-record-copy"><b>{asset.asset_type} {asset.model||''}</b><small>{asset.manufacturer||'Manufacturer not recorded'} · {asset.serial_number||'No serial number'} · {asset.status}</small></div><button className="button button-light" type="button" onClick={()=>void toggleOperationHistory('asset',asset.id,asset.asset_type)}>{historyTarget?.id===asset.id&&historyTarget.kind==='asset'?'Hide activity':'View activity'}</button>{enabled&&permissions.includes('asset.write')&&<button className="button button-light" type="button" onClick={()=>setEditingAsset(asset)}>Edit equipment</button>}{editingAsset?.id===asset.id&&<form className="form-stack" onSubmit={saveAsset}><Field label="Equipment type" value={editingAsset.asset_type} onChange={assetType=>setEditingAsset(current=>current?{...current,asset_type:assetType}:null)} required/><div className="two-fields"><Field label="Manufacturer" value={editingAsset.manufacturer||''} onChange={manufacturer=>setEditingAsset(current=>current?{...current,manufacturer}:null)}/><Field label="Model" value={editingAsset.model||''} onChange={model=>setEditingAsset(current=>current?{...current,model}:null)}/></div><Field label="Serial number" value={editingAsset.serial_number||''} onChange={serial_number=>setEditingAsset(current=>current?{...current,serial_number}:null)}/><div className="two-fields"><label className="field-wrap"><span className="field-label">Status</span><select className="field" value={editingAsset.status} onChange={event=>setEditingAsset(current=>current?{...current,status:event.target.value}:null)}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="FAULTED">Needs service</option><option value="RETIRED">Retired</option></select></label><ResourcePicker kind="site" label="Location" value={editingAsset.site_id||''} initial={sites} canSearch={permissions.includes('site.read')} onChange={id=>setEditingAsset(current=>current?{...current,site_id:id||null}:null)}/></div><ResourcePicker kind="customer" label="Related customer" value={editingAsset.customer_id||''} initial={customers} canSearch={permissions.includes('customer.read')} onChange={id=>setEditingAsset(current=>current?{...current,customer_id:id||null}:null)}/><div className="button-row"><button className="button button-dark" disabled={saving}>Save equipment</button><button className="button button-light" type="button" onClick={()=>setEditingAsset(null)}>Cancel</button></div></form>}</article>)}</div>}
      {historyTarget&&<div className="panel form-stack" aria-live="polite"><h3>{historyTarget.kind==='site'?'Location activity':'Equipment history'} · {historyTarget.name}</h3>{historyBusy?<p className="muted">Loading activity…</p>:operationHistory.length===0?<p className="muted">No linked work or service activity is recorded yet.</p>:<div className="native-record-list">{operationHistory.map(item=><article key={item.source+':'+item.id}><div className="native-record-copy"><b>{item.title}</b><small>{operationHistoryLabels[item.source]||item.source.replaceAll('_',' ').toLowerCase()} · {item.status.replaceAll('_',' ')} · {new Date(item.occurredAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}{item.dueAt?' · Due '+new Date(item.dueAt).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}):''}</small></div></article>)}</div>}<button className="button button-light" type="button" onClick={()=>{setHistoryTarget(null);setOperationHistory([]);}}>Close activity</button></div>}
    </section>}
      {enabled&&authorized&&capabilityKey==='SITE_MANAGEMENT'&&<NativeDomainOperations capabilityKey={capabilityKey} permissions={permissions} customers={customers} sites={sites} assets={assets} onChanged={reloadDirectory} onOpenWork={onOpenWork}/>}
    {capabilityKey==='CUSTOMER_MANAGEMENT'&&!permissions.includes('relationship.read')&&<section className="native-capability-section"><header><div><h2>All customers</h2></div><span className="muted">{customers.length} customers</span></header>{customers.length===0&&busy?<p className="muted" role="status">Loading customers…</p>:customers.length===0&&directoryError?null:customers.length===0?<p className="muted">No customers yet.</p>:<div className="native-record-list">{customers.map(customer=><button type="button" key={customer.id} className="native-record-open" onClick={()=>onOpenCustomer(customer.id)}><Building2 size={18} aria-hidden="true"/><span className="native-record-copy"><b>{customer.name}</b><small>{customer.phone||customer.email||'No phone or email yet'}</small></span><ChevronRight size={16} aria-hidden="true"/></button>)}</div>}</section>}
    {capabilityKey==='MONITORING'&&<section className="native-capability-section"><header><div><h2>Alerts to look at</h2></div><span className="muted">{situations.length} latest</span></header>{permissions.includes('situation.read')&&permissions.includes('work.read')?situations.length===0?<p className="muted">No alerts right now.</p>:<div className="native-work-list">{situations.map(item=>{const plain=(value:string)=>value.replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase());return <article key={item.id}><div className="native-work-main"><b>{item.title}</b><small>{plain(item.severity)} · {plain(item.status)}</small>{item.summary&&<p>{item.summary}</p>}</div><div className="native-work-actions"><button className="button button-light" type="button" onClick={()=>onOpenSituation(item)}>Open</button></div></article>;})}</div>:<p className="muted">Your role doesn’t include alerts. Ask the business owner if you need them.</p>}</section>}
    {(activation.explanation||activation.missingWorkflows.length>0)&&<details className="capability-boundary"><summary>{activation.state==='AVAILABLE'?'About this work area':'What’s available here'}</summary><p>{activation.explanation}</p>{activation.missingWorkflows.length>0&&<><h3>Not available yet</h3><ul>{activation.missingWorkflows.map(item=><li key={item}>{item}</li>)}</ul></>}</details>}
  </div>;
}
