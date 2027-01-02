import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { apiGet, apiPost, getActiveOrganizationId } from '@/lib/api';
import toast from 'react-hot-toast';
import { defaultPersonalPreferences, formatUserDateTime, readPersonalPreferences } from '@/lib/personal-preferences';
import { formatVisitTime } from '@/lib/visit-time';
import './OrganizationApprovalsSettings.css';

type Approval = {
 id: string; title: string; reason: string; expiresAt: string | null; createdAt: string;
 canApprove: boolean; canReject: boolean; blockedReason: string | null;
 customerDetails?: { name?: unknown; email?: unknown; phone?: unknown; externalRef?: unknown };
 orderDetails?: { supplierName: string; productName: string; quantity: number; unitCost: number; currency: string };
 visitDetails?: { sourceTitle: string; customerName: string | null; siteName: string; technicianName: string; scheduledStart: string; scheduledEnd: string };
 expectedActionTarget?: Record<string, unknown>;
 supportDetails?: { caseId: string; expectedCustomerId: string; evidence: { kind: string; id: string } };
 run: { objective: string } | null;
};
function readableError(error: unknown): string {
 const message = error instanceof Error ? error.message + ' ' + ((error as { code?: string }).code ?? '') : '';
 if (message.includes('NATIVE_VISIT_') && error instanceof Error) return error.message;
 if (message.includes('TARGET_CHANGED')) return 'The request details changed. Refresh and review them again.';
 if (message.includes('MISSING_PERMISSION') || message.includes('PERMISSION_REQUIRED')) return 'Your access has changed. Ask an administrator to review your permissions.';
 if (message.includes('SEPARATION_OF_DUTIES')) return 'Another authorised colleague must review this request.';
 if (message.includes('expired')) return 'Your session has expired. Sign in again.';
 return 'We could not confirm this request. Refresh to check its current state before trying again.';
}
export default function OrganizationApprovalsSettings({ organizationId }: { organizationId: string }) {
 const [datePreferences, setDatePreferences] = useState(defaultPersonalPreferences());
 const [items, setItems] = useState<Approval[]>([]);
 const [busy, setBusy] = useState(true);
 const [saving, setSaving] = useState('');
 const [error, setError] = useState('');
 const [reasons, setReasons] = useState<Record<string, string>>({});
 const [reviewed, setReviewed] = useState<Record<string, boolean>>({});
 const version = useRef(0);
 const mounted = useRef(true);
 const current = useCallback(() => mounted.current && getActiveOrganizationId() === organizationId, [organizationId]);
 useEffect(() => {
  mounted.current = true;
  void supabase.auth.getUser().then(({ data }) => { if (current()) setDatePreferences(readPersonalPreferences(data.user?.user_metadata)); });
  return () => { mounted.current = false; version.current++; };
 }, [current]);
 const load = useCallback(async () => {
  const requestVersion = ++version.current;
  if (!current()) return;
  setBusy(true); setError(''); setItems([]); setReviewed({}); setReasons({});
  try {
   const result = await apiGet<{ organizationId: string; approvals: Approval[] }>('/agent-approvals');
   if (!current() || requestVersion !== version.current) return;
   if (result.organizationId !== organizationId) throw new Error('Organisation changed');
   setItems(result.approvals);
  } catch (failure) {
   if (current() && requestVersion === version.current) setError(readableError(failure));
  } finally { if (current() && requestVersion === version.current) setBusy(false); }
 }, [current, organizationId]);
 useEffect(() => { void load(); }, [load]);
 const decide = async (item: Approval, decision: 'APPROVED' | 'REJECTED') => {
  if (!current() || saving || busy || (decision === 'APPROVED' && (!item.canApprove || !reviewed[item.id])) || (decision === 'REJECTED' && !item.canReject)) return;
  const reason = (reasons[item.id] || '').trim();
  if (decision === 'REJECTED' && !reason) { toast.error('Enter a reason before declining this request.'); return; }
  setSaving(item.id); setError('');
  try {
   const result = await apiPost<{ organizationId: string; approval: { status: string } }>('/agent-approvals/' + encodeURIComponent(item.id) + '/decision', {
    decision, reason: reason || undefined,
    ...(decision === 'APPROVED' && item.expectedActionTarget ? { expectedActionTarget: item.expectedActionTarget } : {}),
   });
   if (!current()) return;
   if (result.organizationId !== organizationId || result.approval.status !== decision) throw new Error('Request changed');
   toast.success(decision === 'APPROVED' ? 'Approved. Ellie can now continue.' : 'Request declined.');
   await load();
  } catch (failure) {
   if (current()) { setItems([]); setReviewed({}); setError(readableError(failure)); }
  } finally { if (current()) setSaving(''); }
 };
 return <section className="panel settings-single-column approval-queue" aria-busy={busy}>
  <p className="muted">Check what Ellie is asking to do, then approve or decline. Your decision allows the work to continue; it does not confirm that the work is complete.</p>
  <div className="panel-head"><h3>Awaiting your review</h3><button type="button" className="button button-light" onClick={() => void load()} disabled={busy || !!saving}>Refresh</button></div>
  {error ? <p role="alert" className="approval-queue-error">{error}</p> : busy ? <p role="status">Loading requests…</p> : items.length === 0 ? <p className="muted">There are no requests awaiting a decision for this organisation.</p> : items.map(item => <article className="panel approval-request" key={item.id} aria-labelledby={'approval-' + item.id}>
   <div className="panel-head"><h3 id={'approval-' + item.id}>{item.title}</h3><small className="muted">Requested {formatUserDateTime(item.createdAt, datePreferences)}</small></div>
   <p>{item.reason}</p>
   {item.customerDetails ? <dl className="approval-customer-details">{([
    ['name', 'Customer name'], ['email', 'Email'], ['phone', 'Phone'], ['externalRef', 'Business reference'],
   ] as const).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{typeof item.customerDetails?.[key] === 'string' && item.customerDetails[key] ? String(item.customerDetails[key]) : 'Not provided'}</dd></div>)}</dl> : !item.expectedActionTarget && item.title !== 'Create customer' ? <p className="muted">{item.run?.objective}</p> : null}
   {item.orderDetails && <dl className="approval-customer-details">
    <div><dt>Supplier</dt><dd>{item.orderDetails.supplierName}</dd></div>
    <div><dt>Product</dt><dd>{item.orderDetails.productName}</dd></div>
    <div><dt>Quantity</dt><dd>{item.orderDetails.quantity}</dd></div>
    <div><dt>Cost</dt><dd>{item.orderDetails.currency} {item.orderDetails.unitCost.toLocaleString('en-GB')} each, {item.orderDetails.currency} {(item.orderDetails.unitCost * item.orderDetails.quantity).toLocaleString('en-GB', { maximumFractionDigits: 2 })} in all</dd></div>
   </dl>}
   {item.visitDetails && <dl className="approval-customer-details">
    <div><dt>Job</dt><dd>{item.visitDetails.sourceTitle}</dd></div>
    {item.visitDetails.customerName && <div><dt>Customer</dt><dd>{item.visitDetails.customerName}</dd></div>}
    <div><dt>Place</dt><dd>{item.visitDetails.siteName}</dd></div>
    <div><dt>Technician</dt><dd>{item.visitDetails.technicianName}</dd></div>
    <div><dt>When</dt><dd>{formatVisitTime(item.visitDetails.scheduledStart, item.visitDetails.scheduledEnd)}</dd></div>
   </dl>}
   {item.supportDetails && <dl className="approval-customer-details">
    <div><dt>Support case</dt><dd><a href={'/workspace/capabilities/CUSTOMER_SUPPORT?recordId=' + encodeURIComponent(item.supportDetails.caseId)}>{item.supportDetails.caseId}</a></dd></div>
    <div><dt>Expected customer</dt><dd>{item.supportDetails.expectedCustomerId}</dd></div>
    <div><dt>Evidence reference</dt><dd>{item.supportDetails.evidence.kind} · {item.supportDetails.evidence.id}</dd></div>
   </dl>}
   {item.expiresAt && <p className="muted">Decide by {formatUserDateTime(item.expiresAt, datePreferences)}</p>}
   {item.blockedReason && <p className="muted">{item.blockedReason}</p>}
   {(item.canApprove || item.canReject) && <>
    {item.canApprove && <label className="approval-confirm"><input type="checkbox" checked={!!reviewed[item.id]} disabled={!!saving} onChange={event => setReviewed(value => ({ ...value, [item.id]: event.target.checked }))} /><span>I have reviewed this request{item.customerDetails ? ' and the customer details above' : ''}.</span></label>}
    <label className="field-wrap"><span className="field-label">Reason <small>(required to decline)</small></span><textarea className="field" rows={2} maxLength={2000} value={reasons[item.id] || ''} disabled={!!saving} onChange={event => setReasons(value => ({ ...value, [item.id]: event.target.value }))} /></label>
    <div className="button-row"><button type="button" className="button button-dark" disabled={!!saving || !item.canApprove || !reviewed[item.id]} onClick={() => void decide(item, 'APPROVED')}>{saving === item.id ? 'Saving…' : 'Approve request'}</button><button type="button" className="button button-light" disabled={!!saving || !item.canReject || !(reasons[item.id] || '').trim()} onClick={() => void decide(item, 'REJECTED')}>Decline request</button></div>
   </>}
  </article>)}
 </section>;
}
