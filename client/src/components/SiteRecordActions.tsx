import {useEffect,useRef,useState,type FormEvent} from 'react';
import {Link} from 'react-router-dom';
import {getActiveOrganizationId} from '@/lib/api';
import {listAssets,updateSite,updateSiteLocation,type Asset,type Site} from '@/lib/operational-api';
import SitePinPicker from './SitePinPicker';
import CustomerSentLocations from './CustomerSentLocations';
import {parseSitePin,siteDirectionsUrl,siteSatelliteUrl} from '@/lib/site-pin';

const directoryPath='/workspace/capabilities/SITE_MANAGEMENT';
const displayStatus=(status:string)=>status.toLowerCase().replaceAll('_',' ');

export function SiteDetailsActions({site,permissions,canEdit,onSaved}:{site:Site;permissions:string[];canEdit:boolean;onSaved:(site:Site)=>void}){
  const [edit,setEdit]=useState<'location'|'pin'|null>(null);
  const [name,setName]=useState(site.name),[address,setAddress]=useState(site.address??'');
  const [latitude,setLatitude]=useState(''),[longitude,setLongitude]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const canWrite=canEdit&&permissions.includes('site.write');
  const directions=siteDirectionsUrl(site.latitude,site.longitude),satellite=siteSatelliteUrl(site.latitude,site.longitude);
  const active=useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const open=(mode:'location'|'pin')=>{
    setName(site.name);setAddress(site.address??'');setLatitude(site.latitude?.toString()??'');setLongitude(site.longitude?.toString()??'');
    setError('');setNotice('');setEdit(mode);
  };
  const save=async(event:FormEvent)=>{
    event.preventDefault();
    if(!canWrite||busy||!edit||getActiveOrganizationId()!==site.organization_id)return;
    setBusy(true);setError('');
    try{
      let result:{site:Site;organizationId:string};
      if(edit==='pin'){
        const pin=parseSitePin(latitude,longitude);
        if(!pin)throw new Error('Enter both coordinates before saving a map pin.');
        result=await updateSiteLocation(site.id,pin.latitude,pin.longitude);
        if(result.site.latitude!==pin.latitude||result.site.longitude!==pin.longitude)throw new Error('The saved pin could not be confirmed.');
      }else{
        if(!name.trim())throw new Error('Enter a location name.');
        result=await updateSite(site.id,{name:name.trim(),address:address.trim()||null});
      }
      if(result.organizationId!==site.organization_id||result.site.organization_id!==site.organization_id||result.site.id!==site.id)throw new Error('The saved site could not be confirmed.');
      if(!active.current||getActiveOrganizationId()!==site.organization_id)return;
      onSaved(result.site);setEdit(null);setNotice(edit==='pin'?'Map pin saved.':'Location updated.');
    }catch(reason){if(active.current&&getActiveOrganizationId()===site.organization_id)setError(reason instanceof Error?reason.message:'Could not save the site.');}
    finally{if(active.current)setBusy(false);}
  };
  return <>
    <div className="button-row" aria-label="Site actions">
      {directions&&satellite&&<><a className="button button-light" href={directions} target="_blank" rel="noopener noreferrer">Directions</a><a className="button button-light" href={satellite} target="_blank" rel="noopener noreferrer">View satellite</a></>}
      {canWrite&&<><button className="button button-light" type="button" disabled={busy||edit!==null} onClick={()=>open('location')}>Edit location</button><button className="button button-light" type="button" disabled={busy||edit!==null} onClick={()=>open('pin')}>{directions?'Edit pin':'Add pin'}</button></>}
    </div>
    {notice&&<p role="status">{notice}</p>}
    {canWrite&&edit&&<form className="panel form-stack" aria-label={edit==='pin'?'Save site map pin':'Edit site location'} onSubmit={save}>
      {edit==='location'?<>
        <label className="field-wrap"><span className="field-label">Location name</span><input className="field" value={name} onChange={event=>setName(event.target.value)} required/></label>
        <label className="field-wrap"><span className="field-label">Where is the site?</span><input className="field" value={address} onChange={event=>setAddress(event.target.value)} placeholder="e.g. Near the market in Kitwe, behind the clinic"/></label>
      </>:<>
        <SitePinPicker latitude={latitude} longitude={longitude} onLatitude={setLatitude} onLongitude={setLongitude} onPin={(lat,lon)=>{setLatitude(lat);setLongitude(lon);}}/>
        {site.customer_id&&<CustomerSentLocations customerId={site.customer_id} canRead={permissions.includes('customer.read')&&permissions.includes('communication.read')} hasPin={Boolean(latitude.trim()||longitude.trim())} onUse={(lat,lon)=>{setLatitude(lat);setLongitude(lon);}}/>}
      </>}
      {error&&<p role="alert">{error}</p>}
      <div className="button-row"><button className="button button-dark" disabled={busy}>{busy?'Saving…':edit==='pin'?'Save map pin':'Save location'}</button><button className="button button-light" type="button" disabled={busy} onClick={()=>{setEdit(null);setError('');}}>Cancel</button></div>
    </form>}
  </>;
}

export function SiteEquipment({site}:{site:Site}){
  const [page,setPage]=useState(1),[retry,setRetry]=useState(0);
  const [result,setResult]=useState<{phase:'loading'|'ready'|'error';assets:Asset[];pages:number}>({phase:'loading',assets:[],pages:1});
  useEffect(()=>{
    if(getActiveOrganizationId()!==site.organization_id)return;
    let current=true;setResult({phase:'loading',assets:[],pages:1});
    void listAssets({siteId:site.id,page,pageSize:20}).then(response=>{
      if(!current||getActiveOrganizationId()!==site.organization_id)return;
      if(response.organizationId!==site.organization_id)throw new Error('Unexpected workspace');
      setResult({phase:'ready',assets:response.assets.filter(asset=>asset.organization_id===site.organization_id&&asset.site_id===site.id),pages:Math.max(1,response.totalPages??1)});
    }).catch(()=>{if(current&&getActiveOrganizationId()===site.organization_id)setResult({phase:'error',assets:[],pages:1});});
    return()=>{current=false;};
  },[site.id,site.organization_id,page,retry]);
  return <section aria-label="Equipment at this site">
    <h3>Equipment at this site</h3>
    {result.phase==='loading'?<p role="status">Loading equipment…</p>:result.phase==='error'?<div role="alert"><p>Could not load equipment at this site.</p><button type="button" className="button button-light" onClick={()=>setRetry(value=>value+1)}>Try again</button></div>:<>
      {result.assets.length===0?<p>No equipment recorded at this site.</p>:<ul className="workspace-resource-history">{result.assets.map(asset=><li key={asset.id}><Link to={directoryPath+'?assetId='+encodeURIComponent(asset.id)}>{[asset.manufacturer,asset.model,asset.asset_type].filter(Boolean).join(' ')}</Link><small>{[asset.serial_number?'Serial '+asset.serial_number:'No serial number',displayStatus(asset.status)].join(' · ')}</small></li>)}</ul>}
      {result.pages>1&&<div className="button-row"><button className="button button-light" type="button" disabled={page<=1} onClick={()=>setPage(n=>n-1)}>Previous equipment</button><span>Page {page} of {result.pages}</span><button className="button button-light" type="button" disabled={page>=result.pages} onClick={()=>setPage(n=>n+1)}>Next equipment</button></div>}
    </>}
  </section>;
}
