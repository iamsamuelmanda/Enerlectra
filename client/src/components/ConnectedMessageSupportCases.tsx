import {GmailMessageRouting} from './GmailSupportRouting';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiRequestError, apiGet, apiPost, getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';

type SupportSummary = { id: string; source: string; title: string; status: string; occurredAt: string | null; dueAt: string | null };
type Overview = { organizationId: string; customer: { id: string }; operations: SupportSummary[] };
type LinkReceipt = { evidenceLinkId: string; caseId: string; title: string; status: string; occurredAt: string | null };
type ExactLinks = { organizationId: string; messageId: string; links: LinkReceipt[]; canAttach?: boolean };
type State = { kind: 'idle' | 'loading' | 'denied' | 'unavailable' } | { kind: 'ready'; cases: SupportSummary[] };
type LinkState = { kind:'idle' | 'loading' | 'unavailable' } | { kind:'ready'; links:LinkReceipt[]; canAttach:boolean };
type Selection = { caseId:string; kind:'checking'|'ready'|'saving'|'denied'|'unavailable'|'unconfirmed' };

const supportUrl = '/workspace/capabilities/CUSTOMER_SUPPORT?recordId=';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const label = (value: string) => value.replaceAll('_', ' ').toLowerCase();
const date = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : null;

export default function ConnectedMessageSupportCases({customerId, messageId, scope, canRead, canWrite=false, canReadEllie=false, isGmail=false}: {
  customerId: string | null; messageId: string; scope?: ApiWriteScope; canRead: boolean; canWrite?: boolean; canReadEllie?: boolean; isGmail?:boolean;
}) {
  const heading = useId();
  const request = useRef(0);
  const saving = useRef(false);
  const org = scope?.organizationId;
  const [state, setState] = useState<State>({kind:'idle'});
  const [exact, setExact] = useState<LinkState>({kind:'idle'});
  const [selection, setSelection] = useState<Selection|null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const reset = () => {
      request.current++;
      saving.current=false;
      setState({kind:'idle'});
      setExact({kind:'idle'});
      setSelection(null);
      setExpanded(false);
    };
    reset();
    window.addEventListener('enerlectra:organization-changed', reset);
    return () => {
      request.current++;
      window.removeEventListener('enerlectra:organization-changed', reset);
    };
  }, [customerId, messageId, org, scope?.userId, canRead, canWrite]);

  function isCurrent(active: number) {
    return request.current === active && Boolean(org) && org === getActiveOrganizationId();
  }

  async function readLinks(): Promise<Extract<LinkState,{kind:'ready'}>> {
    const result = await apiGet<ExactLinks>('/communications/messages/' + encodeURIComponent(messageId) + '/support-links');
    if (!result || result.organizationId !== org || result.messageId !== messageId || !Array.isArray(result.links) ||
        result.links.some(link => !link || !uuid.test(link.caseId) || !uuid.test(link.evidenceLinkId) ||
          typeof link.title !== 'string' || typeof link.status !== 'string')) throw new Error('Message links could not be verified');
    return {kind:'ready', links:result.links, canAttach:result.canAttach === true};
  }

  async function lookup() {
    if (!canRead || !customerId || !uuid.test(customerId) || !uuid.test(messageId) || !org ||
        org !== getActiveOrganizationId()) return;
    const active = ++request.current;
    setExpanded(true);
    setSelection(null);
    setState({kind:'loading'});
    setExact({kind:'loading'});
    const links = readLinks().then(result => { if (isCurrent(active)) setExact(result); })
      .catch(() => { if (isCurrent(active)) setExact({kind:'unavailable'}); });
    try {
      const overview = await apiGet<Overview>('/resources/customers/' + encodeURIComponent(customerId) + '/overview');
      if (!isCurrent(active)) return;
      if (overview.organizationId !== org || overview.customer?.id !== customerId || !Array.isArray(overview.operations)) {
        setState({kind:'unavailable'});
        return;
      }
      const cases = overview.operations.filter(record => record?.source === 'CUSTOMER_SUPPORT' &&
        uuid.test(record.id) && typeof record.title === 'string' && typeof record.status === 'string');
      setState({kind:'ready', cases});
    } catch (error) {
      if (isCurrent(active)) setState({kind:error instanceof ApiRequestError && [401,403].includes(error.status) ? 'denied' : 'unavailable'});
    } finally {
      await links;
    }
  }

  async function check(caseId: string) {
    if (saving.current || !canRead || !canWrite || exact.kind !== 'ready' || !exact.canAttach || exact.links.length ||
        !scope || !isCurrent(request.current) || !uuid.test(caseId) || state.kind !== 'ready' || !state.cases.some(item => item.id === caseId)) return;
    const active = ++request.current;
    setSelection({caseId,kind:'checking'});
    try {
      const result = await apiGet<{ready:boolean;organizationId:string;caseId:string;customerId:string;messageId:string}>(
        '/capability-operations/customer-support/' + encodeURIComponent(caseId) + '/evidence-link-readiness?messageId=' + encodeURIComponent(messageId));
      if (!isCurrent(active)) return;
      setSelection({caseId,kind:result?.ready === true && result.organizationId === org && result.caseId === caseId &&
        result.customerId === customerId && result.messageId === messageId ? 'ready' : 'unavailable'});
    } catch (error) {
      if (isCurrent(active)) setSelection({caseId,kind:error instanceof ApiRequestError && [401,403,404,409].includes(error.status) ? 'denied' : 'unavailable'});
    }
  }

  async function attach(caseId: string) {
    if (saving.current || selection?.caseId !== caseId || selection.kind !== 'ready' || !scope ||
        !canRead || !canWrite || exact.kind !== 'ready' || !exact.canAttach || exact.links.length || !isCurrent(request.current)) return;
    saving.current=true;
    const active = ++request.current;
    setSelection({caseId,kind:'saving'});
    try {
      const receipt = await apiPost<{caseId:string;evidenceLinkId:string;duplicate:boolean}>(
        '/capability-operations/customer-support/' + encodeURIComponent(caseId) + '/evidence-links',
        {evidence:{kind:'communication.message',id:messageId}}, {...scope,timeoutMs:15000});
      if (!isCurrent(active)) return;
      const current = await readLinks();
      if (!isCurrent(active)) return;
      if (receipt?.caseId !== caseId || !uuid.test(receipt.evidenceLinkId) || !current.links.some(link =>
          link.caseId === caseId && link.evidenceLinkId === receipt.evidenceLinkId)) {
        setSelection({caseId,kind:'unconfirmed'});
        return;
      }
      setExact(current);
      setSelection(null);
    } catch (error) {
      if (isCurrent(active)) setSelection({caseId,kind:error instanceof ApiRequestError && [400,401,403,404,409].includes(error.status) ? 'denied' : 'unconfirmed'});
    } finally {
      saving.current=false;
    }
  }

  if (!canRead) return <p className="muted">Your role doesn’t include customers.</p>;
  if (!customerId || !uuid.test(customerId)) return <p className="muted">This sender isn’t matched to a customer yet, so their support cases can’t be shown.</p>;
  if (!org || !uuid.test(messageId)) return null;

  return <section aria-labelledby={heading} className="form-stack">
    <h3 id={heading}>Support cases for this customer</h3>
    {!expanded && <button className="button button-light" type="button" onClick={() => void lookup()}>Find Support cases</button>}
    {expanded && <>
      <button className="text-link" type="button" disabled={selection?.kind==='saving'} onClick={() => {
        request.current++; setExpanded(false); setState({kind:'idle'}); setExact({kind:'idle'}); setSelection(null);
      }}>Hide Support cases</button>
      {exact.kind === 'ready' && exact.links.length > 0 && <div role="status">
        <strong>Linked to this message</strong>
        <ul aria-label="Linked Support cases">{exact.links.map(link => <li key={link.evidenceLinkId}>
          <Link to={supportUrl+encodeURIComponent(link.caseId)}>Open linked case: {link.title}</Link>{' · '}{label(link.status)}
        </li>)}</ul>
        {isGmail && scope && exact.links.length===1 && <GmailMessageRouting key={messageId+':'+exact.links[0].caseId} scope={scope} messageId={messageId} caseId={exact.links[0].caseId}/>}
        {canReadEllie && <Link to={'/workspace/ellie?messageId='+encodeURIComponent(messageId)}>Ask Ellie about linked cases</Link>}
      </div>}
      {exact.kind === 'unavailable' && canWrite && <p role="status">Couldn’t confirm links for this message. You can still open a case to review it.</p>}
      {state.kind === 'loading' && <p role="status">Looking for this customer’s support cases…</p>}
      {state.kind === 'denied' && <p role="status">Your role doesn’t include this customer’s support cases.</p>}
      {state.kind === 'unavailable' && <div role="status"><p>Couldn’t load this customer’s support cases.</p>
        <button className="text-link" type="button" onClick={() => void lookup()}>Try again</button></div>}
      {state.kind === 'ready' && (state.cases.length ? <>
        <p>{state.cases.length > 1 ? 'This customer has more than one recent case. Check which one this email is about.' :
          'Check this email is about the case below.'}</p>
        <ul aria-label="Saved Support cases">
          {state.cases.map(record => {
            const active = selection?.caseId === record.id ? selection.kind : undefined;
            const canCheck = canWrite && exact.kind === 'ready' && exact.canAttach && exact.links.length === 0 &&
              !['RESOLVED','CLOSED'].includes(record.status.toUpperCase());
            return <li key={record.id}><strong>{record.title}</strong>{' · '}{label(record.status)}
              {date(record.occurredAt) && <> · Updated {date(record.occurredAt)}</>}
              {date(record.dueAt) && <> · Follow-up due {date(record.dueAt)}</>}
              {' '}<Link to={supportUrl + encodeURIComponent(record.id)}>Open {record.title} in Support</Link>
              {canCheck && !active && <button type="button" className="button button-light" disabled={selection?.kind==='saving'||selection?.kind==='unconfirmed'} onClick={()=>void check(record.id)}>Check link to {record.title}</button>}
              {active === 'checking' && <p role="status">Checking if this message can be linked…</p>}
              {active === 'ready' && <button type="button" className="button button-light" onClick={()=>void attach(record.id)}>Link message to {record.title}</button>}
              {active === 'saving' && <p role="status">Saving and confirming this link…</p>}
              {active === 'denied' && <p role="status">This message can’t be linked to this case with your current access and case status.</p>}
              {active === 'unavailable' && <div role="status"><p>Couldn’t check this link.</p><button type="button" className="text-link" onClick={()=>void check(record.id)}>Check again</button></div>}
              {active === 'unconfirmed' && <div role="status"><p>Couldn’t confirm that the link was saved. Check saved links before trying again.</p><button type="button" className="text-link" onClick={()=>void lookup()}>Check saved links</button></div>}
            </li>;
          })}
        </ul>
        {exact.kind==='unavailable' && canWrite && <button type="button" className="text-link" onClick={()=>void lookup()}>Check saved links</button>}
      </> : <p role="status">This customer has no recent support cases.</p>)}
    </>}
  </section>;
}
