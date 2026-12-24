import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';

type Identity = {
  initialize(config: {
    client_id: string;
    callback: (response: { credential?: string }) => void;
    nonce: string;
    auto_select: false;
    button_auto_select: false;
    use_fedcm_for_button: true;
    ux_mode: 'popup';
  }): void;
  renderButton(host: HTMLElement, config: { text: 'continue_with'; theme: 'outline'; size: 'large'; width: number }): void;
};
type GoogleWindow = Window & { google?: { accounts?: { id?: Identity } } };
const scriptUrl = 'https://accounts.google.com/gsi/client';
let scriptPromise: Promise<Identity> | undefined;

function loadIdentity(): Promise<Identity> {
  const ready = (window as GoogleWindow).google?.accounts?.id;
  if (ready) return Promise.resolve(ready);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<Identity>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = scriptUrl;
    script.async = true;
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('Google sign-in could not load.'));
    };
    const timeout = window.setTimeout(fail, 8000);
    script.onerror = fail;
    script.onload = () => {
      const id = (window as GoogleWindow).google?.accounts?.id;
      if (!id) return fail();
      window.clearTimeout(timeout);
      resolve(id);
    };
    document.head.appendChild(script);
  }).catch(error => {
    scriptPromise = undefined;
    throw error;
  });
  return scriptPromise;
}

const hex = (data: Uint8Array) => Array.from(data, byte => byte.toString(16).padStart(2, '0')).join('');

export function GoogleIdentitySignIn({ clientId, returnPath }: { clientId: string; returnPath: string }) {
  const button = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'checking' | 'failed'>('loading');

  useEffect(() => {
    let active = true;
    let consumed = false;
    const target = button.current;
    setStatus('loading');
    async function prepare() {
      // Google receives the digest; Supabase validates it using the raw, per-attempt nonce.
      const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
      const nonceDigest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce))));
      const identity = await loadIdentity();
      if (!active || !target) return;
      identity.initialize({
        client_id: clientId,
        nonce: nonceDigest,
        auto_select: false,
        button_auto_select: false,
        use_fedcm_for_button: true,
        ux_mode: 'popup',
        callback: async ({ credential }) => {
          if (!active || consumed || !credential) return;
          consumed = true;
          setStatus('checking');
          try {
            const { data, error } = await supabase.auth.signInWithIdToken({ provider: 'google', token: credential, nonce });
            if (error || !data.session) throw new Error('Sign-in was not completed.');
            if (active) navigate(returnPath, { replace: true });
          } catch {
            if (active) setStatus('failed');
          }
        },
      });
      identity.renderButton(target, {
        text: 'continue_with',
        theme: 'outline',
        size: 'large',
        width: Math.min(400, target.clientWidth),
      });
      setStatus('ready');
    }
    void prepare().catch(() => { if (active) setStatus('failed'); });
    return () => { active = false; target?.replaceChildren(); };
  }, [attempt, clientId, navigate, returnPath]);

  return <div className="google-identity-sign-in">
    <div ref={button} hidden={status === 'checking' || status === 'failed'} />
    {status === 'loading' && <p role="status">Loading Google sign-in…</p>}
    {status === 'checking' && <p role="status">Signing in with Google…</p>}
    {status === 'failed' && <>
      <p role="alert" className="auth-error">Google sign-in didn’t work. Try again or sign in with email.</p>
      <button type="button" className="auth-text-action" onClick={() => setAttempt(value => value + 1)}>Try Google again</button>
    </>}
  </div>;
}
