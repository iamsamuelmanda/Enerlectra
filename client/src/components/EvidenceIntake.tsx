import { useEffect, useRef, useState } from 'react';
import { FileText, Image as ImageIcon, UploadCloud, RefreshCw, Download, AlertCircle, CheckCircle2, X, Check, Search, FileSearch, Paperclip } from 'lucide-react';
import { apiGet, apiPost } from '@/lib/api';
import { supabase } from '@/lib/supabase';

type EvidenceDocument = {
  id:string; original_filename:string; mime_type:string; byte_size:number; sha256:string|null;
  status:string; classification:string; uploaded_at:string|null; created_at:string;
};
type EvidenceCandidate = {
  id:string; candidate_type:string; field_key:string|null; field_value:unknown;
  source_locator:Record<string,unknown>; confidence:number|null; review_status:string; reviewed_at:string|null;
};
type EvidenceExtraction = {
  id:string; extraction_version:number; parser_key:string; parser_version:string; status:string;
  extracted_text:string; extraction_metadata:Record<string,unknown>; page_count:number|null; error_code:string|null;
};
type ReviewResponse = { extraction:EvidenceExtraction|null; candidates:EvidenceCandidate[] };
type ListResponse = { documents:EvidenceDocument[]; organizationId:string };
const ACCEPT = '.pdf,.jpg,.jpeg,.png,.csv,.xlsx';
const MAX_BYTES = 20 * 1024 * 1024;

export default function EvidenceIntake({ embedded = false, compact = false }: { embedded?: boolean; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [documents,setDocuments] = useState<EvidenceDocument[]>([]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [uploadLabel,setUploadLabel] = useState('');
  const [dragging,setDragging] = useState(false);
  const [selected,setSelected] = useState<EvidenceDocument|null>(null);
  const [extraction,setExtraction] = useState<EvidenceExtraction|null>(null);
  const [candidates,setCandidates] = useState<EvidenceCandidate[]>([]);
  const [corrections,setCorrections] = useState<Record<string,string>>({});
  const [reviewBusy,setReviewBusy] = useState('');
  const [retryBusy,setRetryBusy] = useState('');

  async function refresh() {
    const result = await apiGet<ListResponse>('/evidence/documents');
    setDocuments(result.documents);
  }
  useEffect(() => { void refresh().catch(e => setError(e instanceof Error ? e.message : 'Could not load business documents')); }, []);
  useEffect(() => {
    if (!documents.some(document => ['STORED','EXTRACTION_QUEUED'].includes(document.status))) return;
    const interval = window.setInterval(() => { void refresh().catch(() => undefined); }, 5000);
    return () => window.clearInterval(interval);
  }, [documents]);

  async function upload(files: FileList | File[]) {
    const selectedFiles = Array.from(files);
    if (!selectedFiles.length) return;
    setBusy(true); setError(''); setNotice(''); setUploadLabel(selectedFiles.map(file=>file.name).join(', '));
    let completed = 0;
    try {
      for (const file of selectedFiles) {
        if (file.size < 1 || file.size > MAX_BYTES) throw new Error(file.name + ': file must be between 1 byte and 20 MB.');
        const intent = await apiPost<{documentId:string;path:string;token:string;bucket:string}>('/evidence/documents/upload-intents',{
          filename:file.name,mimeType:file.type || mimeFromName(file.name),byteSize:file.size,
        });
        const {error:uploadError} = await supabase.storage.from(intent.bucket).uploadToSignedUrl(intent.path,intent.token,file,{contentType:file.type || mimeFromName(file.name),upsert:false});
        if(uploadError) throw uploadError;
        await apiPost('/evidence/documents/' + encodeURIComponent(intent.documentId) + '/complete',{});
        completed++;
      }
      setNotice(completed + ' file' + (completed===1?'':'s') + ' uploaded. Ellie’s document processing has been queued.');
      setUploadLabel(selectedFiles.map(file=>file.name).join(', ') + ' · Uploaded');
      await refresh();
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Upload failed. You can retry safely.');
      setUploadLabel(selectedFiles.map(file=>file.name).join(', ') + ' · Upload failed');
      await refresh().catch(()=>undefined);
    } finally { setBusy(false); if(input.current) input.current.value=''; }
  }

  async function retryExtraction(document:EvidenceDocument) {
    setRetryBusy(document.id); setError(''); setNotice('');
    try {
      const result = await apiPost<{extractionRunId:string;alreadyQueued?:boolean}>(
        '/evidence/documents/' + encodeURIComponent(document.id) + '/extractions/retry',
        { idempotencyKey:crypto.randomUUID() },
      );
      setNotice(result.alreadyQueued ? 'The extraction retry was already queued.' : 'Extraction retry queued. The status will update automatically.');
      await refresh();
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Could not retry evidence extraction.');
      await refresh().catch(() => undefined);
    } finally { setRetryBusy(''); }
  }

  async function download(document:EvidenceDocument) {
    try {
      const result = await apiGet<{url:string}>('/evidence/documents/' + encodeURIComponent(document.id) + '/download');
      window.location.assign(result.url);
    } catch(e) { setError(e instanceof Error ? e.message : 'Download could not be authorised.'); }
  }

  async function openReview(document:EvidenceDocument) {
    setError(''); setSelected(document); setExtraction(null); setCandidates([]);
    try {
      const result = await apiGet<ReviewResponse>('/evidence/documents/' + encodeURIComponent(document.id) + '/extractions/latest');
      setExtraction(result.extraction);
      setCandidates(result.candidates);
      setCorrections(Object.fromEntries(result.candidates.map(candidate => [
        candidate.id,
        typeof candidate.field_value === 'string' ? candidate.field_value : JSON.stringify(candidate.field_value,null,2),
      ])));
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Could not load the extraction review.');
    }
  }

  async function reviewCandidate(candidate:EvidenceCandidate, decision:'ACCEPT'|'REJECT'|'CORRECT') {
    if(!selected) return;
    setReviewBusy(candidate.id); setError('');
    try {
      let correctionValue:unknown = undefined;
      if(decision==='CORRECT') {
        const raw=corrections[candidate.id] ?? '';
        if(typeof candidate.field_value === 'string') correctionValue=raw;
        else {
          try { correctionValue=JSON.parse(raw); }
          catch { throw new Error('Enter a valid JSON value for this structured row.'); }
        }
      }
      await apiPost('/evidence/documents/' + encodeURIComponent(selected.id) + '/candidates/' + encodeURIComponent(candidate.id) + '/review',{
        decision,correctionValue,idempotencyKey:crypto.randomUUID(),
      });
      const result=await apiGet<ReviewResponse>('/evidence/documents/' + encodeURIComponent(selected.id) + '/extractions/latest');
      setExtraction(result.extraction); setCandidates(result.candidates);
      await refresh();
      setNotice(decision==='REJECT'?'Candidate rejected.':decision==='CORRECT'?'Correction saved as reported evidence.':'Candidate accepted as reported evidence.');
    } catch(e) {
      setError(e instanceof Error ? e.message : 'Could not save the review decision.');
    } finally { setReviewBusy(''); }
  }

  return <section className={'evidence-intake'+(compact?' is-compact':'')}>
    {!embedded && <>    <header className="page-title"><div><div className="eyebrow">ELLIE / BUSINESS INFORMATION</div><h1>Evidence intake</h1><p>Share a business document or record with Ellie so she can understand and work with your organisation’s information.</p></div><button className="button button-light" onClick={()=>void refresh()} disabled={busy}><RefreshCw size={15}/> Refresh</button></header></>}
    <div className={'evidence-dropzone'+(dragging?' is-dragging':'')} onDragOver={e=>{e.preventDefault();setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);void upload(e.dataTransfer.files);}}>
      {!compact && <><UploadCloud size={30}/><h2>Add a business document</h2><p>Add reports, site photos, customer or operational spreadsheets, and other business records.</p></>}
      <button type="button" className={compact?'ellie-attach-button':'button button-dark'} disabled={busy} onClick={()=>input.current?.click()} aria-label="Attach a business document">{compact?<><Paperclip size={16}/><span>{busy?'Uploading…':'Attach file'}</span></>:busy?'Uploading…':'Choose files'}</button>
      <input ref={input} hidden type="file" multiple accept={ACCEPT} disabled={busy} onChange={e=>{if(e.target.files)void upload(e.target.files);}}/>
      {!compact && <small>Private to this organisation · Maximum 20 MB per file · Original bytes preserved</small>}
    </div>
    {error && <div className="evidence-alert evidence-error"><AlertCircle size={16}/>{error}</div>}
    {notice && <div className="evidence-alert evidence-success"><CheckCircle2 size={16}/>{notice}</div>}
    {compact && uploadLabel && <div className={'ellie-attachment-feedback'+(busy?' is-uploading':error?' is-failed':'')} role="status"><FileText size={14}/><span>{busy ? 'Uploading ' + uploadLabel : uploadLabel}</span></div>}
    {!compact && <div className="evidence-list-heading"><div><h2>Your business documents</h2><p>Documents shared with Ellie and their processing status.</p></div><span>{documents.length} records</span></div>}
    <div className="evidence-document-list">
      {documents.map(document=><article className="evidence-document" key={document.id}>
        <span className="evidence-file-icon">{document.mime_type.startsWith('image/')?<ImageIcon size={19}/>:<FileText size={19}/>}</span>
        <div className="evidence-document-main"><strong>{document.original_filename}</strong><small>{formatBytes(document.byte_size)} · {new Date(document.created_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small><small>{document.sha256?'SHA-256 '+document.sha256.slice(0,16)+'…':'Integrity hash pending'}</small></div>
        <span className={'evidence-status status-'+document.status.toLowerCase()}>{document.status.replaceAll('_',' ')}</span>
        <button className="button button-light evidence-download" disabled={document.status==='PENDING_UPLOAD'||document.status==='REJECTED'} onClick={()=>void download(document)}><Download size={15}/> Open</button>
        {document.status==='FAILED' && <button className="button button-light" disabled={retryBusy===document.id} onClick={()=>void retryExtraction(document)}>{retryBusy===document.id?'Retrying…':'Retry extraction'}</button>}
        <button className="button button-light" disabled={!['REVIEW_REQUIRED','EXTRACTED','FAILED'].includes(document.status)} onClick={()=>void openReview(document)}><FileSearch size={15}/> View details</button>
      </article>)}
      {documents.length===0 && <div className="evidence-empty"><FileText size={24}/><strong>No business documents yet</strong><span>Add an installation report, customer export or site photo to give Ellie useful context about your organisation.</span></div>}
    </div>
    {selected && <div className="evidence-review-overlay" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setSelected(null);}}>
      <section className="evidence-review-panel" role="dialog" aria-modal="true" aria-label="Evidence review">
        <header><div><div className="eyebrow">DOCUMENT DETAILS</div><h2>{selected.original_filename}</h2><p>{extraction?extraction.parser_key+' · version '+extraction.extraction_version:'No extraction available'}</p></div><button className="icon-button" aria-label="Close review" onClick={()=>setSelected(null)}><X size={18}/></button></header>
        {extraction?.error_code && <div className="evidence-alert evidence-error"><AlertCircle size={16}/>{extraction.error_code==='PDF_OCR_REQUIRED'?'This scanned PDF has no supported embedded JPEG or Flate image streams for OCR. Re-export it as a searchable PDF or upload the pages as JPG/PNG.':extraction.error_code}</div>}
        {extraction?.extracted_text && <details className="evidence-extracted-text"><summary><Search size={15}/> Extracted source text</summary><pre>{extraction.extracted_text}</pre></details>}
        <div className="evidence-review-candidates"><h3>Information found in this document <span>{candidates.length}</span></h3>
          {candidates.map(candidate=><article className="evidence-candidate" key={candidate.id}>
            <div className="evidence-candidate-meta"><strong>{candidate.field_key || candidate.candidate_type.replaceAll('_',' ')}</strong><span>{candidate.review_status.replaceAll('_',' ')}</span></div>
            <pre>{typeof candidate.field_value==='string'?candidate.field_value:JSON.stringify(candidate.field_value,null,2)}</pre>
            <small>Source: {JSON.stringify(candidate.source_locator)}{candidate.confidence!==null?' · Confidence '+Math.round(candidate.confidence*100)+'%':''}</small>
            {candidate.review_status==='PENDING' && <div className="evidence-candidate-review">
              <textarea value={corrections[candidate.id]??''} onChange={e=>setCorrections(current=>({...current,[candidate.id]:e.target.value}))} rows={3} aria-label="Correct candidate value"/>
              <div><button className="button button-light" disabled={reviewBusy===candidate.id} onClick={()=>void reviewCandidate(candidate,'REJECT')}>Reject</button><button className="button button-light" disabled={reviewBusy===candidate.id} onClick={()=>void reviewCandidate(candidate,'CORRECT')}>Save correction</button><button className="button button-dark" disabled={reviewBusy===candidate.id} onClick={()=>void reviewCandidate(candidate,'ACCEPT')}><Check size={14}/> Accept</button></div>
            </div>}
          </article>)}
          {candidates.length===0 && <div className="evidence-empty"><FileSearch size={22}/><strong>No structured candidates yet</strong><span>{extraction?.error_code==='PDF_OCR_REQUIRED'?'This scanned PDF needs a searchable export or page images before it can be reviewed.':'The extractor did not identify reviewable content in this file.'}</span></div>}
        </div>
        <footer><span>Accepted and corrected items are recorded as reported observations, not independently verified outcomes.</span><button className="button button-light" onClick={()=>setSelected(null)}>Close</button></footer>
      </section>
    </div>}
  </section>;
}
function mimeFromName(name:string) {
  const ext=name.toLowerCase().split('.').pop();
  return ext==='pdf'?'application/pdf':ext==='jpg'||ext==='jpeg'?'image/jpeg':ext==='png'?'image/png':ext==='csv'?'text/csv':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}
function formatBytes(bytes:number) { return bytes<1024?bytes+' B':bytes<1024*1024?(bytes/1024).toFixed(1)+' KB':(bytes/1024/1024).toFixed(1)+' MB'; }
