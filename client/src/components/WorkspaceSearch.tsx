import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, ArrowUpRight, ClipboardList, Building2, Command, Cpu, LoaderCircle, MapPin, Mic, Search, CreditCard, History, Settings2, Users, X } from 'lucide-react';
import { getActiveOrganizationId } from '@/lib/api';
import { isEquipmentSearchAlias, workspaceSearchOperationAliases } from '@/lib/workspace-search-operation-aliases';
import { searchWorkspace, type WorkspaceSearchRecord, type WorkspaceCapability, type WorkspaceCapabilityRegistryEntry } from '@/lib/operational-api';


type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: {results: ArrayLike<ArrayLike<{transcript: string}>>}) => void) | null;
  onerror: ((event: {error: string}) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type SpeechWindow = Window & {SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor};

type Hit = { id: string; title: string; detail: string; group: string; href: string; icon: 'page'|'customer'|'site'|'asset'|'operation'|'connected'|'payment'|'alert'|'activity'|'record'; status?:string; occurredAt?:string };
type Props = {
  organizationId: string;
  permissions: string[];
  capabilityInventory: WorkspaceCapabilityRegistryEntry[];
  connectedCapabilities: WorkspaceCapability[];
  canManageConnections: boolean;
  onNavigate: (path: string) => void;
};
const quickPages: Array<{id:string;title:string;detail:string;href:string;permission?:string;keywords:string;icon?:Hit['icon']}> = [
  {id:'home',title:'Home',detail:'Daily overview',href:'/workspace',keywords:'home overview today dashboard'},
  {id:'ellie',title:'Ellie',detail:'Open your Ellie conversation',href:'/workspace/ellie',permission:'recommendation.read',keywords:'ellie assistant conversation chat'},
  {id:'tools',title:'Tools',detail:'Open your connected apps from Home',href:'/workspace',keywords:'tools apps gmail sheets maps messages'},
  {id:'customers',title:'Customers',detail:'Find a customer record',href:'/workspace/capabilities/CUSTOMER_MANAGEMENT',permission:'customer.read',keywords:'customer client lookup people contacts',icon:'customer'},
  {id:'sites-assets',title:'Sites and equipment',detail:'Business locations, map search and equipment',href:'/workspace/capabilities/SITE_MANAGEMENT',permission:'site.read',keywords:'sites assets equipment location map',icon:'site'},
  {id:'business-operations',title:'Work areas',detail:'Choose the work Enerlectra handles for you',href:'/workspace/settings/capabilities',keywords:'operations capabilities settings business'},
  {id:'profile',title:'Business profile',detail:'Company details and operating model',href:'/workspace/settings/organisation',keywords:'company profile organisation organization'},
  {id:'people',title:'People and access',detail:'Team members, roles and permissions',href:'/workspace/settings/people',keywords:'team people users roles access'},
  {id:'ellie-settings',title:'Ellie settings',detail:'Choose how Ellie works for you',href:'/workspace/settings/ellie',permission:'recommendation.read',keywords:'ellie assistant settings voice autonomy'},
  {id:'security',title:'Security and access',detail:'Review organisation access',href:'/workspace/settings/security',keywords:'security sessions access'},
];
function matches(hit: Pick<Hit,'title'|'detail'> & {keywords?:string}, query:string) {
  const text=(hit.title+' '+hit.detail+' '+(hit.keywords||'')).toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).filter(Boolean).every(term=>text.includes(term));
}
function iconFor(icon:Hit['icon']) {
  if(icon==='customer')return <Users size={17}/>;
  if(icon==='site')return <MapPin size={17}/>;
  if(icon==='asset')return <Cpu size={17}/>;
  if(icon==='alert')return <Bell size={17}/>;
  if(icon==='payment')return <CreditCard size={17}/>;
  if(icon==='activity')return <History size={17}/>;
  if(icon==='record')return <ClipboardList size={17}/>;
  if(icon==='operation')return <Building2 size={17}/>;
  if(icon==='connected')return <ArrowUpRight size={17}/>;
  return <Settings2 size={17}/>;
}
const recordGroups:Record<WorkspaceSearchRecord['kind'],string>={customer:'Customers',site:'Sites',asset:'Equipment',payment:'Payment records',alert:'Monitoring alerts',activity:'Recent activity',record:'Work'};
function readableStatus(status:string){ return status.replaceAll('_',' ').toLowerCase(); }
function shortDate(value:string){ const date=new Date(value); return Number.isNaN(date.getTime())?'':date.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}); }

export default function WorkspaceSearch({organizationId,permissions,capabilityInventory,connectedCapabilities,canManageConnections,onNavigate}:Props) {
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState('');
  const [lookup,setLookup]=useState<{scope:string;hits:Hit[];phase:'pending'|'loaded'|'partial'|'failed'}|null>(null);
  const [attempt,setAttempt]=useState(0);
  const [voiceMessage,setVoiceMessage]=useState('');
  const recognition=useRef<SpeechRecognitionLike|null>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const dialog=useRef<HTMLElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const permissionKey=permissions.join('|');
  const can=useMemo(()=>new Set(permissions),[permissionKey]);
  useEffect(()=>()=>{recognition.current?.stop();},[]);
  const staticHits=useMemo(()=>{
    const aliases=workspaceSearchOperationAliases(query,capabilityInventory);
    const pages=quickPages.filter(page=>(page.id!=='sites-assets'||!isEquipmentSearchAlias(query))&&(!page.permission||can.has(page.permission)||page.id==='sites-assets'&&can.has('asset.read'))&&(page.id!=='security'||can.has('organization.read')||can.has('organization.manage'))&&(page.id!=='people'||can.has('organization.manage'))&&(page.id!=='business-operations'||can.has('organization.manage'))&&(page.id!=='profile'||can.has('organization.manage'))&&(page.id!=='sites-assets'||can.has('site.read')||can.has('asset.read'))).filter(page=>matches(page,query)).map(page=>({...page,group:'Workspace',icon:page.icon||'page'}));
    const operations=capabilityInventory.filter(item=>item.kind==='NATIVE'&&item.authorized&&item.enabled).map(item=>({id:'operation:'+item.key,title:aliases.get(item.key)?.title??item.label,detail:aliases.get(item.key)?.detail??'Business operation',href:'/workspace/capabilities/'+encodeURIComponent(item.key),group:'Operations',icon:'operation' as const,keywords:item.key.replaceAll('_',' ').toLowerCase(),alias:aliases.has(item.key)})).filter(hit=>hit.alias||matches(hit,query));
    const connected=connectedCapabilities.map(item=>({id:'connected:'+item.key+':'+item.connectionId,title:item.label,detail:item.connectionName,href:'/workspace/tools/'+encodeURIComponent(item.key),group:'Connected apps',icon:'connected' as const,keywords:item.providerKey+' '+item.resourceKeys.join(' ')})).filter(hit=>matches(hit,query));
    const apps=canManageConnections?[{id:'connections',title:'Connections',detail:'Connect WhatsApp, Google and other apps',href:'/workspace/settings/connections',group:'Settings',icon:'connected' as const,keywords:'google whatsapp mobile money integration services'}].filter(hit=>matches(hit,query)):[];
    return [...pages,...operations,...connected,...apps] as Hit[];
  },[query,can,capabilityInventory,connectedCapabilities,canManageConnections]);

  const normalizedQuery=query.trim();
  const scope=JSON.stringify([organizationId,permissionKey,normalizedQuery,attempt]);
  const canLookup=Boolean(organizationId)&&(normalizedQuery.length===0||normalizedQuery.length>=2);
  const visibleLookup=lookup?.scope===scope?lookup:null;
  const loading=canLookup&&(!visibleLookup||visibleLookup.phase==='pending');
  useEffect(()=>{
    if(!open||!canLookup)return;
    let current=true;
    const timer=window.setTimeout(()=>{
      if(getActiveOrganizationId()!==organizationId)return;
      setLookup({scope,hits:[],phase:'pending'});
      void searchWorkspace(normalizedQuery).then(result=>{
        if(!current||getActiveOrganizationId()!==organizationId)return;
        const hits:Hit[]=result.results.filter(row=>row.href.startsWith('/workspace/')&&!row.href.includes('\\')).map(row=>({
          id:row.kind+':'+row.id, group:recordGroups[row.kind], icon:row.kind,
          title:row.title,detail:row.detail,href:row.href,status:row.status,occurredAt:row.occurredAt,
        }));
        setLookup({scope,hits,phase:result.partial?'partial':'loaded'});
      }).catch(()=>{if(current&&getActiveOrganizationId()===organizationId)setLookup({scope,hits:[],phase:'failed'});});
    },normalizedQuery?240:0);
    return()=>{current=false;window.clearTimeout(timer);};
  },[open,canLookup,normalizedQuery,organizationId,scope]);
  const show=()=>{setLookup(null);setOpen(true);};
  const close=()=>{recognition.current?.stop();recognition.current=null;setVoiceMessage('');setOpen(false);setLookup(null);setQuery('');trigger.current?.focus();};
  useEffect(()=>{
    const onKeyDown=(event:KeyboardEvent)=>{
      const key=event.key.toLowerCase();
      if((event.metaKey||event.ctrlKey)&&key==='k'){event.preventDefault();if(open)input.current?.focus();else show();}
      if(key==='escape'&&open){event.preventDefault();close();}
    };
    window.addEventListener('keydown',onKeyDown);
    return()=>window.removeEventListener('keydown',onKeyDown);
  },[open]);
  const hits=[...(visibleLookup?.hits??[]),...(normalizedQuery?staticHits:[])];
  const allHits=hits.filter((hit,index)=>hits.findIndex(other=>other.id===hit.id)===index);
  const manageFocus=(event:React.KeyboardEvent<HTMLElement>)=>{
    if(event.key!=='Tab')return;
    const controls=Array.from(dialog.current?.querySelectorAll<HTMLElement>('input,button:not([disabled])')??[]);
    const first=controls[0],last=controls[controls.length-1];
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  };
  const startVoiceSearch=()=>{
    const speechWindow=window as SpeechWindow;
    const SpeechRecognition=speechWindow.SpeechRecognition||speechWindow.webkitSpeechRecognition;
    if(!SpeechRecognition){setVoiceMessage('Voice search is not available in this browser.');return;}
    recognition.current?.stop();
    const instance=new SpeechRecognition();
    instance.lang=navigator.language||'en-US';
    instance.interimResults=false;
    instance.maxAlternatives=1;
    instance.onresult=event=>{
      const spokenQuery=event.results[0]?.[0]?.transcript?.trim();
      if(spokenQuery)setQuery(spokenQuery);
      setVoiceMessage('');
    };
    instance.onerror=event=>setVoiceMessage(event.error==='not-allowed'?'Allow microphone access in your browser to search by voice.':'Voice search could not start. Try typing instead.');
    instance.onend=()=>{
      recognition.current=null;
      setVoiceMessage(current=>current==='Listening…'?'':current);
    };
    recognition.current=instance;
    setVoiceMessage('Listening…');
    try{instance.start();}catch{recognition.current=null;setVoiceMessage('Voice search could not start. Try typing instead.');}
  };
  const choose=(hit:Hit)=>{close();onNavigate(hit.href);};
  return <div className="workspace-search">
    <button ref={trigger} type="button" className="workspace-search-trigger" aria-label="Search Enerlectra" aria-haspopup="dialog" aria-expanded={open} onClick={show}><Search size={17}/><span>Search Enerlectra</span><kbd><Command size={11}/> K</kbd></button>
    {open&&<div className="workspace-search-overlay" onMouseDown={event=>{if(event.target===event.currentTarget)close();}}>
      <section ref={dialog} onKeyDown={manageFocus} className="workspace-search-dialog" role="dialog" aria-modal="true" aria-label="Search Enerlectra">
        <div className="workspace-search-input"><Search size={19}/><input ref={input} autoFocus maxLength={100} value={query} onChange={event=>setQuery(event.target.value)} placeholder="Name, serial number, payment reference or alert title" aria-label="Search by name, serial number, payment reference or alert title"/><button type="button" className={'workspace-search-voice '+(voiceMessage==='Listening…'?'is-listening':'')} aria-label={voiceMessage==='Listening…'?'Stop voice search':'Search by voice'} title="Search by voice" onClick={()=>{if(voiceMessage==='Listening…'){recognition.current?.stop();setVoiceMessage('');}else startVoiceSearch();}}><Mic size={18}/></button><button type="button" aria-label="Close search" onClick={close}><X size={18}/></button></div>
        <div className="workspace-search-hint">Only records your account can access appear here.</div>{voiceMessage&&<div className="workspace-search-voice-status" role="status">{voiceMessage}</div>}
        <div className="workspace-search-results" role="region" aria-label="Search results">
          {!normalizedQuery&&<h2 className="workspace-search-section">Recent activity</h2>}
          {loading&&<div className="workspace-search-state" role="status"><LoaderCircle size={16} className="spin"/> {normalizedQuery?'Searching your workspace…':'Loading recent activity…'}</div>}
          {(visibleLookup?.phase==='partial'||visibleLookup?.phase==='failed')&&<div className="workspace-search-partial" role="status"><span>{visibleLookup.phase==='partial'?'Some results could not be loaded.':'Could not load workspace results.'}</span><button type="button" className="button button-light" onClick={()=>setAttempt(value=>value+1)}>Try again</button></div>}
          {allHits.map(hit=><button key={hit.id} type="button" className="workspace-search-result" onClick={()=>choose(hit)}><span className="workspace-search-result-icon" aria-hidden="true">{iconFor(hit.icon)}</span><span className="workspace-search-result-copy"><small>{hit.group}</small><strong>{hit.title}</strong><span>{[hit.detail,hit.status&&readableStatus(hit.status),hit.occurredAt&&shortDate(hit.occurredAt)].filter(Boolean).join(' · ')}</span></span><ArrowUpRight size={15} aria-hidden="true"/></button>)}
          {visibleLookup?.phase==='loaded'&&allHits.length===0&&<div className="workspace-search-state" role="status">{normalizedQuery?'No matches. Try a customer name, site address, equipment serial, payment reference or alert title.':'No recent activity to show. Search for a record to view its history.'}</div>}
          {normalizedQuery.length===1&&<div className="workspace-search-state">Type one more character to search records.</div>}
        </div>
      </section>
    </div>}
  </div>;
}