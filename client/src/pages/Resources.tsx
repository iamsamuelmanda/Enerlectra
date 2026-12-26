import { useEffect, useState, type FormEvent } from 'react';
import { Activity, Boxes, Building2, MapPin, Plus, RefreshCw, Route } from 'lucide-react';
import toast from 'react-hot-toast';
import { createAsset, createSite, getSiteRoute, listAssets, listCustomers, listSites, updateSiteLocation, type Asset, type Customer, type Site } from '@/lib/operational-api';
import { getActiveOrganizationId } from '@/lib/api';
import { rememberCustomEquipmentEntry } from '@/lib/equipment-catalog';
import EquipmentCatalogPicker from '@/components/EquipmentCatalogPicker';
import { GOOGLE_MAPS_API_KEY } from '@/lib/google-maps';
import { InAppRouteMap } from '@/components/SiteMapComponents';

const buttonClass = 'button button-dark';
const secondaryClass = 'button button-light';
const fieldClass = 'field';

export default function Resources() {
  const [sites, setSites] = useState<Site[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [canWriteSites, setCanWriteSites] = useState(false);
  const [canWriteAssets, setCanWriteAssets] = useState(false);
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [siteName, setSiteName] = useState('');
  const [siteAddress, setSiteAddress] = useState('');
  const [siteCustomer, setSiteCustomer] = useState('');
  const [siteLatitude, setSiteLatitude] = useState('');
  const [siteLongitude, setSiteLongitude] = useState('');
  const [assetType, setAssetType] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [model, setModel] = useState('');
  const [serial, setSerial] = useState('');
  const [assetCustomer, setAssetCustomer] = useState('');
  const [assetSite, setAssetSite] = useState('');
  const [routeOriginId, setRouteOriginId] = useState('');
  const [routeDestinationId, setRouteDestinationId] = useState('');
  const [routeBusy, setRouteBusy] = useState(false);
  const [routeSummary, setRouteSummary] = useState<{ distanceMeters: number; durationSeconds: number } | null>(null);
  const [showRouteMap, setShowRouteMap] = useState(false);
  const [editingLocationSiteId, setEditingLocationSiteId] = useState<string | null>(null);
  const [locationLatitude, setLocationLatitude] = useState('');
  const [locationLongitude, setLocationLongitude] = useState('');
  const [locationSaving, setLocationSaving] = useState(false);
  const [rememberCustomEquipment, setRememberCustomEquipment] = useState(true);
  const [equipmentCatalogVersion, setEquipmentCatalogVersion] = useState(0);
  const [equipmentError, setEquipmentError] = useState('');

  const refresh = async () => {
    setBusy(true);
    try {
      const [siteResult, assetResult, customerResult] = await Promise.all([listSites(), listAssets(), listCustomers()]);
      setSites(siteResult.sites || []);
      setAssets(assetResult.assets || []);
      setCustomers(customerResult.customers || []);
      setCanWriteSites(siteResult.canWrite);
      setCanWriteAssets(assetResult.canWrite);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load sites and assets');
    } finally { setBusy(false); }
  };

  useEffect(() => { void refresh(); }, []);

  const saveSite = async (event: FormEvent) => {
    event.preventDefault();
    if (!siteName.trim()) return;
    if (Boolean(siteLatitude.trim()) !== Boolean(siteLongitude.trim())) {
      toast.error('Enter both coordinates, or leave both blank.');
      return;
    }
    const latitude = siteLatitude.trim() ? Number(siteLatitude) : undefined;
    const longitude = siteLongitude.trim() ? Number(siteLongitude) : undefined;
    if ((latitude !== undefined && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90))
      || (longitude !== undefined && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))) {
      toast.error('Check the latitude and longitude values.');
      return;
    }
    setSaving(true);
    try {
      await createSite({ name: siteName.trim(), address: siteAddress.trim() || undefined, customerId: siteCustomer || undefined, latitude, longitude });
      setSiteName(''); setSiteAddress(''); setSiteCustomer(''); setSiteLatitude(''); setSiteLongitude('');
      toast.success('Site saved to this organization.');
      await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save site'); }
    finally { setSaving(false); }
  };

  const editSiteLocation = (site: Site) => {
    setEditingLocationSiteId(site.id);
    setLocationLatitude(typeof site.latitude === 'number' ? String(site.latitude) : '');
    setLocationLongitude(typeof site.longitude === 'number' ? String(site.longitude) : '');
  };

  const saveSiteLocation = async (event: FormEvent, siteId: string) => {
    event.preventDefault();
    const latitude = Number(locationLatitude);
    const longitude = Number(locationLongitude);
    if (!locationLatitude.trim() || !locationLongitude.trim() || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      toast.error('Enter valid latitude and longitude values.');
      return;
    }
    setLocationSaving(true);
    try {
      await updateSiteLocation(siteId, latitude, longitude);
      setEditingLocationSiteId(null);
      toast.success('Site coordinates saved.');
      await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save site coordinates'); }
    finally { setLocationSaving(false); }
  };

  const planRoute = async () => {
    if (!routeOriginId || !routeDestinationId || routeOriginId === routeDestinationId) return;
    setRouteBusy(true);
    setRouteSummary(null);
    try {
      const result = await getSiteRoute(routeOriginId, routeDestinationId);
      setRouteSummary(result.route);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not calculate travel between these sites');
    } finally { setRouteBusy(false); }
  };

  const locatedSites = sites.filter(site => typeof site.latitude === 'number' && typeof site.longitude === 'number');
  const routeOrigin = locatedSites.find(site => site.id === routeOriginId);
  const routeDestination = locatedSites.find(site => site.id === routeDestinationId);

  const saveAsset = async (event: FormEvent) => {
    event.preventDefault();
    if (!assetType.trim()) {
      setEquipmentError('Select equipment from the catalog or click "Can’t find it? Add custom" first.');
      return;
    }
    setEquipmentError('');
    setSaving(true);
    try {
      await createAsset({ assetType: assetType.trim(), manufacturer: manufacturer.trim() || undefined, model: model.trim() || undefined, serialNumber: serial.trim() || undefined, customerId: assetCustomer || undefined, siteId: assetSite || undefined });
      if (rememberCustomEquipment) {
        rememberCustomEquipmentEntry(getActiveOrganizationId(), {
          assetType: assetType.trim(),
          manufacturer: manufacturer.trim(),
          model: model.trim(),
        });
        setEquipmentCatalogVersion((v) => v + 1);
      }
      setAssetType(''); setManufacturer(''); setModel(''); setSerial('');
      toast.success('Equipment saved to this organization.');
      await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save equipment'); }
    finally { setSaving(false); }
  };

  const customerName = (id?: string | null) => customers.find(item => item.id === id)?.name || 'No customer linked';
  const siteNameFor = (id?: string | null) => sites.find(item => item.id === id)?.name || 'No site linked';

  return <section className="content-area">
    <div className="page-title"><div><div className="eyebrow">OPERATIONS / CUSTOMER CONTEXT</div><h1>Sites &amp; equipment</h1><p>Maintain the locations and resources your organisation connects to its work. Records are scoped to the active organization.</p></div><button className={secondaryClass} onClick={() => void refresh()} disabled={busy}><RefreshCw size={15}/> Refresh</button></div>
    <div className="workspace-grid">
      <section className="panel">
        <div className="panel-head"><div><div className="eyebrow">ORGANISATIONAL LOCATIONS</div><h2>Sites</h2></div><span className="count-pill">{sites.length} records</span></div>
        {busy ? <div className="empty-state">Loading sites…</div> : sites.length ? <div className="queue-list">{sites.map(site => <article className="queue-row" key={site.id}><span className="queue-severity"><Building2 size={18}/></span><span className="queue-copy"><b>{site.name}</b><small>{site.address || 'No address'} · {customerName(site.customer_id)}</small><span className="queue-meta">{typeof site.latitude === 'number' && typeof site.longitude === 'number' ? <span><MapPin size={12}/> {site.latitude.toFixed(5)}, {site.longitude.toFixed(5)}</span> : <span>Coordinates not added</span>}</span>{canWriteSites&&<button type="button" className="text-link" onClick={()=>editSiteLocation(site)}>{typeof site.latitude === 'number' && typeof site.longitude === 'number' ? 'Edit coordinates' : 'Add coordinates'}</button>}{editingLocationSiteId===site.id&&<form className="form-stack" onSubmit={event=>void saveSiteLocation(event,site.id)}><div className="workspace-grid"><label className="field-wrap"><span className="field-label">Latitude</span><input className={fieldClass} type="number" inputMode="decimal" min="-90" max="90" step="any" value={locationLatitude} onChange={event=>setLocationLatitude(event.target.value)} required/></label><label className="field-wrap"><span className="field-label">Longitude</span><input className={fieldClass} type="number" inputMode="decimal" min="-180" max="180" step="any" value={locationLongitude} onChange={event=>setLocationLongitude(event.target.value)} required/></label></div><small className="muted">Paste decimal-degree coordinates from Google Maps. They are sent to Google only when you calculate a route or open directions.</small><div className="connection-actions"><button type="submit" className={secondaryClass} disabled={locationSaving}>{locationSaving?'Saving…':'Save coordinates'}</button><button type="button" className={secondaryClass} onClick={()=>setEditingLocationSiteId(null)}>Cancel</button></div></form>}</span></article>)}</div> : <div className="empty-state">No sites recorded yet. Add a customer location to begin linking service work to physical assets.</div>}
        <div className="form-divider"/><div className="eyebrow">GOOGLE MAPS ROUTING</div><h3>Plan travel between sites</h3><p className="muted">Driving estimates use site coordinates and Google Routes. Coordinates are sent to Google only when you calculate a route; site names and addresses stay in Enerlectra.</p>
        {locatedSites.length < 2 ? <p className="muted">Add coordinates to at least two sites to calculate driving distance and estimated travel time.</p> : <div className="form-stack"><label className="field-wrap"><span className="field-label">Starting site</span><select className={fieldClass} value={routeOriginId} onChange={e=>{setRouteOriginId(e.target.value);setRouteSummary(null);setShowRouteMap(false);}}><option value="">Choose a site</option>{locatedSites.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}</select></label><label className="field-wrap"><span className="field-label">Destination</span><select className={fieldClass} value={routeDestinationId} onChange={e=>{setRouteDestinationId(e.target.value);setRouteSummary(null);setShowRouteMap(false);}}><option value="">Choose a site</option>{locatedSites.filter(site=>site.id!==routeOriginId).map(site=><option key={site.id} value={site.id}>{site.name}</option>)}</select></label><button type="button" className={secondaryClass} onClick={()=>void planRoute()} disabled={routeBusy || !routeOriginId || !routeDestinationId}><Route size={15}/>{routeBusy?'Calculating…':'Calculate driving route'}</button>{routeSummary && <div className="empty-state" role="status"><b>{(routeSummary.distanceMeters / 1000).toFixed(1)} km</b> · about {Math.max(1,Math.round(routeSummary.durationSeconds / 60))} min{GOOGLE_MAPS_API_KEY && routeOrigin && routeDestination && <> · <button type="button" className="text-link" onClick={()=>setShowRouteMap(v=>!v)}>{showRouteMap ? 'Hide route map' : 'View route on map'}</button></>}</div>}{showRouteMap && GOOGLE_MAPS_API_KEY && routeOrigin && routeDestination && typeof routeOrigin.latitude === 'number' && typeof routeOrigin.longitude === 'number' && typeof routeDestination.latitude === 'number' && typeof routeDestination.longitude === 'number' && <InAppRouteMap stops={[{ lat: routeOrigin.latitude, lng: routeOrigin.longitude, label: routeOrigin.name }, { lat: routeDestination.latitude, lng: routeDestination.longitude, label: routeDestination.name }]} title={`${routeOrigin.name} → ${routeDestination.name}`} onClose={()=>setShowRouteMap(false)} />}</div>}
        {canWriteSites ? <form className="form-stack" onSubmit={saveSite}><div className="form-divider"/><div className="eyebrow">ADD SITE</div><label className="field-wrap"><span className="field-label">Site name</span><input className={fieldClass} value={siteName} onChange={e=>setSiteName(e.target.value)} placeholder="e.g. project site, branch, facility or service location" required/></label><label className="field-wrap"><span className="field-label">Address or location</span><input className={fieldClass} value={siteAddress} onChange={e=>setSiteAddress(e.target.value)} placeholder="Town, area or physical address"/></label><div className="workspace-grid"><label className="field-wrap"><span className="field-label">Latitude (optional)</span><input className={fieldClass} type="number" inputMode="decimal" min="-90" max="90" step="any" value={siteLatitude} onChange={e=>setSiteLatitude(e.target.value)} placeholder="e.g. -15.4167"/></label><label className="field-wrap"><span className="field-label">Longitude (optional)</span><input className={fieldClass} type="number" inputMode="decimal" min="-180" max="180" step="any" value={siteLongitude} onChange={e=>setSiteLongitude(e.target.value)} placeholder="e.g. 28.2833"/></label></div><small className="muted">Coordinates must be decimal degrees. Both are required to plan a route.</small><label className="field-wrap"><span className="field-label">Customer</span><select className={fieldClass} value={siteCustomer} onChange={e=>setSiteCustomer(e.target.value)}><option value="">No customer linked</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><button className={buttonClass} disabled={saving || !siteName.trim()}><Plus size={15}/> Save site</button></form> : <p className="muted">Your role does not permit creating sites.</p>}
      </section>
      <section className="panel">
        <div className="panel-head"><div><div className="eyebrow">OPERATIONAL ASSETS</div><h2>Assets</h2></div><span className="count-pill">{assets.length} records</span></div>
        {busy ? <div className="empty-state">Loading assets…</div> : assets.length ? <div className="queue-list">{assets.map(asset=><article className="queue-row" key={asset.id}><span className="queue-severity"><Boxes size={18}/></span><span className="queue-copy"><b>{[asset.manufacturer,asset.model].filter(Boolean).join(' ') || asset.asset_type.replaceAll('_',' ')}</b><small>{asset.asset_type.replaceAll('_',' ')} · {asset.serial_number || 'No serial'} · {siteNameFor(asset.site_id)}</small><span className="queue-meta"><span>{customerName(asset.customer_id)}</span></span></span></article>)}</div> : <div className="empty-state">No equipment recorded yet. Add the equipment, facilities or other resources your organisation manages.</div>}
        {canWriteAssets ? <form className="form-stack" onSubmit={saveAsset}><div className="form-divider"/><div className="eyebrow">REGISTER EQUIPMENT</div><EquipmentCatalogPicker assetType={assetType} manufacturer={manufacturer} model={model} existingAssets={assets} organizationId={getActiveOrganizationId()} rememberCustom={rememberCustomEquipment} onRememberCustomChange={setRememberCustomEquipment} catalogVersion={equipmentCatalogVersion} onChange={(next) => { setEquipmentError(''); setAssetType(next.assetType); setManufacturer(next.manufacturer); setModel(next.model); }} />{equipmentError && <small role="alert" className="text-amber-800">{equipmentError}</small>}<label className="field-wrap"><span className="field-label">Serial number (optional)</span><input className={fieldClass} value={serial} onChange={e=>setSerial(e.target.value)} placeholder="Serial number"/></label><label className="field-wrap"><span className="field-label">Customer</span><select className={fieldClass} value={assetCustomer} onChange={e=>{setAssetCustomer(e.target.value);setAssetSite('');}}><option value="">No customer linked</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label className="field-wrap"><span className="field-label">Site</span><select className={fieldClass} value={assetSite} onChange={e=>setAssetSite(e.target.value)}><option value="">No site linked</option>{sites.filter(s=>!assetCustomer || !s.customer_id || s.customer_id===assetCustomer).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label><button className={buttonClass} disabled={saving}><Plus size={15}/> Register equipment</button></form> : <p className="muted">Your role does not permit registering equipment.</p>}
      </section>
    </div>
    <p className="muted"><Activity size={14}/> Customer, site and asset links make issue history and service coordination more useful. This screen does not imply live equipment telemetry or remote monitoring.</p>
  </section>;
}
