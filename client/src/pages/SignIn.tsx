import { useState } from 'react';
import AppLoading from '@/components/AppLoading';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { getPasswordPolicyError, MIN_PASSWORD_LENGTH } from '../lib/password-policy';
import { ArrowLeft, Lock, LogIn, Mail, ShieldCheck } from 'lucide-react';
import { GoogleSignIn } from '../features/auth/components/GoogleSignIn';
import ProtectedRoute from '../components/ProtectedRoute';
import { useAuth } from '../hooks/useAuth';
import { INVITATION_PATH } from '../lib/invitation-recovery';
import { visitProviderReturnPath } from '../lib/service-visit-recovery';

const credentialsSchema = z.object({
  email: z.string().trim().email('Enter a valid work email address'),
  password: z.string().min(1, 'Enter your password'),
});
type Credentials = z.infer<typeof credentialsSchema>;

export function AuthGate({ children }: { children: React.ReactNode }) {
  return <ProtectedRoute>{children}</ProtectedRoute>;
}

export default function SignIn() {
  const [params] = useSearchParams();
  const mode = params.get('mode') === 'signup' ? 'signup' : 'signin';
  return <AccountForm key={mode} params={params} mode={mode} />;
}

function AccountForm({ params, mode }: { params: URLSearchParams; mode: 'signin' | 'signup' }) {
  const { user, isLoading, checkFailed, retry } = useAuth();
  const signingUp = mode === 'signup';
  const otherMode = new URLSearchParams(params);
  if (signingUp) otherMode.delete('mode');
  else otherMode.set('mode', 'signup');
  const otherPage = { pathname: '/signin', search: otherMode.toString() };
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const returnTo = params.get('redirect');
  const visitReturnTo = visitProviderReturnPath(returnTo);
  const invitationSignIn = returnTo === INVITATION_PATH;
  const reauth = params.get('reauth') === '1';
  const safeReturnTo = returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/workspace';

  const { register, handleSubmit, watch, formState: { errors } } = useForm<Credentials>({
    resolver: zodResolver(credentialsSchema),
    defaultValues: { email: '', password: '' },
  });
  const email = watch('email');

  const submit = async ({ email, password }: Credentials) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      if (signingUp) {
        const passwordPolicyError = getPasswordPolicyError(password);
        if (passwordPolicyError) throw new Error(passwordPolicyError);
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: window.location.origin },
        });
        if (error) throw error;
        if (data.session) navigate(safeReturnTo, { replace: true });
        else setNotice('Check your email to confirm your address, then sign in.');
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        navigate(safeReturnTo, { replace: true });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Authentication could not be completed.');
    } finally { setBusy(false); }
  };

  const resetPassword = async () => {
    if (!email || !z.string().email().safeParse(email).success) {
      setError('Enter your account email address first.');
      return;
    }
    setBusy(true); setError(null); setNotice(null);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + '/reset-password',
      });
      if (error) throw error;
      setNotice('If the account exists, a password-reset email will arrive shortly.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not request a password reset.');
    } finally { setBusy(false); }
  };

  if (checkFailed) return <main className="loading-screen"><p role="alert">We couldn’t check your sign-in. Check your connection and try again.</p><button type="button" className="button button-dark" onClick={retry}>Retry sign-in check</button></main>;
  if (isLoading) return <AppLoading/>;
  if (user && !reauth) return <Navigate to={safeReturnTo} replace />;

  return (
    <div className="auth-page auth-signin-page">
      <header className="auth-top">
        <a href="https://enerlectra.com/" className="brand" aria-label="Enerlectra home">
          <span className="brand-mark"><img src="/enerlectra-mark.svg" alt="" /></span>
          <span>ENERLECTRA</span>
        </a>
        <a href="https://enerlectra.com/" className="text-link"><ArrowLeft size={14} /> Back to home</a>
      </header>

      <main className="auth-grid">
        <section className="auth-form-side">
          <div className="auth-form-box">
            <h1>{signingUp ? 'Create your account' : 'Sign in'}</h1>
            <p>{signingUp ? 'Use Google, or your email and a password.' : 'Open your workspace.'}</p>

            {invitationSignIn && <p className="auth-notice">Use the email address that received your workspace invitation. If the invitation doesn’t reopen after sign-in, open the original link again in this browser.</p>}
            <div className="auth-provider">
              <GoogleSignIn visitReturnTo={visitReturnTo} chooseAccount={invitationSignIn} />
              <div className="auth-divider"><span>or use your email</span></div>
            </div>

            <form onSubmit={handleSubmit(submit)} className="form-stack auth-credentials">
              <label className="field-wrap">
                <span className="field-label">Email</span>
                <span className="auth-input-wrap"><Mail size={16} aria-hidden="true"/><input {...register('email')} type="email" autoComplete="email" className="field auth-input" placeholder="you@example.com" disabled={busy}/></span>
                {errors.email && <span className="field-error">{errors.email.message}</span>}
              </label>
              <div className="field-wrap">
                <label htmlFor="auth-password" className="field-label">{signingUp ? 'Create password' : 'Password'}</label>
                <span className="auth-input-wrap"><Lock size={16} aria-hidden="true"/><input id="auth-password" {...register('password')} type="password" autoComplete={signingUp ? 'new-password' : 'current-password'} className="field auth-input" placeholder={signingUp ? undefined : 'Enter your password'} aria-describedby={signingUp ? 'signup-password-help' : undefined} disabled={busy}/></span>
                {signingUp && <span id="signup-password-help" className="auth-password-help">Use at least {MIN_PASSWORD_LENGTH} characters, with upper- and lowercase letters, a number and a symbol.</span>}
                {errors.password && <span className="field-error">{errors.password.message}</span>}
              </div>
              {error && <p className="auth-error" role="alert">{error}</p>}
              {notice && <p className="auth-notice" role="status">{notice}</p>}
              <button type="submit" disabled={busy} className="button button-dark full-button auth-submit"><LogIn size={16} aria-hidden="true"/> {busy ? 'Please wait…' : signingUp ? 'Create account' : 'Sign in'}</button>
            </form>
            {!signingUp && <button type="button" className="auth-text-action" onClick={resetPassword} disabled={busy}>Forgot your password?</button>}
            {/* Most invited people have no account yet, so they need this link even on a repeat sign-in. */}
            {(!reauth || invitationSignIn) && <p className="auth-signup">{signingUp ? 'Already have an account?' : 'New to Enerlectra?'}{' '}<Link to={otherPage}>{signingUp ? 'Sign in' : 'Create an account'}</Link></p>}
            <p className="fine-print">Only people you invite can see your business.</p>
            <nav className="legal-auth-links" aria-label="Legal information"><Link to="/legal/privacy">Privacy Policy</Link><Link to="/legal/terms">Terms of Use</Link></nav>
          </div>
        </section>

        <aside className="auth-aside">
          <div>
            <div className="auth-aside-content">
              <span className="aside-icon"><img src="/enerlectra-mark.svg" alt="" /></span>
              <h2>Run your energy business from one place.</h2>
              <p>Customers, payments, site visits and WhatsApp messages, together on your phone.</p>
            </div>
          </div>
          <div className="auth-aside-foot"><ShieldCheck size={15}/> Only people you invite can see your business.</div>
        </aside>
      </main>
    </div>
  );
}
