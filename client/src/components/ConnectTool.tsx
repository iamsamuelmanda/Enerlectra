import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Plug } from 'lucide-react';
import type { ApiWriteScope } from '@/lib/api';
import { CONNECTIONS_CHANGED, returnedFromConnecting, setConnectionSetupFocus, type ConnectProvider } from '@/lib/connection-return';
import { conversationScope } from './CustomerConversation';

const ConnectionsCenter = lazy(() => import('./ConnectionsCenter'));

/** The same steps as Settings › Connections, opened inside whatever screen the person is on. */
function ConnectPanel({ provider, signIn, onClose, onConnected }: { provider?: ConnectProvider; signIn?: boolean; onClose: () => void; onConnected: (name: string) => void }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [scope, setScope] = useState<ApiWriteScope | null>(null);
  const [failed, setFailed] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    let live = true;
    void conversationScope().then(next => { if (live) { setScope(next); setFailed(!next); } });
    return () => { live = false; };
  }, []);
  useEffect(() => { if (scope) panel.current?.scrollIntoView({ block: 'start' }); }, [scope]);
  const finished = useCallback((name: string) => { setConnectionSetupFocus(null); onConnected(name); }, [onConnected]);
  const changed = useCallback(() => { window.dispatchEvent(new Event(CONNECTIONS_CHANGED)); }, []);
  const params = new URLSearchParams(search);
  for (const key of ['connect_result', 'connect_attempt', 'tool']) params.delete(key);
  const here = pathname + (params.size ? '?' + params : '');
  const openMessages = (key: string) => (id: string) => navigate('/workspace/messages/' + key + '?connection=' + encodeURIComponent(id));
  return <section ref={panel} className="panel connect-tool" aria-label="Connect a tool">
    <div className="button-row"><button type="button" className="button button-light" onClick={onClose}>Close</button></div>
    {failed && <p role="alert">Sign in again to connect a tool.</p>}
    {scope?.userId && scope.organizationId && <Suspense fallback={<p role="status">Loading…</p>}>
      <ConnectionsCenter canManage userId={scope.userId} organizationId={scope.organizationId} provider={provider} returnTo={here} signIn={signIn}
        onConnectionsChanged={changed} onConnected={finished}
        onOpenWhatsApp={openMessages('whatsapp.inbox')} onOpenGoogleReader={openMessages('google.gmail')} />
    </Suspense>}
  </section>;
}

/** Connect or fix a tool where the person already is. */
export default function ConnectTool({ label, provider, signIn, className = 'button button-light' }: { label: string; provider?: ConnectProvider; /** Go straight to Google when it only needs a new sign-in. */ signIn?: boolean; className?: string }) {
  const [open, setOpen] = useState(false);
  const [connected, setConnected] = useState('');
  const close = useCallback(() => setOpen(false), []);
  const finished = useCallback((name: string) => { setConnected(name); setOpen(false); }, []);
  if (open) return <ConnectPanel provider={provider} signIn={signIn} onClose={close} onConnected={finished} />;
  return <>{connected && <p role="status">{connected} is connected.</p>}<button type="button" className={className} onClick={() => { setConnected(''); setOpen(true); }}><Plug size={16} aria-hidden="true" /> {label}</button></>;
}

/**
 * Finishes a Google sign-in on the screen the person started from. It belongs to the workspace, not to a
 * button: the button they pressed may no longer be on the screen when they come back.
 */
export function FinishConnecting() {
  const { pathname, search } = useLocation();
  const [state, setState] = useState('IDLE');
  const [screen, setScreen] = useState('');
  const settings = pathname.startsWith('/workspace/settings/connections');
  useEffect(() => {
    if (!settings && returnedFromConnecting(new URL(search, window.location.origin))) { setState('OPEN'); setScreen(pathname); }
  }, [pathname, search, settings]);
  const close = useCallback(() => { setConnectionSetupFocus(null); setState('IDLE'); }, []);
  if (state === 'IDLE' || screen !== pathname) return null;
  if (state === 'OPEN') return <ConnectPanel provider="GOOGLE_WORKSPACE" onClose={close} onConnected={setState} />;
  return <p role="status" className="notice">{state} is connected.</p>;
}
