import CustomerConversation from './CustomerConversation';
import CasePaymentEvidence from './CasePaymentEvidence';
import EllieInlineHelper from './EllieInlineHelper';
import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, MapPin, Package, Phone, Mail, CalendarClock, Activity, CircleCheck, Wallet, Receipt, FileText, KeyRound, ShieldCheck } from 'lucide-react';
import { customerSections, type CustomerSectionKey } from '@/lib/customer-sections';
import { Link } from 'react-router-dom';
import { apiGet } from '@/lib/api';
import { updateCustomerGroups } from '@/lib/operational-api';
import toast from 'react-hot-toast';

type CustomerOverview = {
  customer: { id: string; name: string; email?: string | null; phone?: string | null; status: string; created_at: string; external_ref?: string | null; metadata?: Record<string,unknown> };
  sites: Array<{ id: string; name: string; address?: string | null; status: string; created_at: string }>;
  assets: Array<{ id: string; site_id?: string | null; asset_type: string; manufacturer?: string | null; model?: string | null; serial_number?: string | null; status: string; installed_at?: string | null }>;
  situations: Array<{ id: string; title: string; status: string; severity: string; opened_at: string; resolved_at?: string | null }>;
  work: Array<{ id: string; title: string; work_type: string; status: string; priority: string; due_at?: string | null; completed_at?: string | null; created_at: string }>;
  observations: Array<{ id: string; source: string; observation_type: string; observed_at: string; received_at: string; value: Record<string, unknown> }>;
  operations?: Array<{ id: string; source: string; title: string; status: string; occurredAt: string; dueAt?: string | null }>;
  permissions: { customerWrite?: boolean; startWarrantyClaim?: boolean };
  workAreas?: string[];
  businessModels?: string[];
  notes?: Array<{ id: string; at: string; text: string; kind: string }>;
  areas?: {
    received?: Array<{ id: string; at: string; currency: string; amount: number; for: string; source: string; recordId: string }>;
    payments?: { open: Array<{ id: string; description: string; currency: string; left: number; dueAt: string | null; status: string }> };
    paygo?: { accounts: Array<{ id: string; accountNumber: string; status: string; paidUntil: string | null; lastPaymentAt: string | null; currency: string; amountPaid: number; fullPrice: number | null; lastToken: { at: string; deliveryStatus: string } | null }> };
    sales?: { quotes: Array<{ id: string; number: string; status: string; total: number; currency: string }>; invoices: Array<{ id: string; number: string; status: string; total: number; currency: string; dueDate: string | null }> };
  };
};

const money = (currency: string, amount: number) => currency + ' ' + amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (value?: string | null) => value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const tokenWords: Record<string, string> = { SENT: 'sent', CONFIRMED: 'confirmed by the customer', FAILED: 'not delivered' };

const operationLabels: Record<string,string> = {
  CUSTOMER_MANAGEMENT:'Customer follow-up', INSTALLATION:'Installation', WARRANTY:'Warranty',
  FIELD_SERVICE:'Service & repair job', CUSTOMER_SUPPORT:'Customer support', CONTRACT_MANAGEMENT:'Agreement',
};

const jobAreas = new Set(['CUSTOMER_SUPPORT', 'FIELD_SERVICE', 'INSTALLATION', 'WARRANTY']);
const closedJob = new Set(['RESOLVED', 'CLOSED', 'COMPLETED', 'FAILED', 'CANCELLED', 'INSTALLED', 'REJECTED']);
const statusWords = (value: string) => { const words = value.replaceAll('_', ' ').toLowerCase(); return words.charAt(0).toUpperCase() + words.slice(1); };

function date(value?: string | null) {
  if (!value) return 'Not recorded';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 'Not recorded' : parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function CustomerExperience({ customerId, onBack, permissions }: { customerId: string; onBack: () => void; permissions: string[] }) {
  const [data, setData] = useState<CustomerOverview | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [groupsDraft,setGroupsDraft]=useState('');
  const [groupsSaving,setGroupsSaving]=useState(false);
  useEffect(() => {
    let active = true;
    setBusy(true); setError('');
    apiGet<CustomerOverview>(`/resources/customers/${customerId}/overview`)
      .then(result => { if (active) { setData(result); const groups=result.customer.metadata?.customerGroups; setGroupsDraft(Array.isArray(groups)?groups.filter((item):item is string=>typeof item==='string').join(', '):''); } })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Could not load this customer'); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [customerId]);

  const saveGroups=async()=>{if(!data)return;const groups=[...new Set(groupsDraft.split(',').map(value=>value.trim()).filter(Boolean))];setGroupsSaving(true);try{const result=await updateCustomerGroups(customerId,groups);setData(current=>current?{...current,customer:{...current.customer,metadata:result.customer.metadata}}:current);setGroupsDraft(groups.join(', '));toast.success('Customer groups updated.');}catch(reason){toast.error(reason instanceof Error?reason.message:'Could not update customer groups');}finally{setGroupsSaving(false);}};

  const timeline = useMemo(() => {
    if (!data) return [];
    return [
      ...(data.operations ?? []).map(item => ({ id: item.source+':'+item.id, at: item.occurredAt,
        kind: operationLabels[item.source] || 'Customer activity', title: item.title,
        detail: statusWords(item.status),
        href:Object.prototype.hasOwnProperty.call(operationLabels,item.source)?'/workspace/capabilities/'+item.source+'?recordId='+encodeURIComponent(item.id):undefined })),
      // The workspace's own records already appear above and below as the work itself.
      ...data.observations.filter(item => item.source !== 'enerlectra_workspace').map(item => ({ id: item.id, at: item.received_at, kind: 'Update received', title: statusWords(item.observation_type), detail: item.source })),
      ...(data.areas?.received ?? []).map(item => ({ id: item.id, at: item.at, kind: 'Payment received', title: money(item.currency, item.amount), detail: item.for,
        href: '/workspace/capabilities/' + item.source + '?recordId=' + encodeURIComponent(item.recordId) })),
      ...(data.notes ?? []).map(item => ({ id: item.id, at: item.at, kind: item.kind, title: item.text, detail: '' })),
      ...data.situations.map(item => ({ id: item.id, at: item.opened_at, kind: 'Request', title: item.title, detail: statusWords(item.status) })),
      ...data.work.map(item => ({ id: item.id, at: item.created_at, kind: 'Work', title: item.title || statusWords(item.work_type), detail: statusWords(item.status) })),
    ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }, [data]);

  if (busy) return <div className="customer-profile-loading">Loading customer details…</div>;
  if (error || !data) return <section className="panel customer-profile-error"><button className="back-link" onClick={onBack}><ArrowLeft size={15}/> Back to customers</button><p>{error || 'Customer details are unavailable.'}</p></section>;

  const { customer } = data;
  const areas = data.areas ?? {};
  // Open work from every work area, so a case or a booked visit is never missing here.
  const openJobs = (data.operations ?? []).filter(item => jobAreas.has(item.source) && !closedJob.has(item.status));
  const openWork = data.work.filter(item => !['COMPLETED', 'CANCELLED', 'CLOSED'].includes(item.status));
  const sections = customerSections(data.workAreas ?? [], data.businessModels ?? [], {
    paygo: Boolean(areas.paygo), payments: Boolean(areas.payments), sales: Boolean(areas.sales),
    sites: data.sites.length, assets: data.assets.length, work: openJobs.length + data.work.length,
  });
  const sectionTitles: Record<CustomerSectionKey, string> = { paygo: 'Pay-as-you-go accounts', payments: 'Payment follow-ups', sales: 'Quotes and invoices', sites: 'Sites', equipment: 'Equipment', work: 'Requests and jobs' };
  const head = (key: CustomerSectionKey, count: number) => <div className="panel-head"><h2>{sectionTitles[key]}</h2><span className="count-pill">{count}</span></div>;
  const sectionBody = (key: CustomerSectionKey) => {
    if (key === 'paygo') { const accounts = areas.paygo?.accounts ?? []; return <>{head(key, accounts.length)}
      {accounts.length ? accounts.map(account => <Link className="customer-asset-row" key={account.id} to={'/workspace/capabilities/PAYGO?recordId=' + encodeURIComponent(account.id)}><KeyRound size={16}/><span>
        <b>Account {account.accountNumber} · {statusWords(account.status)}</b>
        <small>{account.paidUntil ? 'Paid until ' + day(account.paidUntil) : 'No paid days yet'}{account.lastPaymentAt ? ' · last payment ' + day(account.lastPaymentAt) : ''}</small>
        <small>{account.lastToken ? 'Last token ' + (tokenWords[account.lastToken.deliveryStatus] ?? 'recorded') + ' ' + day(account.lastToken.at) : 'No token recorded yet'}{account.fullPrice ? ' · ' + money(account.currency, account.amountPaid) + ' of ' + money(account.currency, account.fullPrice) + ' paid' : ''}</small>
      </span></Link>) : <div className="empty-state compact">No pay-as-you-go account for this customer.</div>}</>; }
    if (key === 'payments') { const open = areas.payments?.open ?? []; const total = open.reduce((sum, row) => sum + row.left, 0); return <>{head(key, open.length)}
      {open.length ? <><p className="customer-section-total">{money(open[0].currency, total)} still to pay</p>{open.map(row => <Link className="customer-asset-row" key={row.id} to={'/workspace/capabilities/COLLECTIONS?recordId=' + encodeURIComponent(row.id)}><Wallet size={16}/><span><b>{row.description}</b><small>{money(row.currency, row.left)} left{row.dueAt ? ' · due ' + day(row.dueAt) : ''}</small></span></Link>)}</> : <div className="empty-state compact">Nothing owed right now.</div>}</>; }
    if (key === 'sales') { const quotes = areas.sales?.quotes ?? []; const invoices = areas.sales?.invoices ?? []; return <>{head(key, quotes.length + invoices.length)}
      {quotes.length + invoices.length ? <>{quotes.map(row => <Link className="customer-asset-row" key={row.id} to="/workspace/capabilities/SALES"><FileText size={16}/><span><b>Quote {row.number}</b><small>{row.status.toLowerCase()} · {money(row.currency, row.total)}</small></span></Link>)}
        {invoices.map(row => <Link className="customer-asset-row" key={row.id} to="/workspace/capabilities/SALES"><Receipt size={16}/><span><b>Invoice {row.number}</b><small>{money(row.currency, row.total)}{row.dueDate ? ' · due ' + day(row.dueDate) : ''}</small></span></Link>)}</> : <div className="empty-state compact">No open quotes or invoices.</div>}</>; }
    if (key === 'sites') return <>{head(key, data.sites.length)}
      {data.sites.length ? data.sites.map(site => <Link className="customer-asset-row" to={'/workspace/capabilities/SITE_MANAGEMENT?siteId='+encodeURIComponent(site.id)} key={site.id}><MapPin size={16}/><span><b>{site.name}</b><small>{site.address || statusWords(site.status)}</small></span></Link>) : <div className="empty-state compact">No sites linked to this customer.</div>}</>;
    if (key === 'equipment') return <>{head(key, data.assets.length)}
      {data.assets.length ? data.assets.map(asset => { const name = [asset.manufacturer,asset.model,asset.asset_type].filter(Boolean).join(' ');
        return <div className="customer-equipment" key={asset.id}>
          <Link className="customer-asset-row" to={'/workspace/capabilities/SITE_MANAGEMENT?assetId='+encodeURIComponent(asset.id)}><Package size={16}/><span><b>{name}</b><small>{[asset.serial_number ? 'Serial ' + asset.serial_number : '', asset.installed_at ? 'installed ' + day(asset.installed_at) : ''].filter(Boolean).join(' · ') || asset.status.toLowerCase()}</small></span></Link>
          {data.permissions?.startWarrantyClaim && <Link className="customer-equipment-action" to={'/workspace/capabilities/WARRANTY?' + new URLSearchParams({ start: '1', customerId: customer.id, assetId: asset.id, ...(asset.site_id ? { siteId: asset.site_id } : {}), title: 'Warranty claim: ' + name }).toString()}><ShieldCheck size={15} aria-hidden="true"/> Start a warranty claim</Link>}
        </div>; }) : <div className="empty-state compact">No equipment linked to this customer.</div>}</>;
    return <>{head(key, openJobs.length + openWork.length)}
      {openJobs.map(job => <Link className="customer-asset-row" key={job.source + job.id} to={'/workspace/capabilities/' + job.source + '?recordId=' + encodeURIComponent(job.id)}><Activity size={16}/><span><b>{job.title}</b><small>{operationLabels[job.source]} · {statusWords(job.status)}{job.dueAt ? ' · due ' + day(job.dueAt) : ''}</small></span></Link>)}
      {openWork.slice(0,8).map(work => <div className="customer-asset-row" key={work.id}><CircleCheck size={16}/><span><b>{work.title || statusWords(work.work_type)}</b><small>{statusWords(work.status)} · {statusWords(work.priority)}</small></span></div>)}
      {!openJobs.length && !openWork.length && <div className="empty-state compact">No open requests or jobs for this customer.</div>}</>;
  };
  return <div className="customer-profile">
    <button className="back-link" onClick={onBack}><ArrowLeft size={15}/> All customers</button>
    <header className="customer-profile-header">
      <div><h1>{customer.name}</h1><span className="customer-status">{customer.status === 'ACTIVE' ? 'Active customer' : customer.status.charAt(0) + customer.status.slice(1).toLowerCase().replaceAll('_', ' ')}</span></div>
    </header>
    <div className="customer-contact-strip">
      {customer.phone && <a href={`tel:${customer.phone}`}><Phone size={15}/>{customer.phone}</a>}
      {customer.email && <a href={`mailto:${customer.email}`}><Mail size={15}/>{customer.email}</a>}
      <span><CalendarClock size={15}/> Customer since {date(customer.created_at)}</span>
    </div>
    {/* Direct actions keep customer work one tap away on phone and desktop. */}
    <div className="button-row customer-message-link flex flex-wrap gap-2">
      {(data.workAreas ?? []).includes('SALES') && <Link className="button button-dark" to={'/workspace/capabilities/SALES?' + new URLSearchParams({ start: '1', customerId: customer.id, ...(data.sites[0] ? { siteId: data.sites[0].id } : {}) }).toString()}><FileText size={15} aria-hidden="true"/> New quote</Link>}
      {(data.workAreas ?? []).includes('CUSTOMER_SUPPORT') && <Link className="button button-light" to={'/workspace/capabilities/CUSTOMER_SUPPORT?' + new URLSearchParams({ start: '1', customerId: customer.id, title: 'Support for ' + customer.name }).toString()}><Activity size={15} aria-hidden="true"/> Open support case</Link>}
      {(data.workAreas ?? []).includes('FIELD_SERVICE') && <Link className="button button-light" to={'/workspace/capabilities/FIELD_SERVICE?' + new URLSearchParams({ start: '1', customerId: customer.id, ...(data.sites[0] ? { siteId: data.sites[0].id } : {}), title: 'Service job for ' + customer.name }).toString()}><MapPin size={15} aria-hidden="true"/> Book service / repair</Link>}
    </div>
    <CustomerConversation customerId={customer.id} permissions={permissions}/>
    {(() => {
      const openPayments = areas.payments?.open ?? [];
      const owed = openPayments.reduce((sum, row) => sum + row.left, 0);
      const openQuotes = (areas.sales?.quotes ?? []).filter(q => ['DRAFT', 'SENT'].includes(q.status));
      const summary = owed > 0
        ? `${money(openPayments[0].currency, owed)} is still to collect across ${openPayments.length} ${openPayments.length === 1 ? 'balance' : 'balances'}. Send a polite check-in or open payment follow-up.`
        : openQuotes.length > 0
          ? `${openQuotes.length} open ${openQuotes.length === 1 ? 'quote is' : 'quotes are'} waiting for a decision. Follow up to close the sale.`
          : data.assets.length === 0 && (areas.sales?.quotes ?? []).length === 0
            ? 'No quotes or equipment recorded yet. Write a solar quote or log a site visit next.'
            : `${data.sites.length} ${data.sites.length === 1 ? 'site' : 'sites'} and ${data.assets.length} equipment records linked. Everything looks up to date.`;
      const draftText = owed > 0
        ? `Hi ${customer.name}, just a friendly reminder from our team that ${money(openPayments[0].currency, owed)} is still open on your account. Please reply here if you have already paid via mobile money or need payment details.`
        : openQuotes.length > 0
          ? `Hi ${customer.name}, checking in on your solar quote (${openQuotes[0].number} for ${money(openQuotes[0].currency, openQuotes[0].total)}). Let us know if you have any questions or would like us to schedule installation.`
          : `Hi ${customer.name}, thanks for reaching out! We have your details saved. Could you share your location or monthly electricity usage so we can prepare a solar quote?`;
      return (
        <EllieInlineHelper
          title={owed > 0 ? 'Payment follow-up ready' : openQuotes.length > 0 ? 'Quote follow-up ready' : 'Next step for this customer'}
          summary={summary}
          draftLabel="WhatsApp / SMS draft"
          draftText={draftText}
          askPrompt={`Summarise the next useful step for customer ${customer.name}`}
        />
      );
    })()}
    <div className="customer-profile-grid">
      <div className="customer-profile-stack">
        {sections.map(key => <section className="panel" key={key} aria-label={sectionTitles[key]}>{sectionBody(key)}</section>)}
      </div>
      <CasePaymentEvidence key={customerId} caseId={customerId} source="customer"/>
      <section className="panel"><div className="panel-head"><div><h2>Recent activity</h2></div><span className="count-pill">{timeline.length}</span></div>
        {timeline.length ? <div className="customer-timeline">{timeline.map(item => <article className="customer-timeline-item" key={item.id}><span className="timeline-dot"><Activity size={14}/></span><div><small>{item.kind} · {date(item.at)}</small>{'href' in item&&item.href?<Link to={item.href}><b>{item.title}</b></Link>:<b>{item.title}</b>}<span>{item.detail}</span></div></article>)}</div> : <div className="empty-state">There is no recorded activity for this customer yet.</div>}
      </section>
    </div>
    {data.permissions?.customerWrite&&<details className="panel customer-groups"><summary>Groups</summary><div className="form-stack"><p className="muted">Use groups to find customers for follow-up work.</p><label className="field-wrap"><span className="field-label">Groups (comma separated)</span><input className="field" value={groupsDraft} onChange={event=>setGroupsDraft(event.target.value)} placeholder="Active, Priority" maxLength={500}/></label><button className="button button-light" type="button" disabled={groupsSaving} onClick={()=>void saveGroups()}>{groupsSaving?'Saving…':'Save groups'}</button></div></details>}
  </div>;
}
