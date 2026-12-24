import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiGet, ApiRequestError, getActiveOrganizationId } from '@/lib/api';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type CaseLink = { caseId: string; title: string; status: string };
type Result = { scope: string; state: 'ready' | 'unavailable' | 'error'; links: CaseLink[] };

/** Read the same signed-in message linkage used by the inbox. Never copy
 * provider text into a model prompt or use a phone/thread as a case identifier. */
export default function EllieMessageContext({ organizationId }: { organizationId: string }) {
  const [params] = useSearchParams();
  const ids = params.getAll('messageId');
  const messageId = ids.length === 1 && uuid.test(ids[0]) ? ids[0].toLowerCase() : '';
  const [result, setResult] = useState<Result | null>(null);
  const [attempt, setAttempt] = useState(0);
  const scope = JSON.stringify([organizationId, messageId, attempt]);
  const currentResult = result?.scope === scope ? result : null;

  useEffect(() => {
    if (!messageId || !organizationId || getActiveOrganizationId() !== organizationId) return;
    let current = true;
    void apiGet<unknown>('/communications/messages/' + encodeURIComponent(messageId) + '/support-links').then(raw => {
      if (!current || getActiveOrganizationId() !== organizationId) return;
      const response = raw as { organizationId?: unknown; messageId?: unknown; links?: unknown } | null;
      if (response?.organizationId !== organizationId || response.messageId !== messageId || !Array.isArray(response.links)) {
        setResult({ scope, state: 'unavailable', links: [] });
        return;
      }
      const unique = new Map<string, CaseLink>();
      for (const row of response.links) {
        if (row && typeof row.caseId === 'string' && uuid.test(row.caseId) && typeof row.title === 'string' && typeof row.status === 'string') {
          unique.set(row.caseId, { caseId: row.caseId, title: row.title, status: row.status });
        }
      }
      setResult({ scope, state: 'ready', links: [...unique.values()] });
    }).catch(error => {
      if (!current || getActiveOrganizationId() !== organizationId) return;
      const unavailable = error instanceof ApiRequestError && [401, 403, 404].includes(error.status);
      setResult({ scope, state: unavailable ? 'unavailable' : 'error', links: [] });
    });
    return () => { current = false; };
  }, [messageId, organizationId, scope]);

  if (!ids.length) return null;
  return <aside className="ellie-dialog-answer" aria-label="Message context">
    <span className="home-overline">MESSAGE CONTEXT</span>
    <p>Support cases linked to this message</p>
    {!messageId || currentResult?.state === 'unavailable' ? <p role="status">This message isn’t available to look up in your current workspace.</p>
      : !currentResult ? <p role="status">Checking for linked cases…</p>
      : currentResult.state === 'error' ? <p role="alert">Couldn’t check the linked cases. <button type="button" className="ellie-type-button" onClick={() => setAttempt(n => n + 1)}>Try again</button></p>
      : currentResult.links.length === 0 ? <p>No visible case is linked to this exact message. A matching customer or chat isn’t enough to identify a case.</p>
      : <><ul>{currentResult.links.map(item => <li key={item.caseId}>
        <Link to={'/workspace/capabilities/CUSTOMER_SUPPORT?recordId=' + encodeURIComponent(item.caseId)}>{item.title || 'Open Support case'}</Link>{' '}
        <small>{item.status.toLowerCase().replaceAll('_', ' ')}</small>
      </li>)}</ul><p>The link shows where the message was recorded. It doesn’t verify what the message claims.</p></>}
    <Link to="/workspace/ellie">Clear message context</Link>
  </aside>;
}
