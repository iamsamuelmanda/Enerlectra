import {subscribeToVisibleRecordReads} from '@/lib/visible-record-revalidation';
import {getActiveOrganizationId} from '@/lib/api';
import SitePinPicker from './SitePinPicker';
import { SiteLocationExplorer, type ExplorerFocus } from './SiteMapComponents';
import { formatCoord, type SelectedPlace } from '@/lib/google-maps';
import CustomerSentLocations from './CustomerSentLocations';
import EquipmentCatalogPicker from './EquipmentCatalogPicker';
import { rememberCustomEquipmentEntry } from '@/lib/equipment-catalog';
import ResourcePicker from './ResourcePicker';
import { parseSitePin } from '../lib/site-pin';
import CustomerImport from './CustomerImport';
import {Link, useLocation, useSearchParams} from 'react-router-dom';
import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Building2, ChevronRight, Layers, Navigation, Package, FileUp, Plus, UserRound, X } from 'lucide-react';
import NativeDomainOperations,{statusLabel} from './NativeDomainOperations';
import PortfolioReportWorkspace from './PortfolioReportWorkspace';
import WorkspaceResourceRecord from './WorkspaceResourceRecord';
import toast from 'react-hot-toast';
import StockWorkspace from './StockWorkspace';
import PaygoWorkspace from './PaygoWorkspace';
import SalesWorkspace from './SalesWorkspace';
import {
  WORK_AREA_META,
  formatEquipmentStatus,
  formatEquipmentSummary,
} from '@/lib/work-area-taxonomy';
import {
  createAsset, createCustomer, createSite, updateAsset, updateSite, updateSiteLocation, getOperationHistory, listAssets, listCustomers, listSites,
  getOperationalQueue, listParties, listPartyRelationshipTypes, makePartyCustomer, createParty, createPartyRelationship, type OperationHistoryRecord, type OperationalQueueItem, type Party, type PartyRelationshipType, type Asset, type Customer, type Site, type WorkCentreItem,
} from '@/lib/operational-api';

type CapabilityKey =
  | 'CUSTOMER_MANAGEMENT' | 'SITE_MANAGEMENT' | 'INSTALLATION' | 'COMMISSIONING' | 'WARRANTY'
  | 'MAINTENANCE' | 'FIELD_SERVICE' | 'PAYMENT_RECONCILIATION' | 'COLLECTIONS' | 'CUSTOMER_SUPPORT'
  | 'REMOTE_SERVICE' | 'MONITORING' | 'CONTRACT_MANAGEMENT' | 'PORTFOLIO_REPORTING' | 'STOCK' | 'PAYGO' | 'SALES';

type Activation = { state: 'AVAILABLE'|'PARTIAL'|'NOT_AVAILABLE'; supportedWorkflows: string[]; missingWorkflows: string[]; explanation: string };
const operationHistoryLabels:Record<string,string>={WORK:'Work',SITE_MANAGEMENT:'Inspection',INSTALLATION:'Installation',COMMISSIONING:'Commissioning',WARRANTY:'Warranty',MAINTENANCE:'Maintenance',FIELD_SERVICE:'Service & repair job',CUSTOMER_SUPPORT:'Customer support',REMOTE_SERVICE:'Remote service',MONITORING:'Monitoring',CONTRACT_MANAGEMENT:'Contract'};
type Props = {
  capabilityKey: CapabilityKey;
  organizationName: string;
  activation: Activation;
  enabled: boolean;
  authorized: boolean;
  permissions: string[];
  collectionsOn?: boolean;
  // Retained for compatibility with existing callers. The workspace uses the main navigation.
  onBack?: () => void;
  onOpenWork: (item: WorkCentreItem) => void;
  onOpenSituation: (item: OperationalQueueItem) => void;
  onOpenCustomer: (customerId: string) => void;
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

function NativeCapabilityDirectory({capabilityKey,organizationName,activation,enabled,authorized,permissions,collectionsOn,onBack,onOpenWork,onOpenSituation,onOpenCustomer}:Props) {
  const definition=WORK_AREA_META[capabilityKey];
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
  // The search and filter live in the address, so coming back from a customer restores them.
  const partySearch=capabilityKey==='CUSTOMER_MANAGEMENT'?(routeParams.get('q')||''):'',partyFilter=capabilityKey==='CUSTOMER_MANAGEMENT'?(routeParams.get('show')||''):'';
  // Read from the browser's address: on a slow phone the last redraw can be a choice behind.
  const keepInAddress=(name:'show',value:string)=>setRouteParams(()=>{const next=new URLSearchParams(window.location.search);if(value)next.set(name,value);else next.delete(name);return next;},{replace:true});
  const partyGroup=capabilityKey==='CUSTOMER_MANAGEMENT'?(routeParams.get('group')||''):'';
  const partyQueryRef=useRef({search:partySearch,group:partyGroup});
  useLayoutEffect(()=>{partyQueryRef.current={search:partySearch,group:partyGroup};},[partySearch,partyGroup]);
  const [partyGroups,setPartyGroups]=useState<string[]>([]);
  const [partySearchInput,setPartySearchInput]=useState(partySearch);
  const [partySearchBusy,setPartySearchBusy]=useState(false);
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
  const [siteName,setSiteName]=useState(()=>capabilityKey==='SITE_MANAGEMENT'&&routeParams.get('add')==='1'?routeParams.get('name')??'':'');
  const [siteAddress,setSiteAddress]=useState(()=>capabilityKey==='SITE_MANAGEMENT'&&routeParams.get('add')==='1'?routeParams.get('address')??'':'');
  const [siteLatitude,setSiteLatitude]=useState(()=>capabilityKey==='SITE_MANAGEMENT'&&routeParams.get('add')==='1'?routeParams.get('lat')??'':'');
  const [siteLongitude,setSiteLongitude]=useState(()=>capabilityKey==='SITE_MANAGEMENT'&&routeParams.get('add')==='1'?routeParams.get('lng')??'':'');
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
  const [addingAsset,setAddingAsset]=useState(false);
  // Once the form has them, a person's name, phone and location leave the page address.
  useEffect(()=>{
    const next=new URLSearchParams(window.location.search),details=['name','phone','address','lat','lng'];
    if(next.get('add')!=='1'||!details.some(key=>next.has(key)))return;
    details.forEach(key=>next.delete(key));setRouteParams(next,{replace:true});
  },[setRouteParams]);
  const [rememberCustomEquipment,setRememberCustomEquipment]=useState(true);
  const [equipmentCatalogVersion,setEquipmentCatalogVersion]=useState(0);
  const [equipmentFormError,setEquipmentFormError]=useState('');
  const startsParty=capabilityKey==='CUSTOMER_MANAGEMENT'&&routeParams.get('add')==='1';
  const [partyName,setPartyName]=useState(()=>startsParty?(routeParams.get('name')??'').slice(0,160):'');
  const [partyKind,setPartyKind]=useState<'PERSON'|'ORGANIZATION'|'UNCLASSIFIED'>('ORGANIZATION');
  const [partyEmail,setPartyEmail]=useState('');
  const [partyPhone,setPartyPhone]=useState(()=>startsParty?(routeParams.get('phone')??'').slice(0,40):'');
  const [partyRole,setPartyRole]=useState(()=>permissions.includes('customer.write')?'CUSTOMER':'CLIENT');
  const [partyRoleSelections,setPartyRoleSelections]=useState<Record<string,string>>({});
  const [editingRoles,setEditingRoles]=useState(false);
  const [addingParty,setAddingParty]=useState(()=>routeParams.get('add')==='1');
  const [addingSite,setAddingSite]=useState(()=>capabilityKey==='SITE_MANAGEMENT'&&routeParams.get('add')==='1');
  const [explorerFocus,setExplorerFocus]=useState<ExplorerFocus|null>(null);
  const explorerRef=useRef<HTMLDivElement>(null);
  const siteFormRef=useRef<HTMLFormElement>(null);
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
  const latestPartySearch=useRef(0);
  const findParties=(search:string,group:string)=>{
    // An older answer, from a search or from the page load, never replaces a newer choice.
    const request=++latestPartySearch.current;
    const current=()=>request===latestPartySearch.current&&activeDirectoryScope.current===directoryScope&&getActiveOrganizationId()===organizationAtView;
    setPartySearchBusy(true);setDirectoryError('');
    // Saved in the address straight away, so a slow connection never loses the choice.
    setRouteParams(()=>{const next=new URLSearchParams(window.location.search);if(search)next.set('q',search);else next.delete('q');if(group)next.set('group',group);else next.delete('group');return next;},{replace:true});
    void listParties(search,group).then(result=>{if(!current())return;setParties(result.parties||[]);setPartyGroups(result.groups||[]);setPartiesTruncated(Boolean(result.truncated));
    }).catch(()=>{if(current())setDirectoryError('We couldn’t search your customers and contacts. Try again.');}).finally(()=>{if(request===latestPartySearch.current)setPartySearchBusy(false);});
  };
  const load=useCallback(async(quiet=false)=>{
    if(activeDirectoryScope.current!==directoryScope||getActiveOrganizationId()!==organizationAtView)return;
    const request=++latestDirectoryRead.current;
    const current=()=>request===latestDirectoryRead.current&&activeDirectoryScope.current===directoryScope&&getActiveOrganizationId()===organizationAtView;
    const searchAtStart=latestPartySearch.current;
    if(!quiet)setBusy(true);
    setDirectoryError('');
    try {
      const jobs:Promise<unknown>[]=[];
      if(!quiet&&authorized&&capabilityKey==='MONITORING'&&permissions.includes('situation.read')&&permissions.includes('work.read')) jobs.push(getOperationalQueue().then(r=>{if(current())setSituations(r.situations||[]);}));
      if(authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&(!quiet||capabilityKey==='CUSTOMER_MANAGEMENT')&&permissions.includes('customer.read')) jobs.push(listCustomers({page:1,pageSize:100}).then(r=>{if(current())setCustomers(r.customers||[]);}));
      if(authorized&&(!quiet||capabilityKey==='CUSTOMER_MANAGEMENT')&&permissions.includes('relationship.read')) jobs.push(Promise.all([listParties(partyQueryRef.current.search,partyQueryRef.current.group),listPartyRelationshipTypes()]).then(([p,t])=>{if(current()){if(searchAtStart===latestPartySearch.current){setParties(p.parties||[]);setPartyGroups(p.groups||[]);setPartiesTruncated(Boolean(p.truncated));}setRelationshipTypes(t.relationshipTypes||[]);}}));
      if(!quiet&&authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&permissions.includes('site.read')) jobs.push(listSites().then(r=>{if(current())setSites(r.sites||[]);}));
      if(authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&(!quiet||capabilityKey==='SITE_MANAGEMENT')&&permissions.includes('asset.read')) jobs.push(listAssets().then(r=>{if(current())setAssets(r.assets||[]);}));
      const results=await Promise.allSettled(jobs);
      const failed=results.find(result=>result.status==='rejected');
      if(failed?.status==='rejected')throw failed.reason;
    } catch(error) {
      if(!current())return;
      const message=error instanceof Error?error.message:'Could not load these records';
      if(capabilityKey==='SITE_MANAGEMENT'||capabilityKey==='CUSTOMER_MANAGEMENT')setDirectoryError(message);
      else toast.error(message);
    } finally { if(current())setBusy(false); }
  },[authorized,capabilityKey,permissions.join('|'),organizationAtView,directoryScope]);
  useEffect(()=>{void load();return()=>{latestDirectoryRead.current++;};},[load]);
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
    return subscribeToVisibleRecordReads({document,window,isSafe:()=>!busy&&!saving&&!partyRoleBusy&&!editingDirectory&&(!canReadSites||!siteDirectoryBusy)&&getActiveOrganizationId()===organizationAtView,
      read:async()=>{await Promise.all([load(true),canReadSites?loadSites(true):null]);}});
  },[canRevalidateDirectories,busy,saving,partyRoleBusy,editingDirectory,canReadSites,siteDirectoryBusy,organizationAtView,load,loadSites]);

  const applyPlaceToNewSite=(place:SelectedPlace)=>{
    setSiteLatitude(formatCoord(place.latitude));
    setSiteLongitude(formatCoord(place.longitude));
    if(place.name&&!siteName.trim())setSiteName(place.name);
    if(place.address&&!siteAddress.trim())setSiteAddress(place.address);
  };

  const openNewSiteAtPlace=(place:SelectedPlace)=>{
    setSiteLatitude(formatCoord(place.latitude));
    setSiteLongitude(formatCoord(place.longitude));
    setSiteName(place.name||'');
    setSiteAddress(place.address||'');
    setAddingSite(true);
    window.setTimeout(()=>siteFormRef.current?.scrollIntoView({behavior:'smooth',block:'start'}),50);
  };

  const focusSiteInExplorer=(site:Site,mode:'view'|'directions',mapType?:'roadmap'|'hybrid')=>{
    if(typeof site.latitude!=='number'||typeof site.longitude!=='number')return;
    setAddingSite(false);
    setExplorerFocus({
      key:Date.now(),
      lat:site.latitude,
      lng:site.longitude,
      name:site.name,
      address:site.address??undefined,
      mode,
      mapType,
    });
    window.setTimeout(()=>explorerRef.current?.scrollIntoView({behavior:'smooth',block:'start'}),60);
  };

  const submitSite=async(event:FormEvent)=>{
    event.preventDefault();
    if(!enabled||!authorized||!permissions.includes('site.write'))return;
    setSaving(true);
    try {
      const pin=parseSitePin(siteLatitude,siteLongitude);
      await createSite({name:siteName.trim(),address:siteAddress.trim()||undefined,customerId:siteCustomerId||undefined,...(pin??{})});
      toast.success('Site registered.');setSiteName('');setSiteCustomerId('');setSiteAddress('');setSiteLatitude('');setSiteLongitude('');setAddingSite(false);setSiteRevision(value=>value+1);await reloadDirectory();
    } catch(error){toast.error(error instanceof Error?error.message:'Could not register site');}
    finally{setSaving(false);}
  };

  const submitAsset=async(event:FormEvent)=>{
    event.preventDefault();
    if(!enabled||!authorized||!permissions.includes('asset.write')||!permissions.includes('asset.read'))return;
    if(!assetType.trim()){
      setEquipmentFormError('Select equipment from the catalog or click "Can’t find it? Add custom" first.');
      return;
    }
    setEquipmentFormError('');
    setSaving(true);
    try {
      await createAsset({assetType:assetType.trim(),manufacturer:manufacturer.trim()||undefined,model:model.trim()||undefined,serialNumber:serialNumber.trim()||undefined,customerId:customerId||undefined,siteId:siteId||undefined});
      if(rememberCustomEquipment){
        rememberCustomEquipmentEntry(organizationAtView,{assetType:assetType.trim(),manufacturer:manufacturer.trim(),model:model.trim()});
        setEquipmentCatalogVersion(v=>v+1);
      }
      toast.success('Equipment registered.');setCustomerId('');setSiteId('');setAssetType('');setManufacturer('');setModel('');setSerialNumber('');setAddingAsset(false);await reloadDirectory();
    } catch(error){toast.error(error instanceof Error?error.message:'Could not register equipment');}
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
    if(partyRole==='CUSTOMER'&&(!permissions.includes('customer.write')||!permissions.includes('customer.read'))){toast.error('Your role can’t add customers.');return;}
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
        <Field label="Name" value={partyName} onChange={setPartyName} placeholder="Person or business name" required/>
        <div className="two-fields"><Field label="Phone (optional)" value={partyPhone} onChange={setPartyPhone} placeholder="+260 97..."/><Field label="Email (optional)" value={partyEmail} onChange={setPartyEmail} type="email" placeholder="name@example.com"/></div>
        <details>
          <summary className="cursor-pointer text-sm font-medium text-slate-700">More options ({partyKind==='PERSON'?'Individual':'Organisation'} · {relationshipTypes.find(r=>r.key===partyRole)?.label||partyRole})</summary>
          <div className="two-fields mt-2"><label className="field-wrap"><span className="field-label">Person or organisation?</span><select className="field" value={partyKind} onChange={e=>setPartyKind(e.target.value as typeof partyKind)}><option value="PERSON">Individual</option><option value="ORGANIZATION">Organisation</option></select></label>
          <label className="field-wrap"><span className="field-label">How do you work with them?</span><select className="field" value={partyRole} onChange={e=>setPartyRole(e.target.value)}>{relationshipTypes.filter(item=>item.is_active&&(item.key!=='CUSTOMER'||permissions.includes('customer.write'))).map(item=><option key={item.id} value={item.key}>{item.label}</option>)}</select></label></div>
        </details>
        <div className="button-row"><button className="button button-dark" disabled={saving||relationshipTypes.length===0}>{saving?'Saving…':'Save'}</button><button type="button" className="button button-light" onClick={()=>setAddingParty(false)}>Cancel</button></div>
        {relationshipTypes.length===0&&<small role="alert" className="text-amber-800">Customer roles could not be loaded yet. Refresh the page and try again.</small>}
      </form>}
      {capabilityKey==='CUSTOMER_MANAGEMENT'&&permissions.includes('relationship.read')&&(()=>{const shown=parties.filter(party=>!partyFilter||(partyFilter==='CUSTOMER'?Boolean(party.customerId)||party.relationships?.some(role=>role.status==='ACTIVE'&&role.type?.key==='CUSTOMER'):party.relationships?.some(role=>role.status==='ACTIVE'&&role.type?.key===partyFilter)));const isTrulyEmpty=!busy&&!directoryError&&parties.length===0&&!partySearch&&!partyFilter&&!partyGroup&&!partySearchBusy;return <section className="native-capability-section"><header><div><h2>Customers and contacts</h2></div><span className="muted">{shown.length}{partiesTruncated?'+':''} {partySearch||partyGroup?'found':shown.length===1&&!partiesTruncated?'person or business':'people and businesses'}</span>{enabled&&!isTrulyEmpty&&permissions.includes('relationship.write')&&<button type="button" className="button button-light" aria-pressed={editingRoles} onClick={()=>setEditingRoles(on=>!on)}>{editingRoles?'Done':'Change roles'}</button>}</header>
        {!isTrulyEmpty&&<form className="form-stack" role="search" aria-label="Customers and contacts" onSubmit={event=>{event.preventDefault();findParties(partySearchInput.trim(),partyGroup);}}>
          <div className="two-fields"><Field label="Find a customer or contact" value={partySearchInput} onChange={setPartySearchInput} placeholder="Name, phone or email"/><label className="field-wrap"><span className="field-label">Show</span><select className="field" value={partyFilter} onChange={event=>keepInAddress('show',event.target.value)}><option value="">Everyone</option><option value="CUSTOMER">Customers only</option>{relationshipTypes.filter(role=>role.is_active&&role.key!=='CUSTOMER').map(role=><option key={role.id} value={role.key}>{role.label}</option>)}</select></label>{(partyGroups.length>0||partyGroup)&&<label className="field-wrap"><span className="field-label">Group</span><select className="field" value={partyGroup} disabled={partySearchBusy} onChange={event=>findParties(partySearchInput.trim(),event.target.value)}><option value="">Any group</option>{[...new Set(partyGroup?[partyGroup,...partyGroups]:partyGroups)].sort((a,b)=>a.localeCompare(b)).map(name=><option key={name} value={name}>{name}</option>)}</select></label>}</div>
          <div className="button-row"><button className="button button-dark" type="submit" disabled={partySearchBusy}>{partySearchBusy?'Searching…':'Search'}</button>{partySearch&&<button className="button button-light" type="button" disabled={partySearchBusy} onClick={()=>{setPartySearchInput('');findParties('',partyGroup);}}>Clear search</button>}</div>
        </form>}
        {parties.length===0&&busy?<p className="muted" role="status">Loading customers and contacts…</p>:parties.length===0&&directoryError?null:shown.length===0?<div className="panel form-stack"><p className="m-0 font-medium">{partySearch||partyFilter||partyGroup?'Nobody matches this search.':'No customers yet.'}</p><p className="muted m-0 text-sm">{partySearch||partyFilter||partyGroup?'Try a different name, group, phone number or email.':'Add your first enquiry or customer to start sending solar quotes and tracking payments.'}</p>{isTrulyEmpty&&enabled&&permissions.includes('relationship.write')&&!addingParty&&<div><button type="button" className="button button-dark" onClick={()=>setAddingParty(true)}><Plus size={15}/> Add your first customer</button></div>}</div>:<div className="native-record-list">{shown.map(party=>{const activeRoles=party.relationships?.filter(role=>role.status==='ACTIVE')||[];const isCustomer=Boolean(party.customerId)||customers.some(customer=>customer.party_id===party.id);const availableRoles=relationshipTypes.filter(role=>role.is_active&&!activeRoles.some(active=>active.relationship_type_id===role.id)&&(role.key!=='CUSTOMER'||isCustomer));const roleNames=activeRoles.map(role=>role.type?.label||'Contact');if(isCustomer&&!activeRoles.some(role=>role.type?.key==='CUSTOMER'))roleNames.unshift('Customer');const meta=[roleNames.join(', ')||'Contact',party.phone||party.email||''].filter(Boolean).join(' · ');const Icon=party.party_kind==='PERSON'?UserRound:Building2;const opens=Boolean(party.customerId&&permissions.includes('customer.read'));
          if(opens&&!editingRoles)return <button type="button" key={party.id} className="native-record-open" onClick={()=>onOpenCustomer(party.customerId!)}><Icon size={18} aria-hidden="true"/><span className="native-record-copy"><b>{party.display_name}</b><small>{meta}</small></span><ChevronRight size={16} aria-hidden="true"/></button>;
          return <article key={party.id} style={{flexWrap:'wrap'}}><Icon size={18}/><div className="native-record-copy" style={{flex:'1 1 220px',minWidth:0}}><b>{party.display_name}</b><small>{meta}</small></div><div className="button-row" style={{flexWrap:'wrap'}}>{opens&&<button className="button button-light" type="button" onClick={()=>onOpenCustomer(party.customerId!)}>Open</button>}{!isCustomer&&enabled&&permissions.includes('relationship.write')&&permissions.includes('customer.write')&&<button className="button button-light" type="button" disabled={partyRoleBusy===party.id} onClick={()=>void makeCustomer(party)}>Make customer</button>}{editingRoles&&enabled&&permissions.includes('relationship.write')&&availableRoles.length>0&&<div className="native-role-add"><select className="field" aria-label={'Add a role for '+party.display_name} value={partyRoleSelections[party.id]||''} onChange={event=>setPartyRoleSelections(current=>({...current,[party.id]:event.target.value}))}><option value="">Add role…</option>{availableRoles.map(role=><option key={role.id} value={role.key}>{role.label}</option>)}</select><button className="button button-light" type="button" disabled={!partyRoleSelections[party.id]||partyRoleBusy===party.id} onClick={()=>void addPartyRole(party.id)}>Add</button></div>}</div></article>;})}</div>}
        {partiesTruncated&&<p className="muted">Showing the first 100 by name. Search to find anyone else.</p>}
      </section>;})()}

      {enabled&&authorized&&capabilityKey==='PORTFOLIO_REPORTING'&&<PortfolioReportWorkspace permissions={permissions}/>}
      {enabled&&authorized&&capabilityKey==='STOCK'&&<StockWorkspace permissions={permissions} sites={sites} customers={customers}/>}
      {enabled&&authorized&&capabilityKey==='PAYGO'&&<PaygoWorkspace permissions={permissions} organizationName={organizationName} customers={customers} sites={sites} assets={assets}/>}
      {enabled&&authorized&&capabilityKey==='SALES'&&<SalesWorkspace collectionsOn={collectionsOn} permissions={permissions} organizationName={organizationName} customers={customers} sites={sites}/>}
      {enabled&&authorized&&capabilityKey!=='PORTFOLIO_REPORTING'&&capabilityKey!=='SITE_MANAGEMENT'&&capabilityKey!=='STOCK'&&capabilityKey!=='PAYGO'&&capabilityKey!=='SALES'&&<NativeDomainOperations capabilityKey={capabilityKey} permissions={permissions} customers={customers} sites={sites} assets={assets} onChanged={reloadDirectory} onOpenWork={onOpenWork}/>}
    </div>
    {capabilityKey==='SITE_MANAGEMENT'&&(()=>{const isSitesTrulyEmpty=canReadSites&&keepSitesVisible&&!siteReadFailed&&siteDirectory.sites.length===0&&!siteSearch&&!siteSearchInput;return <section className="native-capability-section">
      {enabled&&authorized&&permissions.includes('site.write')&&<div className="button-row">
        <button type="button" className="button button-dark" aria-expanded={addingSite} onClick={()=>setAddingSite(open=>!open)}>{addingSite?<><X size={15}/> Close site form</>:<><Plus size={15}/> Add a site</>}</button>
      </div>}
      {enabled&&authorized&&permissions.includes('site.write')&&addingSite&&<form ref={siteFormRef} className="panel form-stack" aria-label="Register a site" onSubmit={submitSite}>
        <h2>Add a site</h2>
        <SitePinPicker latitude={siteLatitude} longitude={siteLongitude} onLatitude={setSiteLatitude} onLongitude={setSiteLongitude} onPin={(latitude,longitude)=>{setSiteLatitude(latitude);setSiteLongitude(longitude);}} onPlaceDetails={applyPlaceToNewSite}/>
        <Field label="Site name" value={siteName} onChange={setSiteName} placeholder="e.g. Main office, Lusaka depot, or Mwansa home" required/>
        <Field label="Address or landmark" value={siteAddress} onChange={setSiteAddress} placeholder="Auto-filled when you pick a place, or describe it"/>
        <ResourcePicker kind="customer" label="Customer (optional)" value={siteCustomerId} initial={customers} canSearch={permissions.includes('customer.read')} canCreate={enabled&&authorized&&permissions.includes('customer.write')} onChange={setSiteCustomerId} onCreated={record=>setCustomers(prev=>[record as Customer,...prev.filter(c=>c.id!==record.id)])}/>
        <CustomerSentLocations customerId={siteCustomerId} canRead={['communication.read','customer.read'].every(permission=>permissions.includes(permission))} hasPin={Boolean(siteLatitude.trim()||siteLongitude.trim())} onUse={(latitude,longitude)=>{setSiteLatitude(latitude);setSiteLongitude(longitude);}}/>
        <div className="button-row"><button className="button button-dark" disabled={saving}>{saving?'Saving…':'Save site'} <ArrowRight size={15}/></button><button type="button" className="button button-light" onClick={()=>setAddingSite(false)}>Cancel</button></div>
      </form>}
      {canReadSites&&!addingSite&&<div ref={explorerRef}><SiteLocationExplorer savedSites={siteDirectory.sites} canWrite={enabled&&authorized&&permissions.includes('site.write')} explorerFocus={explorerFocus} onUseLocationForSite={openNewSiteAtPlace}/></div>}
      <header><div><h2>Saved sites</h2></div>{canReadSites&&keepSitesVisible&&<span className="muted">{siteDirectory.total} {siteSearch?(siteDirectory.total===1?'match':'matches'):(siteDirectory.total===1?'record':'records')}</span>}</header>
      {canReadSites&&!isSitesTrulyEmpty&&<form className="form-stack" role="search" aria-label="Saved sites" onSubmit={event=>{event.preventDefault();setSiteSearch(siteSearchInput.trim());setSitePage(1);setEditingSite(null);setEditingPin(null);}}>
        <Field label="Filter saved sites" value={siteSearchInput} onChange={setSiteSearchInput} placeholder="Name or address of a saved site"/>
        <div className="button-row"><button className="button button-light" type="submit">Filter</button>{(siteSearch||siteSearchInput)&&<button className="button button-light" type="button" onClick={()=>{setSiteSearchInput('');setSiteSearch('');setSitePage(1);setEditingSite(null);setEditingPin(null);}}>Clear filter</button>}</div>
      </form>}
      {siteReadFailed&&<div className="notice" role="alert"><p>{siteDirectoryError}{keepSitesVisible?' Showing the last loaded locations.':''}</p><button className="button button-light" type="button" disabled={siteDirectoryBusy||saving} onClick={()=>void loadSites(keepSitesVisible)}>Try again</button></div>}
      {!canReadSites?<p className="muted">Your role doesn’t include sites. Ask the business owner if you need them.</p>:!keepSitesVisible?(siteReadFailed?null:<p className="muted" role="status">Loading sites…</p>):siteDirectory.sites.length===0?<div className="panel form-stack"><p className="m-0 font-medium">{siteSearch?'No saved sites match this filter.':'No sites saved yet.'}</p><p className="muted m-0 text-sm">{siteSearch?'Try clearing the filter or search above to find a new location on the map.':'Search any location above to drop a pin, or add your first customer site or warehouse.'}</p>{isSitesTrulyEmpty&&enabled&&permissions.includes('site.write')&&!addingSite&&<div><button type="button" className="button button-dark" onClick={()=>setAddingSite(true)}><Plus size={15}/> Add your first site</button></div>}</div>:<div className="native-record-list">{siteDirectory.sites.map(site=>{const hasPin=typeof site.latitude==='number'&&Number.isFinite(site.latitude)&&typeof site.longitude==='number'&&Number.isFinite(site.longitude);return <article key={site.id} className="site-row"><Building2 size={18}/><div className="native-record-copy"><b>{site.name}</b><small>{[site.address||'No address yet',site.status&&site.status!=='ACTIVE'?site.status.charAt(0)+site.status.slice(1).toLowerCase():'',hasPin?'Map pin saved':'No map pin yet'].filter(Boolean).join(' · ')}</small></div><div className="site-row-actions">{hasPin&&<div className="button-row" aria-label={'Map actions for '+site.name}><button className="button button-light" type="button" onClick={()=>focusSiteInExplorer(site,'directions')}><Navigation size={14}/> Directions</button><button className="button button-light" type="button" onClick={()=>focusSiteInExplorer(site,'view','hybrid')}><Layers size={14}/> View satellite</button></div>}<button className="button button-light" type="button" onClick={()=>void toggleOperationHistory('site',site.id,site.name)}>{historyTarget?.id===site.id&&historyTarget.kind==='site'?'Hide activity':'View activity'}</button>{enabled&&permissions.includes('site.write')&&<div className="button-row"><button className="button button-light" type="button" onClick={()=>{setEditingPin(null);setEditingSite(site);}}>Edit location</button><button className="button button-light" type="button" onClick={()=>{setEditingSite(null);setEditingPin({id:site.id,latitude:site.latitude?.toString()??'',longitude:site.longitude?.toString()??''});}}>{hasPin?'Edit pin':'Add pin'}</button></div>}</div>{editingSite?.id===site.id&&<form className="form-stack" style={{flexBasis:'100%'}} onSubmit={saveSite}><Field label="Location name" value={editingSite.name} onChange={name=>setEditingSite(current=>current?{...current,name}:null)} required/><Field label="Where is the site?" value={editingSite.address||''} onChange={address=>setEditingSite(current=>current?{...current,address}:null)}/><label className="field-wrap"><span className="field-label">Status</span><select className="field" value={editingSite.status} onChange={event=>setEditingSite(current=>current?{...current,status:event.target.value}:null)}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="ARCHIVED">Archived</option></select></label><div className="button-row"><button className="button button-dark" disabled={saving}>Save location</button><button className="button button-light" type="button" onClick={()=>setEditingSite(null)}>Cancel</button></div></form>}{editingPin?.id===site.id&&<form className="form-stack" style={{flexBasis:'100%'}} onSubmit={savePin}><SitePinPicker key={site.id} latitude={editingPin.latitude} longitude={editingPin.longitude} onPin={(latitude,longitude)=>setEditingPin(current=>current?.id===site.id?{...current,latitude,longitude}:current)} onLatitude={latitude=>setEditingPin(current=>current?{...current,latitude}:null)} onLongitude={longitude=>setEditingPin(current=>current?{...current,longitude}:null)}/>{typeof site.customer_id==='string'&&<CustomerSentLocations customerId={site.customer_id} canRead={['communication.read','customer.read'].every(permission=>permissions.includes(permission))} hasPin={Boolean(editingPin.latitude.trim()||editingPin.longitude.trim())} onUse={(latitude,longitude)=>setEditingPin(current=>current?.id===site.id?{...current,latitude,longitude}:current)}/>}<div className="button-row"><button className="button button-dark" disabled={saving}>Save map pin</button><button className="button button-light" type="button" onClick={()=>setEditingPin(null)}>Cancel</button></div></form>}</article>;})}</div>}
      {canReadSites&&keepSitesVisible&&siteDirectory.pages>1&&<div className="button-row"><button className="button button-light" type="button" disabled={sitePage<=1} onClick={()=>setSitePage(page=>page-1)}>Previous locations</button><span>Page {sitePage} of {siteDirectory.pages}</span><button className="button button-light" type="button" disabled={sitePage>=siteDirectory.pages} onClick={()=>setSitePage(page=>page+1)}>Next locations</button></div>}
      <header><div><h2>Equipment</h2></div><span className="muted">{assets.length} {assets.length===1?'record':'records'}</span></header>
      {enabled&&authorized&&permissions.includes('asset.write')&&permissions.includes('asset.read')&&<div className="button-row">
        <button type="button" className="button button-dark" aria-expanded={addingAsset} onClick={()=>{setEquipmentFormError('');setAddingAsset(open=>!open);}}>{addingAsset?<><X size={15}/> Close equipment form</>:<><Plus size={15}/> Register equipment</>}</button>
      </div>}
      {enabled&&authorized&&permissions.includes('asset.write')&&permissions.includes('asset.read')&&addingAsset&&<form className="panel form-stack" aria-label="Register equipment" onSubmit={submitAsset}>
        <h2>Register equipment</h2>
        <EquipmentCatalogPicker
          assetType={assetType}
          manufacturer={manufacturer}
          model={model}
          existingAssets={assets}
          organizationId={organizationAtView}
          rememberCustom={rememberCustomEquipment}
          onRememberCustomChange={setRememberCustomEquipment}
          catalogVersion={equipmentCatalogVersion}
          onChange={(next)=>{
            setEquipmentFormError('');
            setAssetType(next.assetType);
            setManufacturer(next.manufacturer);
            setModel(next.model);
          }}
        />
        {equipmentFormError&&<small role="alert" className="text-amber-800">{equipmentFormError}</small>}
        <Field label="Serial number (optional)" value={serialNumber} onChange={setSerialNumber} placeholder="e.g. from the unit sticker or barcode"/>
        <ResourcePicker kind="site" label="Location" value={siteId} initial={sites} canSearch={permissions.includes('site.read')} canCreate={enabled&&authorized&&permissions.includes('site.write')} customerId={customerId||undefined} onChange={setSiteId} onCreated={record=>{const nextSite=record as Site;setSites(prev=>[nextSite,...prev.filter(s=>s.id!==nextSite.id)]);setSiteRevision(v=>v+1);}}/>
        <ResourcePicker kind="customer" label="Customer" value={customerId} initial={customers} canSearch={permissions.includes('customer.read')} canCreate={enabled&&authorized&&permissions.includes('customer.write')} onChange={setCustomerId} onCreated={record=>setCustomers(prev=>[record as Customer,...prev.filter(c=>c.id!==record.id)])}/>
        <div className="button-row"><button className="button button-dark" disabled={saving}>{saving?'Saving…':'Save equipment'} <ArrowRight size={15}/></button><button type="button" className="button button-light" onClick={()=>{setEquipmentFormError('');setAddingAsset(false);}}>Cancel</button></div>
      </form>}
      {busy?<p className="muted">Loading equipment…</p>:assets.length===0&&directoryError?null:assets.length===0?<p className="muted">No equipment registered yet. Add equipment and link it to a site.</p>:<div className="native-record-list">{assets.map(asset=>{const linkedSite=sites.find(s=>s.id===asset.site_id);return <article key={asset.id} className="site-row"><Package size={18}/><div className="native-record-copy"><b>{formatEquipmentSummary(asset)}</b><small>{[linkedSite?.name||'',asset.serial_number?'SN '+asset.serial_number:'No serial number',formatEquipmentStatus(asset.status)].filter(Boolean).join(' · ')}</small></div><div className="site-row-actions"><button className="button button-light" type="button" onClick={()=>void toggleOperationHistory('asset',asset.id,formatEquipmentSummary(asset))}>{historyTarget?.id===asset.id&&historyTarget.kind==='asset'?'Hide activity':'View activity'}</button>{enabled&&permissions.includes('work.execute')&&<Link className="button button-light" to={'/workspace/capabilities/FIELD_SERVICE?start=1&assetId='+encodeURIComponent(asset.id)+(asset.site_id?'&siteId='+encodeURIComponent(asset.site_id):'')+(asset.customer_id?'&customerId='+encodeURIComponent(asset.customer_id):'')}>Book service</Link>}{enabled&&permissions.includes('asset.write')&&<button className="button button-light" type="button" onClick={()=>setEditingAsset(asset)}>Edit equipment</button>}</div>{editingAsset?.id===asset.id&&<form className="form-stack" onSubmit={saveAsset}><Field label="Equipment type" value={editingAsset.asset_type} onChange={assetType=>setEditingAsset(current=>current?{...current,asset_type:assetType}:null)} required/><div className="two-fields"><Field label="Manufacturer" value={editingAsset.manufacturer||''} onChange={manufacturer=>setEditingAsset(current=>current?{...current,manufacturer}:null)}/><Field label="Model" value={editingAsset.model||''} onChange={model=>setEditingAsset(current=>current?{...current,model}:null)}/></div><Field label="Serial number" value={editingAsset.serial_number||''} onChange={serial_number=>setEditingAsset(current=>current?{...current,serial_number}:null)}/><div className="two-fields"><label className="field-wrap"><span className="field-label">Status</span><select className="field" value={editingAsset.status} onChange={event=>setEditingAsset(current=>current?{...current,status:event.target.value}:null)}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="FAULTED">Needs service</option><option value="RETIRED">Retired</option></select></label><ResourcePicker kind="site" label="Location" value={editingAsset.site_id||''} initial={sites} canSearch={permissions.includes('site.read')} canCreate={enabled&&authorized&&permissions.includes('site.write')} onChange={id=>setEditingAsset(current=>current?{...current,site_id:id||null}:null)} onCreated={record=>{const nextSite=record as Site;setSites(prev=>[nextSite,...prev.filter(s=>s.id!==nextSite.id)]);setSiteRevision(v=>v+1);}}/></div><ResourcePicker kind="customer" label="Related customer" value={editingAsset.customer_id||''} initial={customers} canSearch={permissions.includes('customer.read')} canCreate={enabled&&authorized&&permissions.includes('customer.write')} onChange={id=>setEditingAsset(current=>current?{...current,customer_id:id||null}:null)} onCreated={record=>setCustomers(prev=>[record as Customer,...prev.filter(c=>c.id!==record.id)])}/><div className="button-row"><button className="button button-dark" disabled={saving}>Save equipment</button><button className="button button-light" type="button" onClick={()=>setEditingAsset(null)}>Cancel</button></div></form>}</article>;})}</div>}
      {historyTarget&&<div className="panel form-stack" aria-live="polite"><h3>{historyTarget.kind==='site'?'Location activity':'Equipment history'} · {historyTarget.name}</h3>{historyBusy?<p className="muted">Loading activity…</p>:operationHistory.length===0?<p className="muted">No linked work or service activity is recorded yet.</p>:<div className="native-record-list">{operationHistory.map(item=><Link key={item.source+':'+item.id} className="native-record-open" to={item.source==='WORK'?'/workspace/work/'+item.id:'/workspace/capabilities/'+item.source+'?recordId='+encodeURIComponent(item.id)}><span className="native-record-copy"><b>{item.title}</b><small>{operationHistoryLabels[item.source]||item.source.replaceAll('_',' ').toLowerCase()} · {statusLabel(item.source,item.status)} · {new Date(item.occurredAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}{item.dueAt?' · Due '+new Date(item.dueAt).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}):''}</small></span><ChevronRight size={16} aria-hidden="true"/></Link>)}</div>}<button className="button button-light" type="button" onClick={()=>{setHistoryTarget(null);setOperationHistory([]);}}>Close activity</button></div>}
    </section>;})()}
      {enabled&&authorized&&capabilityKey==='SITE_MANAGEMENT'&&<NativeDomainOperations capabilityKey={capabilityKey} permissions={permissions} customers={customers} sites={sites} assets={assets} onChanged={reloadDirectory} onOpenWork={onOpenWork}/>}
    {capabilityKey==='CUSTOMER_MANAGEMENT'&&!permissions.includes('relationship.read')&&<section className="native-capability-section"><header><div><h2>All customers</h2></div><span className="muted">{customers.length} {customers.length===1?'customer':'customers'}</span></header>{customers.length===0&&busy?<p className="muted" role="status">Loading customers…</p>:customers.length===0&&directoryError?null:customers.length===0?<p className="muted">No customers yet.</p>:<div className="native-record-list">{customers.map(customer=><button type="button" key={customer.id} className="native-record-open" onClick={()=>onOpenCustomer(customer.id)}><Building2 size={18} aria-hidden="true"/><span className="native-record-copy"><b>{customer.name}</b><small>{customer.phone||customer.email||'No phone or email yet'}</small></span><ChevronRight size={16} aria-hidden="true"/></button>)}</div>}</section>}
    {capabilityKey==='MONITORING'&&<section className="native-capability-section"><header><div><h2>Escalated alerts to review</h2></div><span className="muted">{situations.length} latest</span></header>{permissions.includes('situation.read')&&permissions.includes('work.read')?situations.length===0?<p className="muted">No escalated alerts right now.</p>:<div className="native-work-list">{situations.map(item=>{const plain=(value:string)=>value.replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase());return <article key={item.id}><div className="native-work-main"><b>{item.title}</b><small>{plain(item.severity)} · {plain(item.status)}</small>{item.summary&&<p>{item.summary}</p>}</div><div className="native-work-actions"><button className="button button-light" type="button" onClick={()=>onOpenSituation(item)}>Open</button></div></article>;})}</div>:<p className="muted">Your role doesn’t include alerts. Ask the business owner if you need them.</p>}</section>}
    {(activation.explanation||activation.missingWorkflows.length>0)&&<details className="capability-boundary"><summary>{activation.state==='AVAILABLE'?'About this work area':'What’s available here'}</summary><p>{activation.explanation}</p>{activation.missingWorkflows.length>0&&<><h3>Not available yet</h3><ul>{activation.missingWorkflows.map(item=><li key={item}>{item}</li>)}</ul></>}</details>}
  </div>;
}
