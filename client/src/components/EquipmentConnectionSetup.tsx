import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';
import { createAsset, getEquipmentConnection, linkEquipmentDevice, setIntegrationConnectionStatus, signInEquipmentConnection, type ConnectedDevice, type EquipmentConnectionView } from '@/lib/operational-api';
import ResourcePicker from './ResourcePicker';

const NO_RECORDS: never[] = [];
const KIND: Record<ConnectedDevice['kind'], string> = { INVERTER: 'Inverter', BATTERY: 'Battery', SOLAR_CHARGER: 'Solar charge controller', METER: 'Meter', GATEWAY: 'Monitoring gateway', OTHER: 'Equipment' };
const when = (iso: string | null) => iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
const nameOf = (item: { manufacturer: string | null; model: string | null }, kind: string) => [item.manufacturer, item.model].filter(Boolean).join(' ') || kind;
const CHECK_EVERY_MS = 3000, STOP_WAITING_AFTER = 20;

/** One device the maker's system knows about, and which equipment record it is. */
function DeviceRow({ device, onChanged }: { device: ConnectedDevice; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [assetId, setAssetId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // A new record made here is kept if the match then fails, so trying again never makes a second one.
  const made = useRef('');
  const save = async (choose: () => Promise<string | null>, done: string) => {
    setBusy(true); setProblem('');
    try {
      const result = await linkEquipmentDevice(device.id, await choose());
      toast.success(result.faultsLinked ? done + ' ' + result.faultsLinked + (result.faultsLinked === 1 ? ' fault' : ' faults') + ' moved to its record.' : done);
      setOpen(false); setAssetId(''); made.current = '';
      await onChanged();
    } catch (error) { setProblem(error instanceof Error ? error.message : 'That did not save. Try again.'); }
    finally { setBusy(false); }
  };
  const addNew = async () => {
    if (!made.current) made.current = (await createAsset({ assetType: KIND[device.kind], ...(device.manufacturer ? { manufacturer: device.manufacturer } : {}), ...(device.model ? { model: device.model } : {}),
      ...(device.serialNumber ? { serialNumber: device.serialNumber } : {}), ...(siteId ? { siteId } : {}) })).asset.id;
    return made.current;
  };
  const name = nameOf(device, KIND[device.kind]);
  return <li className="connection-row" aria-label={name + ', ' + device.siteName}>
    <b>{name}</b>
    <p className="muted">{[device.siteName, KIND[device.kind], device.serialNumber && 'Serial ' + device.serialNumber, device.online === false ? 'Offline' : null, when(device.lastReportedAt) && 'last reported ' + when(device.lastReportedAt)].filter(Boolean).join(' · ')}</p>
    {device.equipment
      ? <div className="connection-actions"><Link className="button button-light" to={'/workspace/capabilities/SITE_MANAGEMENT?assetId=' + encodeURIComponent(device.equipment.id)}>Open equipment</Link>
        <button type="button" className="button button-light" disabled={busy} onClick={() => void save(async () => null, 'Match removed.')}>Not this equipment</button></div>
      : !open && <div className="connection-actions"><button type="button" className="button button-dark" onClick={() => setOpen(true)}>Match to equipment</button></div>}
    {open && !device.equipment && <div className="connection-history form-stack">
      <ResourcePicker kind="asset" label="Equipment you already have" value={assetId} initial={NO_RECORDS} canSearch onChange={setAssetId}/>
      {assetId
        ? <div className="connection-actions"><button type="button" className="button button-dark" disabled={busy} onClick={() => void save(async () => assetId, 'Matched.')}>{busy ? 'Saving…' : 'This is the one'}</button></div>
        : <><ResourcePicker kind="site" label="Or add it as new, installed at" value={siteId} initial={NO_RECORDS} canSearch canCreate onChange={setSiteId}/>
          <div className="connection-actions"><button type="button" className="button button-dark" disabled={busy || !siteId} onClick={() => void save(addNew, 'Added.')}>{busy ? 'Saving…' : 'Add as new equipment'}</button></div></>}
      <div className="connection-actions"><button type="button" className="button button-light" disabled={busy} onClick={() => { setOpen(false); setProblem(''); }}>Cancel</button></div>
    </div>}
    {problem && <p role="alert">{problem}</p>}
  </li>;
}

/** Sign in to an equipment maker's system. The same screen for every maker: the server says which boxes to show. */
export default function EquipmentConnectionSetup({ providerKey, scope, onChanged }: { providerKey: string; scope: ApiWriteScope; onChanged: () => Promise<void> | void }) {
  const [view, setView] = useState<EquipmentConnectionView | null>(null);
  const [failed, setFailed] = useState(false);
  const [entered, setEntered] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [waits, setWaits] = useState(0);
  const live = useRef(true);
  const { organizationId } = scope;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const next = await getEquipmentConnection(providerKey);
      if (!live.current || next.organizationId !== organizationId || getActiveOrganizationId() !== organizationId) return;
      setView(next); setFailed(false);
    } catch { if (live.current) setFailed(true); }
  }, [providerKey, organizationId]);
  useEffect(() => { void load(); }, [load]);

  const connection = view?.connection ?? null;
  const firstCheck = Boolean(connection && !connection.lastCheckedAt && !connection.problem);
  useEffect(() => {
    if (!firstCheck || waits >= STOP_WAITING_AFTER) return;
    const timer = window.setTimeout(() => { void load().finally(() => { if (live.current) setWaits(n => n + 1); }); }, CHECK_EVERY_MS);
    return () => window.clearTimeout(timer);
  }, [firstCheck, waits, load]);

  if (!view) return <section className="panel">{failed ? <><p role="alert">Could not load this connection.</p><button type="button" className="button button-light" onClick={() => void load()}>Try again</button></> : <p role="status">Loading…</p>}</section>;

  const maker = view.maker, form = !connection || connection.needsSignIn || editing;
  const value = (key: string) => entered[key] ?? view.fields.find(field => field.key === key)?.options?.[0]?.value ?? '';
  const ready = view.fields.every(field => field.optional || value(field.key).trim());
  const connect = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setProblem('');
    try {
      await signInEquipmentConnection(providerKey, Object.fromEntries(view.fields.map(field => [field.key, value(field.key)]).filter(([, text]) => text.trim())), scope);
      if (!live.current) return;
      setEntered({}); setEditing(false); setWaits(0);
      toast.success('Signed in to ' + maker);
      await load(); await onChanged();
    } catch (error) { if (live.current) setProblem(error instanceof Error ? error.message : 'That did not work. Try again.'); }
    finally { if (live.current) setBusy(false); }
  };
  const disconnect = async () => {
    if (!connection) return;
    setBusy(true); setProblem('');
    try { await setIntegrationConnectionStatus(connection.id, 'REVOKED', scope); setAsking(false); toast.success(maker + ' disconnected'); await load(); await onChanged(); }
    catch (error) { if (live.current) setProblem(error instanceof Error ? error.message : 'That did not work. Try again.'); }
    finally { if (live.current) setBusy(false); }
  };
  const unmatched = view.devices.filter(device => !device.equipment && device.kind !== 'GATEWAY'), matched = view.devices.filter(device => device.equipment);
  const signInEnds = when(connection?.signInEndsAt ?? null);

  return <>
    <section className="panel form-stack" aria-label={'Connect ' + maker}>
      <h2>{maker}</h2>
      <p className="muted">When a system has a fault, it shows on that equipment’s record with its warranty and what to do next. Enerlectra only reads. It can’t change or switch anything on your customers’ systems.</p>
      {failed && <p role="alert">Could not check for updates. Showing the last details loaded.</p>}
      {connection && <div className="equipment-account" role="status">
        {connection.problem ? <p><b>{connection.problem}</b></p>
          : firstCheck ? <p><b>Signed in as {connection.account}.</b> {waits >= STOP_WAITING_AFTER ? 'The first check is taking longer than usual. You can leave this page; it carries on by itself.' : 'Fetching your systems…'}</p>
          : <p><b>Signed in as {connection.account}.</b> Last checked {when(connection.lastCheckedAt)}. {signInEnds ? 'You will need to sign in again by ' + signInEnds + '.' : ''}</p>}
        {!editing && !asking && <div className="connection-actions">{!form && <button className="button button-light" type="button" onClick={() => setEditing(true)}>Sign in again</button>}<button className="button button-light" type="button" onClick={() => setAsking(true)}>Disconnect</button></div>}
      </div>}
      {asking && connection && <div role="group" aria-label={'Disconnect ' + maker}>
        <p>Stop receiving faults from {maker}? The faults already on your equipment stay.</p>
        <div className="connection-actions"><button type="button" className="button button-light" onClick={() => setAsking(false)}>Keep connected</button><button type="button" className="button button-dark" disabled={busy} onClick={() => void disconnect()}>Disconnect {maker}</button></div>
      </div>}
      {form && <form className="form-stack" onSubmit={event => void connect(event)}>
        {view.fields.map(field => <label className="field-wrap" key={field.key}><span className="field-label">{field.label}{field.optional ? ' (optional)' : ''}</span>
          {field.options ? <select className="field" value={value(field.key)} onChange={event => setEntered(now => ({ ...now, [field.key]: event.target.value }))}>{field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
            : <input className="field" type={field.secret ? 'password' : 'text'} autoComplete={field.secret ? 'new-password' : 'off'} maxLength={2000} required={!field.optional} value={value(field.key)} onChange={event => setEntered(now => ({ ...now, [field.key]: event.target.value }))}/>}
          {field.help && <small className="muted">{field.help}</small>}</label>)}
        <div className="connection-actions"><button className="button button-dark" disabled={busy || !ready}>{busy ? 'Checking with ' + maker + '…' : 'Sign in to ' + maker}</button>
          {editing && <button type="button" className="button button-light" disabled={busy} onClick={() => { setEditing(false); setEntered({}); setProblem(''); }}>Cancel</button>}</div>
      </form>}
      {problem && <p role="alert">{problem}</p>}
    </section>
    {connection && !firstCheck && <section className="panel equipment-found-panel" aria-label="Equipment found">
      <h2>Equipment found</h2>
      {view.deviceCount === 0 ? <p className="muted">{connection.lastCheckedAt ? 'No systems were found in this account. When one is added in ' + maker + ', it appears here by itself.' : 'Nothing has been read from this account yet.'}</p>
        : <p className="muted">{unmatched.length ? 'Match each one to its equipment record, so its faults reach the right customer.' : 'Every unit is matched to its equipment record.'}</p>}
      {unmatched.length > 0 && <ul className="equipment-found" aria-label="Not matched yet">{unmatched.map(device => <DeviceRow key={device.id} device={device} onChanged={load}/>)}</ul>}
      {matched.length > 0 && <details open={unmatched.length === 0}><summary>Matched ({matched.length})</summary><ul className="equipment-found" aria-label="Matched">{matched.map(device => <DeviceRow key={device.id} device={device} onChanged={load}/>)}</ul></details>}
      {view.deviceCount > view.devices.length && <p className="muted">Showing {view.devices.length} of {view.deviceCount}. Match these and the next ones appear.</p>}
    </section>}
  </>;
}
