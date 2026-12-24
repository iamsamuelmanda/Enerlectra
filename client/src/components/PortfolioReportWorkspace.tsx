import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { Archive, Download, Pencil, Pause, Play, RefreshCw, RotateCcw, Save, X } from 'lucide-react';
import {
  createNativeCapabilityRecord,
  editNativeCapabilityRecord,
  getPortfolioReportSummary,
  listNativeCapabilityRecords,
  runSavedPortfolioReport,
  transitionNativeCapabilityRecord,
  type NativeCapabilityRecord,
  type PortfolioReportFilters,
  type PortfolioReportSnapshot,
  type PortfolioReportSummary,
  type PortfolioSummaryMetric,
} from '@/lib/operational-api';

type Props = { permissions: string[] };
type ReportResult = { title: string; generatedAt: string; metrics: PortfolioSummaryMetric[]; filters: PortfolioReportFilters; dimensions:string[]; previous:PortfolioReportSnapshot|null };
const recommendedMetricKeys = ['customers', 'sites', 'assets', 'open_work', 'overdue_work', 'open_monitoring_alerts'];

function csvCell(value: string | number) {
  return '"' + String(value).replaceAll('"', '""') + '"';
}

function reportComparisonRows(metrics:PortfolioSummaryMetric[],previous:PortfolioReportSnapshot|null){
  return metrics.flatMap(metric=>{
    const oldMetric=previous?.metrics.find(item=>item.key===metric.key);
    const currentValue=metric.available?metric.value:null,previousValue=oldMetric?.available?oldMetric.value:null;
    const rows=[{key:metric.key,label:metric.label,previous:previousValue,current:currentValue,change:currentValue!==null&&previousValue!==null?currentValue-previousValue:null}];
    for(const group of metric.breakdown||[]){const old=oldMetric?.breakdown?.find(item=>item.key===group.key)?.value??null;rows.push({key:metric.key+':'+group.key,label:metric.label+' · '+group.label,previous:old,current:group.value,change:old===null?null:group.value-old});}
    return rows;
  });
}

export default function PortfolioReportWorkspace({ permissions }: Props) {
  const canCreate = permissions.includes('organization.manage');
  const [summary, setSummary] = useState<PortfolioReportSummary | null>(null);
  const [reports, setReports] = useState<NativeCapabilityRecord[]>([]);
  const [reportName, setReportName] = useState('');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([]);
  const [groupByStatus, setGroupByStatus] = useState(false);
  const [result, setResult] = useState<ReportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingReport, setEditingReport] = useState<NativeCapabilityRecord | null>(null);
  const [lifecycleReport, setLifecycleReport] = useState<NativeCapabilityRecord | null>(null);
  const [lifecycleStatus, setLifecycleStatus] = useState('');
  const [lifecycleOutcome, setLifecycleOutcome] = useState('');
  const [lifecycleEvidence, setLifecycleEvidence] = useState('');
  const availableMetrics = useMemo(() => summary?.metrics.filter(metric => metric.available) ?? [], [summary]);

  const load = useCallback(async () => {
    setBusy(true);
    const [summaryResult, reportResult] = await Promise.allSettled([
      getPortfolioReportSummary(),
      listNativeCapabilityRecords('PORTFOLIO_REPORTING'),
    ]);
    if (summaryResult.status === 'fulfilled') {
      setSummary(summaryResult.value);
      setSelectedMetrics(current => current.length ? current.filter(key => summaryResult.value.metrics.some(metric => metric.key === key && metric.available)) : summaryResult.value.metrics.filter(metric => metric.available && recommendedMetricKeys.includes(metric.key)).map(metric => metric.key));
    } else {
      toast.error(summaryResult.reason instanceof Error ? summaryResult.reason.message : 'Could not refresh business figures');
    }
    if (reportResult.status === 'fulfilled') setReports(reportResult.value.records || []);
    else toast.error(reportResult.reason instanceof Error ? reportResult.reason.message : 'Could not load saved reports');
    setBusy(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const toggleMetric = (key: string) => setSelectedMetrics(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key]);

  const saveReport = async (event: FormEvent) => {
    event.preventDefault();
    const title = reportName.trim();
    if (!canCreate || !title || !selectedMetrics.length) return;
    setSaving(true);
    try {
      const definition = {
        title,
        metrics: selectedMetrics,
        dimensions: groupByStatus ? ['status'] : [],
        filters: { ...(createdFrom ? { createdFrom } : {}), ...(createdTo ? { createdTo } : {}) },
      };
      if (editingReport) {
        await editNativeCapabilityRecord('PORTFOLIO_REPORTING', editingReport.id, {...definition, expectedUpdatedAt:typeof editingReport.updated_at==='string'?editingReport.updated_at:undefined});
        toast.success('Report changes saved. Earlier runs remain in its history.');
      } else {
        await createNativeCapabilityRecord('PORTFOLIO_REPORTING', { ...definition, reportKey: 'portfolio_' + crypto.randomUUID() });
        toast.success('Report saved. It will use the latest workspace figures each time you run it.');
      }
      setEditingReport(null);
      setReportName('');
      setCreatedFrom(''); setCreatedTo(''); setGroupByStatus(false);
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save report');
    } finally {
      setSaving(false);
    }
  };

  const editReport = (report: NativeCapabilityRecord) => {
    const filters = report.filters && typeof report.filters === 'object' ? report.filters as PortfolioReportFilters : {};
    setEditingReport(report);
    setReportName(report.title);
    setCreatedFrom(filters.createdFrom || '');
    setCreatedTo(filters.createdTo || '');
    setSelectedMetrics(Array.isArray(report.metrics) ? report.metrics as string[] : []);
    setGroupByStatus(Array.isArray(report.dimensions) && (report.dimensions as string[]).includes('status'));
    document.getElementById('portfolio-report-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const cancelEdit = () => { setEditingReport(null); setReportName(''); setCreatedFrom(''); setCreatedTo(''); setGroupByStatus(false); };

  const runReport = async (report: NativeCapabilityRecord) => {
    setBusy(true);
    try {
      const current = await runSavedPortfolioReport(report.id);
      setResult({ title: current.title, generatedAt: current.generatedAt, metrics: current.metrics, filters:current.filters, dimensions:current.dimensions||[], previous:current.previous });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not run report');
    } finally {
      setBusy(false);
    }
  };

  const saveLifecycleChange = async (event: FormEvent) => {
    event.preventDefault();
    if (!lifecycleReport || !lifecycleStatus || !lifecycleOutcome.trim() || !lifecycleEvidence.trim()) return;
    setSaving(true);
    try {
      await transitionNativeCapabilityRecord('PORTFOLIO_REPORTING', lifecycleReport.id, {
        status: lifecycleStatus,
        outcome: lifecycleOutcome.trim(),
        evidence: [{ type: 'REPORT_ADMINISTRATION', reference: lifecycleEvidence.trim() }],
      });
      toast.success(lifecycleStatus === 'ARCHIVED' ? 'Report archived.' : lifecycleStatus === 'PAUSED' ? 'Report paused.' : 'Report resumed.');
      setLifecycleReport(null); setLifecycleStatus(''); setLifecycleOutcome(''); setLifecycleEvidence('');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update report');
    } finally {
      setSaving(false);
    }
  };

  const beginLifecycleChange = (report: NativeCapabilityRecord, status: string) => {
    setLifecycleReport(report); setLifecycleStatus(status); setLifecycleOutcome(''); setLifecycleEvidence('');
  };

  const downloadReport = () => {
    if (!result) return;
    const lines = [
      ['Report', result.title],
      ['Generated', new Date(result.generatedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})],
      ['Created from', result.filters.createdFrom || 'Any date'],
      ['Created through', result.filters.createdTo || 'Any date'],
      [],
      ['Measure', 'Previous run', 'Current run', 'Change'],
      ...result.metrics.flatMap(metric=>{const previous=result.previous?.metrics.find(item=>item.key===metric.key);const currentValue=metric.available&&metric.value!==null?metric.value:'Access unavailable';const previousValue=previous?.available&&previous.value!==null?previous.value:'—';const change=typeof currentValue==='number'&&typeof previousValue==='number'?currentValue-previousValue:'—';const rows:[[string,string|number,string|number,string|number]]|Array<[string,string|number,string|number,string|number]>=[[metric.label,previousValue,currentValue,change]];for(const group of metric.breakdown||[]){const old=previous?.breakdown?.find(item=>item.key===group.key)?.value;rows.push([`  ${metric.label} · ${group.label}`,old??'—',group.value,typeof old==='number'?group.value-old:'—']);}return rows;}),
    ];
    const csv = lines.map(row => row.map(value => csvCell(value ?? '')).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = result.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.csv';
    link.click();
    URL.revokeObjectURL(url);
  };

  return <div className="portfolio-report-workspace">
    <section className="native-capability-summary portfolio" aria-label="Current business figures">
      {(summary?.metrics.filter(metric => metric.available).slice(0, 6) ?? []).map(metric => <article key={metric.key}><span>{metric.label}</span><b>{metric.value ?? '—'}</b></article>)}
      {!summary && <article><span>Business figures</span><b>{busy ? 'Loading…' : 'Unavailable'}</b></article>}
    </section>
    <section className="native-capability-section">
      <header><div><div className="eyebrow">LIVE BUSINESS FIGURES</div><h2>Build a report</h2></div><button className="button button-light" type="button" onClick={() => void load()} disabled={busy}><RefreshCw size={14}/> Refresh figures</button></header>
      <p className="muted">Choose the measures you need. Each report uses the latest saved records you are allowed to see.</p>
      {canCreate ? <form id="portfolio-report-form" className="portfolio-report-form" onSubmit={saveReport}>
        {editingReport && <div className="notice">Editing {editingReport.title}. Previous report runs remain available in its history.</div>}
        <label className="field-wrap"><span className="field-label">Report name</span><input className="field" value={reportName} onChange={event => setReportName(event.target.value)} maxLength={250} placeholder="e.g. Monthly operations overview" required/></label>
        <div className="two-fields"><label className="field-wrap"><span className="field-label">Created from (optional)</span><input className="field" type="date" value={createdFrom} max={createdTo||undefined} onChange={event=>setCreatedFrom(event.target.value)}/></label><label className="field-wrap"><span className="field-label">Created through (optional)</span><input className="field" type="date" value={createdTo} min={createdFrom||undefined} onChange={event=>setCreatedTo(event.target.value)}/></label></div>
        <fieldset className="portfolio-report-measures"><legend>Include in this report</legend>
          {availableMetrics.map(metric => <label key={metric.key}><input type="checkbox" checked={selectedMetrics.includes(metric.key)} onChange={() => toggleMetric(metric.key)}/><span>{metric.label}</span></label>)}
          {!availableMetrics.length && <p className="muted">No business figures are available for your current setup and access.</p>}
        </fieldset>
        <fieldset className="portfolio-report-measures"><legend>Show results by</legend><label><input type="checkbox" checked={groupByStatus} onChange={event=>setGroupByStatus(event.target.checked)}/><span>Record status</span></label><p className="muted">Adds a count for each status alongside every selected total.</p></fieldset>
        <div className="button-row"><button className="button button-dark" disabled={saving || busy || !reportName.trim() || !selectedMetrics.length}><Save size={15}/>{saving ? 'Saving report…' : editingReport ? 'Save changes' : 'Save report'}</button>{editingReport&&<button className="button button-light" type="button" onClick={cancelEdit}><X size={14}/> Cancel</button>}</div>
      </form> : <div className="notice">Only an organisation manager can save or change report layouts. You can still run reports already shared with you.</div>}
    </section>
    <section className="native-capability-section">
      <header><div><div className="eyebrow">SAVED REPORTS</div><h2>Your reports</h2></div><span className="muted">{reports.length} saved</span></header>
      {reports.length ? <div className="native-work-list">{reports.map(report => <article key={report.id}>
        <div className="native-work-main"><b>{report.title}</b><small>Uses the latest available business figures when run.</small></div>
        {canCreate&&report.status!=='ARCHIVED'&&<button className="button button-light" type="button" disabled={busy} onClick={() => editReport(report)}><Pencil size={14}/> Edit</button>}
        <button className="button button-light" type="button" disabled={busy||report.status!=='ACTIVE'} onClick={() => void runReport(report)}><Play size={14}/> {report.status==='ACTIVE'?'Run report':report.status==='PAUSED'?'Paused':'Archived'}</button>
        {canCreate&&report.status==='ACTIVE'&&<button className="button button-light" type="button" disabled={busy||saving} onClick={()=>beginLifecycleChange(report,'PAUSED')}><Pause size={14}/> Pause</button>}
        {canCreate&&report.status==='PAUSED'&&<button className="button button-light" type="button" disabled={busy||saving} onClick={()=>beginLifecycleChange(report,'ACTIVE')}><RotateCcw size={14}/> Resume</button>}
        {canCreate&&['ACTIVE','PAUSED'].includes(report.status)&&<button className="button button-light" type="button" disabled={busy||saving} onClick={()=>beginLifecycleChange(report,'ARCHIVED')}><Archive size={14}/> Archive</button>}
        {lifecycleReport?.id===report.id&&<form className="portfolio-report-form" onSubmit={saveLifecycleChange}>
          <p className="muted">{lifecycleStatus==='PAUSED'?'Pausing stops this report from being run until it is resumed.':lifecycleStatus==='ACTIVE'?'Resuming makes this report available to run again.':'Archiving permanently closes this report while preserving its history.'}</p>
          <label className="field-wrap"><span className="field-label">Reason</span><input className="field" value={lifecycleOutcome} onChange={event=>setLifecycleOutcome(event.target.value)} maxLength={1000} required/></label>
          <label className="field-wrap"><span className="field-label">Evidence or reference</span><input className="field" value={lifecycleEvidence} onChange={event=>setLifecycleEvidence(event.target.value)} maxLength={500} placeholder="e.g. review note or approval reference" required/></label>
          <div className="button-row"><button className="button button-dark" disabled={saving||!lifecycleOutcome.trim()||!lifecycleEvidence.trim()}>{saving?'Saving…':lifecycleStatus==='PAUSED'?'Pause report':lifecycleStatus==='ACTIVE'?'Resume report':'Archive report'}</button><button className="button button-light" type="button" onClick={()=>{setLifecycleReport(null);setLifecycleStatus('');}}><X size={14}/> Cancel</button></div>
        </form>}
      </article>)}</div> : <p className="muted">No saved reports yet. Choose measures above and save the first report.</p>}
    </section>
    {result && <section className="native-capability-section" aria-live="polite">
      <header><div><div className="eyebrow">REPORT RESULTS</div><h2>{result.title}</h2><p className="muted">Records created {result.filters.createdFrom||'at any time'} through {result.filters.createdTo||'today'} · run {new Date(result.generatedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</p></div><button className="button button-light" type="button" onClick={downloadReport}><Download size={14}/> Download CSV</button></header>
      {result.metrics.length ? <div className="portfolio-report-results">{result.metrics.map(metric => <article key={metric.key}><span>{metric.label}</span><b>{metric.available && metric.value !== null ? metric.value : 'Access unavailable'}</b>{metric.breakdown&&<ul className="portfolio-report-breakdown">{metric.breakdown.filter(item=>item.value>0).map(item=><li key={item.key}><span>{item.label}</span><b>{item.value}</b></li>)}</ul>}</article>)}</div> : <p className="muted">This report has no saved measures. Save another report with at least one measure.</p>}
      {result.previous&&<div className="form-stack"><h3>Compared with {new Date(result.previous.generatedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</h3><div className="portfolio-report-comparison"><table><thead><tr><th>Measure</th><th>Previous</th><th>Current</th><th>Change</th></tr></thead><tbody>{reportComparisonRows(result.metrics,result.previous).map(row=><tr key={row.key}><th scope="row">{row.label}</th><td>{row.previous??'—'}</td><td>{row.current??'—'}</td><td>{row.change!==null?`${row.change>0?'+':''}${row.change}`:'—'}</td></tr>)}</tbody></table></div></div>}
    </section>}
    <p className="muted portfolio-report-timestamp">Figures are exact counts from records your team can access, generated {summary ? new Date(summary.generatedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : 'after refresh'}. You can compare saved runs and download the results as a CSV file.</p>
  </div>;
}
