import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';
import { connectTaxAccount, getTaxConnection, setIntegrationConnectionStatus, type TaxConnection } from '@/lib/operational-api';

const said = (error: unknown) => error instanceof Error ? error.message : 'That did not work. Try again.';

/** A business connects its own DigiTax account here, once. Sending happens on the invoice. */
export default function TaxConnectionSetup({ scope, onChanged }: { scope: ApiWriteScope; onChanged: () => Promise<void> | void }) {
  const [connection, setConnection] = useState<TaxConnection | null | undefined>(undefined);
  const [failed, setFailed] = useState(false), [key, setKey] = useState(''), [editing, setEditing] = useState(false), [asking, setAsking] = useState(false), [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  const live = useRef(true), { organizationId } = scope;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const load = useCallback(async () => {
    try {
      const next = await getTaxConnection();
      if (!live.current || next.organizationId !== organizationId || getActiveOrganizationId() !== organizationId) return;
      setConnection(next.connection); setFailed(false);
    } catch { if (live.current) setFailed(true); }
  }, [organizationId]);
  useEffect(() => { void load(); }, [load]);
  if (connection === undefined) return <section className="panel">{failed ? <><p role="alert">Could not load this connection.</p><button type="button" className="button button-light" onClick={() => void load()}>Try again</button></> : <p role="status">Loading…</p>}</section>;

  const form = !connection || connection.needsKey || editing;
  const act = async (work: () => Promise<string>) => {
    setBusy(true); setProblem('');
    try { const done = await work(); if (!live.current) return; toast.success(done); await load(); await onChanged(); }
    catch (error) { if (live.current) setProblem(said(error)); }
    finally { if (live.current) setBusy(false); }
  };
  const connect = (event: FormEvent) => { event.preventDefault(); void act(async () => { await connectTaxAccount(key.trim(), scope); setKey(''); setEditing(false); return 'DigiTax connected'; }); };

  return <section className="panel form-stack" aria-label="Connect DigiTax">
    <h2>DigiTax</h2>
    <p className="muted">Send an invoice to ZRA from the sale itself. ZRA’s receipt number and code come back onto the invoice you give your customer. Nothing is sent until someone presses send.</p>
    {failed && <p role="alert">Could not check for updates. Showing the last details loaded.</p>}
    {connection && <div className="equipment-account" role="status">
      <p>{connection.problem ? <b>{connection.problem}</b> : <><b>Connected{connection.taxPin ? ' for TPIN ' + connection.taxPin : ''}.</b> Open an invoice in Quotes &amp; invoices to send it.</>}</p>
      {connection.test && <p>This is a DigiTax test business. Its tax invoices are for practice and don’t count with ZRA.</p>}
      {!editing && !asking && <div className="connection-actions">{!form && <button className="button button-light" type="button" onClick={() => setEditing(true)}>Enter a new key</button>}<button className="button button-light" type="button" onClick={() => setAsking(true)}>Disconnect</button></div>}
    </div>}
    {asking && connection && <div role="group" aria-label="Disconnect DigiTax">
      <p>Stop sending tax invoices from here? Receipts you already have stay on their invoices.</p>
      <div className="connection-actions"><button type="button" className="button button-light" onClick={() => setAsking(false)}>Keep connected</button>
        <button type="button" className="button button-dark" disabled={busy} onClick={() => void act(async () => { await setIntegrationConnectionStatus(connection.id, 'REVOKED', scope); setAsking(false); return 'DigiTax disconnected'; })}>Disconnect DigiTax</button></div>
    </div>}
    {form && !asking && <form className="form-stack" onSubmit={connect}>
      <label className="field-wrap"><span className="field-label">Your DigiTax key</span><input className="field" type="password" autoComplete="new-password" maxLength={500} required value={key} onChange={event => setKey(event.target.value)}/>
        <small className="muted">In DigiTax, open your business and copy its API key. It is kept encrypted and never shown again.</small></label>
      <div className="connection-actions"><button className="button button-dark" disabled={busy || !key.trim()}>{busy ? 'Checking with DigiTax…' : 'Connect DigiTax'}</button>
        {editing && <button type="button" className="button button-light" disabled={busy} onClick={() => { setEditing(false); setKey(''); setProblem(''); }}>Cancel</button>}</div>
    </form>}
    {problem && <p role="alert">{problem}</p>}
  </section>;
}
