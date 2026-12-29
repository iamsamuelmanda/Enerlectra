import { firstWorkIntent } from '@/lib/first-work-intent';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { apiGet, setActiveOrganizationId } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';
import {
  INVITATION_PATH, clearPendingInvitation, invitationFromHash, invitationProblem,
  invitationToken, pendingInvitation, retainInvitation,
} from '@/lib/invitation-recovery';
import { MAX_NAME_LENGTH, personName } from '@/lib/person-name';
import { workspaceRoleDetails } from '@/lib/workspace-role-presentation';

type JoinedWorkspace = { id: string; userId: string; name?: string; roles?: string[] };

export default function AcceptOrganizationInvitation() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isLoading, checkFailed, retry } = useAuth();
  const [token, setToken] = useState(() =>
    location.hash ? invitationFromHash(location.hash) : pendingInvitation()?.token ?? '');
  const [manualEntry, setManualEntry] = useState(!token);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const askName = Boolean(user) && !personName(user?.user_metadata);
  const joinedHeading = useRef<HTMLHeadingElement>(null);
  const [joined, setJoined] = useState<JoinedWorkspace | null>(null);
  const [problem, setProblem] = useState<ReturnType<typeof invitationProblem> | null>(null);

  useEffect(() => {
    // A new link replaces any saved one. A resumed visit must not redirect
    // again when the user leaves this page, including via browser navigation.
    if (location.hash) {
      clearPendingInvitation();
      setJoined(null);
      const provided = invitationFromHash(location.hash);
      setToken(provided);
      setManualEntry(!provided);
      setProblem(null);
    } else {
      const saved = pendingInvitation();
      if (saved?.resume) retainInvitation(saved.token, false);
    }
  }, [location.hash]);

  const hasJoined = Boolean(joined && joined.userId === user?.id && !location.hash);
  useEffect(() => { if (hasJoined) joinedHeading.current?.focus(); }, [hasJoined]);

  const switchAccount = () => {
    retainInvitation(token.trim(), true);
    navigate('/signin?reauth=1&redirect=' + encodeURIComponent(INVITATION_PATH));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const candidate = invitationToken(token.trim());
    if (!candidate || !user || problem?.needsSignIn || busy || (askName && !name.trim())) return;
    setBusy(true);
    setProblem(null);
    try {
      const { data } = await supabase.auth.getSession();
      if (!data.session?.access_token || data.session.user.id !== user.id) { setProblem(invitationProblem(null, 401)); return; }
      const response = await fetch('/api/organization/members/invitations/accept', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + data.session.access_token },
        body: JSON.stringify({ token: candidate }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) { setProblem(invitationProblem(body?.code, response.status)); return; }
      if (typeof body?.organization_id !== 'string' || !body.organization_id.trim()) {
        setProblem(invitationProblem(null, 500));
        return;
      }
      const { data: current } = await supabase.auth.getSession();
      if (current.session?.user.id !== user.id) { setProblem(invitationProblem(null, 401)); return; }
      // After joining, because the team-visible name belongs to the member record that joining creates.
      // A failure here must not undo the join: the name can still be set in Preferences.
      if (askName) await supabase.auth.updateUser({ data: { full_name: name.trim() } }).catch(() => undefined);
      clearPendingInvitation();
      firstWorkIntent().clearSignup(user.id);
      const id: string = body.organization_id;
      try { setActiveOrganizationId(id); } catch { /* Private browser storage may be unavailable. */ }
      setToken('');
      setJoined({ id, userId: user.id });
      navigate(INVITATION_PATH, { replace: true });
      // The authenticated workspace directory supplies the actual membership
      // role. Nothing is inferred from the invitation link or email address.
      void apiGet<{ organizations?: { id: string; name: string; roles: string[] }[] }>('/onboarding/organizations')
        .then(result => {
          const workspace = result.organizations?.find(workspace => workspace.id === id);
          if (workspace) setJoined(current => current && current.id === id && current.userId === user.id ? { ...current, name: workspace.name, roles: workspace.roles } : current);
        })
        .catch(() => { /* Joining already succeeded; Home can reload workspace access. */ });
    } catch {
      setProblem({ message: 'We couldn’t confirm the result. Check your connection and try again.' });
    } finally { setBusy(false); }
  };

  if (joined && hasJoined) {
    const role = joined.roles?.length === 1 ? workspaceRoleDetails(joined.roles[0]) : undefined;
    return <main className="min-h-screen px-4 py-8 sm:py-16">
      <section className="panel mx-auto w-full max-w-md space-y-4 p-5 sm:p-8" aria-labelledby="joined-heading">
        <div className="eyebrow">WORKSPACE INVITATION</div>
        <h1 id="joined-heading" ref={joinedHeading} className="text-2xl font-semibold" tabIndex={-1}>You joined the workspace.</h1>
        {joined.name && <p className="break-words"><strong>{joined.name}</strong></p>}
        {role && <p><strong>Your role: {role.label}</strong></p>}
        <p className="muted">{role?.next ?? 'Open Home to see what you can access in this workspace.'}</p>
        <Link to="/workspace" replace className="button button-dark full-button min-h-11">Open workspace Home</Link>
      </section>
    </main>;
  }

  const candidate = invitationToken(token.trim());
  const needsSignIn = !user || problem?.needsSignIn;

  return <main className="min-h-screen px-4 py-8 sm:py-16">
    <section className="panel mx-auto w-full max-w-md space-y-4 p-5 sm:p-8" aria-labelledby="invite-heading">
      <div className="eyebrow">WORKSPACE INVITATION</div>
      <h1 id="invite-heading" className="text-2xl font-semibold">Join your workspace</h1>
      <p className="muted">Use the email address that received this invitation.</p>
      {checkFailed ? <><p role="alert">We couldn’t check your sign-in. Your invitation is still here.</p><button type="button" className="button button-dark" onClick={retry}>Retry sign-in check</button></> : isLoading ? <p role="status">Checking your sign-in…</p> : <>
        {user?.email && <p className="text-sm break-all">Signed in as <strong>{user.email}</strong></p>}
        {problem && <p className="auth-error" role="alert">{problem.message}</p>}
        {candidate ? null : <p className="muted">Open the original invitation link, or enter the code from your invitation.</p>}
        <form className="form-stack" onSubmit={submit}>
          {manualEntry && <label className="field-wrap">
            <span className="field-label">Invitation code</span>
            <input className="field" value={token} autoComplete="off" autoCapitalize="none" spellCheck={false}
              maxLength={256} onChange={e => { setToken(e.target.value); setProblem(null); }} />
          </label>}
          {!needsSignIn && askName && <label className="field-wrap">
            <span className="field-label">Your name</span>
            <input className="field" value={name} required autoComplete="name" maxLength={MAX_NAME_LENGTH}
              placeholder="e.g. Chanda Mwale" onChange={e => setName(e.target.value)} />
            <small className="muted">Your team sees this next to the work you do.</small>
          </label>}
          {needsSignIn ? <button type="button" className="button button-dark full-button min-h-11"
            disabled={!candidate || busy} onClick={switchAccount}>{user ? 'Switch account' : 'Sign in with invited email'}</button> :
            <button type="submit" className="button button-dark full-button min-h-11" disabled={!candidate || busy || (askName && !name.trim())}>
              {busy ? 'Accepting invitation…' : 'Accept invitation'}
            </button>}
          {!!user && !needsSignIn && <button type="button" className="button button-light full-button min-h-11"
            disabled={!candidate || busy} onClick={switchAccount}>Switch account</button>}
        </form>
      </>}
      <Link to="/workspace" className="text-link" onClick={e => { if (busy) e.preventDefault(); else clearPendingInvitation(); }}>Back to Enerlectra</Link>
    </section>
  </main>;
}
