import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import ProviderIcon from './ProviderIcon';
import {resumeConnectedAppWrite,prepareAnotherConnectedAppWrite,type ConnectedWriteAttempt} from '@/lib/connected-app-write-attempt';
import { addConnectedApp, listConnectedApps, refreshConnectedApp, removeConnectedApp, runConnectedAppTool, setConnectedAppTool,
  type ConnectedApp, type ConnectedAppTool } from '@/lib/operational-api';

const label = (tool: ConnectedAppTool) => tool.title || tool.name.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/**
 * Settings › Connected tools: connect another app by its MCP address and choose which of its
 * tools the business may use. Tools that only read can also be used by Ellie.
 */
export function ConnectedAppsSettings() {
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', url: '', authHeader: 'Authorization', key: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { const result = await listConnectedApps(); setApps(Array.isArray(result?.apps) ? result.apps : []); setFailed(false); } catch { setFailed(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await work(); await load(); } catch (actError) { await load(); setError(actError instanceof Error ? actError.message : 'That did not work.'); }
    finally { setBusy(false); }
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    void act(async () => { await addConnectedApp({ ...form, key: form.key || undefined }); setAdding(false); setForm({ name: '', url: '', authHeader: 'Authorization', key: '' }); });
  };
  if (failed || !apps) return null; // The tools above still work; this section appears once it loads.
  return <section className="connected-apps panel" aria-labelledby="connected-apps-title">
    <div className="connections-catalogue-heading"><h2 id="connected-apps-title">Apps connected by MCP address</h2>
      <p className="muted">Connect an app with its address and key, then choose which of its tools your team may use. They appear under Tools on Home. Tools that only look things up can be used by Ellie too.</p></div>
    {apps.map((app) => <article className="connected-app" key={app.id} aria-label={app.name}>
      <div className="connected-app-head"><div><strong>{app.name}</strong><p className="muted">{app.url}{app.status === 'ERROR' && app.lastError ? ' · ' + app.lastError : ''}</p></div>
        <div className="button-row">
          <button type="button" className="button button-light" disabled={busy} onClick={() => void act(() => refreshConnectedApp(app.id))}>Check again</button>
          <button type="button" className="button button-light" disabled={busy} onClick={() => { if (window.confirm('Disconnect ' + app.name + '? Its tools disappear from Enerlectra.')) void act(() => removeConnectedApp(app.id)); }}>Disconnect</button>
        </div></div>
      {app.tools.length === 0 ? <p className="muted">This app offers no tools.</p> : <ul className="connected-app-tools">
        {app.tools.map((tool) => <li key={tool.name}>
          <label className="connected-app-tool">
            <input type="checkbox" checked={tool.enabled} onChange={(event) => {
              const enabled = event.target.checked;
              setApps((current) => current?.map((item) => item.id !== app.id ? item : { ...item, tools: item.tools.map((t) => t.name === tool.name ? { ...t, enabled } : t) }) ?? null);
              void act(() => setConnectedAppTool(app.id, tool.name, enabled));
            }} />
            <span><strong>{label(tool)}</strong> <span className={'connected-app-kind' + (tool.readsOnly ? ' is-read' : ' is-change')}>{tool.readsOnly ? 'Looks things up' : 'Changes data in ' + app.name}</span>
              {tool.description && <small>{tool.description}</small>}</span>
          </label>
        </li>)}
      </ul>}
    </article>)}
    {!adding ? <div className="button-row">
      <button type="button" className="button button-dark" onClick={() => setAdding(true)}>Connect an app</button>
    </div> : <form className="form-stack connected-app-form" onSubmit={add}>
      <label className="field-wrap"><span className="field-label">Name</span><input className="field" required maxLength={80} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Solar monitoring" /></label>
      <label className="field-wrap"><span className="field-label">MCP address</span><input className="field" required value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://…" /></label>
      <label className="field-wrap"><span className="field-label">Key header</span><input className="field" value={form.authHeader} onChange={(event) => setForm({ ...form, authHeader: event.target.value })} /></label>
      <label className="field-wrap"><span className="field-label">Key (if the app needs one)</span><input className="field" type="password" autoComplete="off" value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })} /></label>
      <p className="muted">Enerlectra checks the app answers before saving. The key is stored encrypted and never shown again. Every tool starts switched off.</p>
      <div className="button-row"><button className="button button-dark" disabled={busy}>{busy ? 'Checking…' : 'Connect'}</button>
        <button type="button" className="button button-light" onClick={() => { setAdding(false); setError(''); }}>Cancel</button></div>
    </form>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

/** Home's Connected tools list: the tools your business switched on, ready to use. */
export function useConnectedAppTools(organizationId: string, enabled: boolean) {
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [canManage, setCanManage] = useState(false);
  useEffect(() => {
    if (!enabled || !organizationId) return;
    let live = true;
    listConnectedApps().then((result) => {
      if (!live || !Array.isArray(result?.apps)) return;
      const manage = result.canManage === true;
      setCanManage(manage);
      setApps(result.apps.filter(app=>app.status==='ACTIVE').map((app) => ({ ...app, tools: app.tools.filter((tool) => tool.enabled && (tool.readsOnly || manage)) })).filter((app) => app.tools.length));
    }).catch(() => undefined);
    return () => { live = false; };
  }, [organizationId, enabled]);
  return { apps, canManage };
}

/** One item in Home's Connected tools list per app; its tools open a small form below the list. */
export function ConnectedAppItems({ apps, open, onOpen }: { apps: ConnectedApp[]; open: { appId: string; tool: string } | null; onOpen: (value: { appId: string; tool: string } | null) => void }) {
  return <>{apps.flatMap((app) => app.tools.map((tool) => {
    const isOpen = open?.appId === app.id && open.tool === tool.name;
    return <li key={app.id + ':' + tool.name}><button type="button" aria-expanded={isOpen} onClick={() => onOpen(isOpen ? null : { appId: app.id, tool: tool.name })}>
      <span className="home-connected-tool-name"><span aria-hidden="true" className="home-work-provider"><ProviderIcon providerKey="MCP_APP"/></span><span>{app.name} · {label(tool)}{!tool.readsOnly && <small>Changes data in {app.name}</small>}</span></span></button></li>;
  }))}</>;
}
export function ConnectedAppRunner({ apps, open }: { apps: ConnectedApp[]; open: { appId: string; tool: string } | null }) {
  const app = apps.find((item) => item.id === open?.appId);
  const tool = app?.tools.find((item) => item.name === open?.tool);
  return app && tool ? <ToolRunner key={app.id + ':' + tool.name} app={app} tool={tool} /> : null;
}

/** A small form built from the tool's own description of what it needs. */
function ToolRunner({ app, tool }: { app: ConnectedApp; tool: ConnectedAppTool }) {
  const fields = Object.entries(tool.inputSchema?.properties ?? {});
  const required = new Set(tool.inputSchema?.required ?? []);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; status?:'SUCCEEDED'|'FAILED'|'UNKNOWN' } | null>(null);
  const [attempt,setAttempt]=useState<ConnectedWriteAttempt|null>(null);
  const running=useRef(false);
  const changeValue=(key:string,value:string|boolean)=>{setValues(current=>({...current,[key]:value}));setConfirmed(false);setResult(null);setAttempt(null);};
  const [error, setError] = useState('');
  const run = async (event: FormEvent) => {
    event.preventDefault();if(running.current||(!tool.readsOnly&&!confirmed))return;running.current=true;setBusy(true);setError('');setResult(null);
    const input: Record<string, unknown> = {};
    for (const [key, field] of fields) {
      const value = values[key];
      if (value === undefined || value === '') continue;
      input[key] = field.type === 'number' || field.type === 'integer' ? Number(value) : value;
    }
    try { const write=tool.readsOnly?undefined:await resumeConnectedAppWrite(app.id,tool.name,input);setAttempt(write??null);setResult(await runConnectedAppTool(app.id, tool.name, input, confirmed,write)); }
    catch (runError) { setError(runError instanceof Error ? runError.message : 'The tool did not run.'); }
    finally { running.current=false;setBusy(false); }
  };
  return <form className="form-stack connected-app-runner" onSubmit={(event) => void run(event)} aria-label={label(tool)}>
    {tool.description && <p className="muted">{tool.description}</p>}
    {fields.map(([key, field]) => field.type === 'boolean'
      ? <label key={key} className="connected-app-check"><input type="checkbox" checked={Boolean(values[key])} disabled={busy} onChange={(event)=>changeValue(key,event.target.checked)} /> {field.description || key}</label>
      : <label key={key} className="field-wrap"><span className="field-label">{key.replace(/[_-]+/g, ' ')}{required.has(key) ? '' : ' (optional)'}</span>
        {Array.isArray(field.enum) ? <select className="field" required={required.has(key)} value={String(values[key] ?? '')} disabled={busy} onChange={(event)=>changeValue(key,event.target.value)}>
          <option value="">Choose…</option>{field.enum.map((option) => <option key={String(option)} value={String(option)}>{String(option)}</option>)}</select>
        : <input className="field" required={required.has(key)} type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'} value={String(values[key] ?? '')}
          disabled={busy} onChange={(event)=>changeValue(key,event.target.value)} placeholder={field.description} />}</label>)}
    {!tool.readsOnly && <label className="connected-app-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} /> I understand this changes data in {app.name}.</label>}
    <div className="button-row"><button className="button button-dark" disabled={busy || (!tool.readsOnly && (!confirmed||result?.status==='SUCCEEDED'||result?.status==='FAILED'))}>{busy ? 'Running…' : tool.readsOnly ? 'Look up' : result?.status==='UNKNOWN'?'Check previous result':'Run'}</button>
    {!tool.readsOnly&&attempt&&(result?.status==='SUCCEEDED'||result?.status==='FAILED')&&<button type="button" className="button button-light" onClick={()=>{prepareAnotherConnectedAppWrite(attempt);setAttempt(null);setConfirmed(false);setResult(null);}}>Prepare another run</button>}</div>
    {result && <div className={'connected-app-result' + (result.ok ? '' : ' is-problem')} role="status"><small>From {app.name}{!tool.readsOnly&&result.status==='SUCCEEDED'?' · App reported success':!tool.readsOnly&&result.status==='UNKNOWN'?' · Outcome not confirmed':''}</small><pre>{result.text}</pre></div>}
    {error && <p role="alert">{error}</p>}
  </form>;
}
