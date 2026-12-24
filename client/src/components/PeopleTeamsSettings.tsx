import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { getActiveOrganizationId } from '@/lib/api';
import { INVITABLE_WORKSPACE_ROLES, workspaceRoleDetails, ellieRoleAccessSummary } from '@/lib/workspace-role-presentation';
import toast from 'react-hot-toast';
import './people-management.css';
import { subscribeToVisibleRecordReads } from '@/lib/visible-record-revalidation';
import OrganizationTeamsSettings from './OrganizationTeamsSettings';
import OrganizationWorkRoutingSettings from './OrganizationWorkRoutingSettings';

type Member = {
  membershipId: string; actorId: string; name: string | null; email: string | null;
  actorStatus: string | null; membershipStatus: string;
  roles: { key: string; name: string; primary: boolean }[];
  createdAt: string; updatedAt: string;
};
type Directory = { organizationId: string; members: Member[] };
type RoleDefinition = { key: string; name: string; description: string | null; permissions: { key: string; description: string | null }[] };
type Invitation = { invitation_id: string; token: string; email: string; role_key: string; expires_at: string };
type PendingInvitation = { id: string; email: string; status: string; created_at: string; expires_at: string; accepted_at: string | null };
type MembershipScope = { organizationId: string; userId: string };

async function checkedSession(scope: MembershipScope) {
  const { data } = await supabase.auth.getSession();
  if (!data.session?.access_token) throw new Error('Your session expired. Sign in again.');
  if (data.session.user.id !== scope.userId || getActiveOrganizationId() !== scope.organizationId) {
    throw new Error('Your workspace or account changed. Reopen People for the right workspace.');
  }
  return data.session;
}

async function request<T>(scope: MembershipScope, path: string, init: RequestInit = {}): Promise<T> {
  const { access_token: token } = await checkedSession(scope);
  const response = await fetch('/api/organization/members' + path, {
    ...init,
    headers: { ...init.headers, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token,
      'X-Organization-ID': scope.organizationId },
  });
  const body = await response.json();
  await checkedSession(scope);
  if (!response.ok) throw new Error(body?.code || body?.error || 'Membership request failed');
  return body as T;
}

function isPendingInvitation(invitation:PendingInvitation) { return invitation.status==='PENDING' && Date.parse(invitation.expires_at)>Date.now(); }
function dateLabel(value:string,withTime=false) { const date=new Date(value);return Number.isNaN(date.getTime())?'Date unavailable':withTime?date.toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):date.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}); }
function humanStatus(value:string) {return value.toLowerCase().replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());}

export default function PeopleTeamsSettings({ organizationId, userId }: MembershipScope) {
  const [members, setMembers] = useState<Member[]>([]);
  const [roleDefinitions, setRoleDefinitions] = useState<RoleDefinition[]>([]);
  const [invitations, setInvitations] = useState<PendingInvitation[]>([]);
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [roleError, setRoleError] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [teamsOpened, setTeamsOpened] = useState(false);
  const [routingOpened, setRoutingOpened] = useState(false);
  const [teamRevision, setTeamRevision] = useState(0);
  const readVersion = useRef(0);
  const activeRead = useRef(false);
  const mutation = useRef(false);
  const [email, setEmail] = useState('');
  const [roleKey, setRoleKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [issued, setIssued] = useState<Invitation | null>(null);
  const [manualCopy, setManualCopy] = useState(false);
  const linkField = useRef<HTMLInputElement>(null);
  const invitationUrl = issued ? window.location.origin + '/invitations/accept#' + encodeURIComponent(issued.token) : '';

  const people = useCallback(<T,>(path: string, init?: RequestInit) =>
    request<T>({ organizationId, userId }, path, init), [organizationId, userId]);

  const load = useCallback(async () => {
    const version = ++readVersion.current;
    activeRead.current = true;
    setBusy(true); setLoadError(false); setRoleError(false);
    const [current, catalogue] = await Promise.allSettled([
      Promise.all([people<Directory>(''), people<{invitations:PendingInvitation[]}>('/invitations')]),
      people<{roles:RoleDefinition[]}>('/roles'),
    ]);
    if (version !== readVersion.current || getActiveOrganizationId() !== organizationId) return;
    if (current.status === 'fulfilled' && current.value[0].organizationId === organizationId && Array.isArray(current.value[0].members) && Array.isArray(current.value[1].invitations)) {
      const [directory, pending] = current.value;
      setMembers(directory.members || []); setInvitations(pending.invitations || []); setLoaded(true);
      setIssued(previous => {
        const saved = pending.invitations.find(item => item.id === previous?.invitation_id);
        return previous && (Date.parse(previous.expires_at) <= Date.now() || (saved && !isPendingInvitation(saved))) ? null : previous;
      });
    } else setLoadError(true);
    if (catalogue.status === 'fulfilled' && Array.isArray(catalogue.value.roles)) setRoleDefinitions(catalogue.value.roles);
    else { setRoleDefinitions([]); setRoleError(true); }
    activeRead.current = false; setBusy(false);
  }, [organizationId, people]);
  useEffect(() => {
    void load();
    const unsubscribe = subscribeToVisibleRecordReads({document,window,read:load,isSafe:()=>!mutation.current&&!activeRead.current});
    return () => { readVersion.current++; activeRead.current=false; unsubscribe(); };
  }, [load]);

  const invite = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceRoleDetails(roleKey) || mutation.current || !email.trim()) return;
    mutation.current=true; setSaving(true); setIssued(null); setManualCopy(false);
    try {
      const result = await people<{ invitation: Invitation; delivery: string }>('/invitations', {
        method: 'POST', body: JSON.stringify({ email: email.trim(), roleKey }),
      });
      setIssued(result.invitation); setEmail(''); setRoleKey(''); await load();
      toast.success('Invitation created. Email delivery is not configured.');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not create invitation'); }
    finally { mutation.current=false; setSaving(false); }
  };

  async function copyInvitation() {
    if (!issued || Date.parse(issued.expires_at)<=Date.now() || loadError) return;
    try { await checkedSession({ organizationId, userId }); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Reopen People before copying the link.'); return; }
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(invitationUrl);
      setManualCopy(false);
      toast.success('Invitation link copied');
    } catch {
      if (getActiveOrganizationId() !== organizationId) return;
      setManualCopy(true);
      linkField.current?.focus();
      linkField.current?.select();
    }
  }

  const revokeInvitation = async (invitation: PendingInvitation) => {
    if (mutation.current || !window.confirm('Revoke the pending invitation for ' + invitation.email + '?')) return;
    mutation.current=true; setSaving(true);
    try { await people('/invitations/' + encodeURIComponent(invitation.id) + '/revoke', { method: 'POST' }); setIssued(current=>current?.invitation_id === invitation.id ? null : current); toast.success('Invitation revoked.'); await load(); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Could not revoke invitation'); }
    finally { mutation.current=false; setSaving(false); }
  };

  const update = async (member: Member, operation: string, nextRole?: string) => {
    const person=member.name || member.email || 'this person';
    const question=operation==='ROLE' ? 'Change '+person+' to '+workspaceRoleDetails(nextRole)?.label+'?' : operation==='SUSPEND' ? 'Suspend access for '+person+'?' : operation==='REACTIVATE' ? 'Restore access for '+person+'?' : 'Revoke access for '+person+'? This cannot be undone from this screen.';
    if (mutation.current || !window.confirm(question)) return;
    mutation.current=true; setSaving(true);
    try {
      await people('/' + encodeURIComponent(member.membershipId), {
        method: 'PATCH', body: JSON.stringify({ operation, ...(nextRole ? { roleKey: nextRole } : {}) }),
      });
      toast.success('Membership updated.'); await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not update membership'); }
  };

  async function shareInvitation() {
    if (!issued || !navigator.share || loadError) return;
    try {
      await checkedSession({ organizationId, userId });
      if (Date.parse(issued.expires_at)<=Date.now()) { setIssued(null); return; }
      await navigator.share({title:'Invitation to Enerlectra',text:'Sign in with '+issued.email+' to accept your invitation.',url:invitationUrl});
    } catch (error) {
      if (error instanceof DOMException && error.name==='AbortError') return;
      toast.error('Could not open sharing. Copy the invitation link instead.');
    }
  }
  const pending = invitations.filter(isPendingInvitation);
  const history = invitations.filter(item=>!isPendingInvitation(item));
  const activeMembers = members.filter(member=>member.membershipStatus==='ACTIVE');
  const otherMembers = members.filter(member=>member.membershipStatus!=='ACTIVE');
  const invitationRow=(invitation:PendingInvitation)=><article className="member-row" key={invitation.id}>
    <div><b>{invitation.email}</b><p className="muted">Created {dateLabel(invitation.created_at)} · Expires {dateLabel(invitation.expires_at,true)}</p></div>
    <span className="muted">{invitation.status==='PENDING'&&!isPendingInvitation(invitation)?'Expired':humanStatus(invitation.status)}</span>
    {isPendingInvitation(invitation)&&<button type="button" className="button button-light" disabled={saving||busy||loadError} onClick={()=>void revokeInvitation(invitation)}>Revoke invitation</button>}
  </article>;
  const memberRow=(member:Member)=>{
    const owner=member.roles.some(role=>role.key==='OWNER');
    const name=member.name || member.email || 'Organisation member';
    const primary=member.roles.find(role=>role.primary)?.key || member.roles[0]?.key;
    return <article className="member-row" key={member.membershipId}>
      <div><b>{name}</b><p className="muted">{member.email && member.email!==name ? member.email+' · ' : ''}{member.roles.map(role=>role.name || role.key).join(', ') || 'No role'} · {humanStatus(member.membershipStatus)}</p></div>
      {!owner&&member.membershipStatus==='ACTIVE'&&<details><summary>Manage access</summary><div className="member-actions">
        <select aria-label={'Change role for '+(member.email || member.membershipId)} className="field" disabled={saving||busy||loadError} value={primary||''} onChange={e=>void update(member,'ROLE',e.target.value)}>
          {!INVITABLE_WORKSPACE_ROLES.some(key=>key===primary)&&<option value={primary||''} disabled>Current role</option>}
          {INVITABLE_WORKSPACE_ROLES.map(key=><option value={key} key={key}>{workspaceRoleDetails(key)?.label}</option>)}
        </select>
        <button type="button" className="button button-light" disabled={saving||busy||loadError} onClick={()=>void update(member,'SUSPEND')}>Suspend access</button>
        <button type="button" className="button button-light" disabled={saving||busy||loadError} onClick={()=>void update(member,'REVOKE')}>Revoke access</button>
      </div></details>}
      {!owner&&['SUSPENDED','REVOKED'].includes(member.membershipStatus)&&<button type="button" className="button button-light" disabled={saving||busy||loadError} onClick={()=>void update(member,'REACTIVATE')}>Restore access</button>}
      {owner&&<span className="muted">Owner · transfer separately</span>}
    </article>;
  };
  return <section className="panel people-settings people-management">
    <p className="muted">Invite people and choose what each person can see and do.</p>
    <div className="panel-head"><h3>People in this organisation</h3><button className="button button-dark" type="button" aria-expanded={inviteOpen} onClick={()=>setInviteOpen(value=>!value)}>{inviteOpen?'Close invitation':'Invite a person'}</button></div>
    {loadError&&<div role="alert"><p>{loaded?'Could not check the latest member list. Showing the last successful read.':'Could not load your team.'}</p><button className="button button-light" type="button" onClick={()=>void load()}>Try again</button></div>}
    {!loaded&&busy?<p role="status" className="muted">Loading members…</p>:loaded&&<><p className="muted">{activeMembers.length} active {activeMembers.length===1?'member':'members'}</p><div className="member-list">{activeMembers.map(memberRow)}</div>{otherMembers.length>0&&<details><summary>Inactive members ({otherMembers.length})</summary><div className="member-list">{otherMembers.map(memberRow)}</div></details>}</>}
    {inviteOpen&&<>
    <form className="form-stack" onSubmit={invite}>
      <h3>Invite a person</h3>
      <div className="form-grid">
        <label className="field-wrap"><span className="field-label">Email address</span><input className="field" type="email" required maxLength={320} value={email} onChange={e=>setEmail(e.target.value)} placeholder="person@company.com"/></label>
        <label className="field-wrap"><span className="field-label">Access role</span><select className="field" aria-label="Access role" value={roleKey} required aria-describedby="invite-role-help" onChange={e=>setRoleKey(e.target.value)}><option value="" disabled>Choose a role</option>{INVITABLE_WORKSPACE_ROLES.map(key=><option key={key} value={key}>{workspaceRoleDetails(key)?.label}</option>)}</select></label>
      </div>
      <div id="invite-role-help" className="muted" aria-live="polite">
        {roleKey ? <>
          <p>{roleKey === 'VIEWER' ? 'Choose Viewer for read-only access, not for someone who needs to update records.' : workspaceRoleDetails(roleKey)?.next}</p>
          <p>{busy && !roleDefinitions.length ? 'Checking Ellie access for this role…' : ellieRoleAccessSummary(roleDefinitions.find(role=>role.key === roleKey)?.permissions)}</p>
        </> : <p>Choose the role that fits the work this person needs to do.</p>}
      </div>
      <button className="button button-dark" disabled={saving || !roleKey || !email.trim()}>{saving ? 'Creating invitation…' : 'Create invitation'}</button>
    </form>
    </>}
    {issued && <div className="notice invitation-result"><b>{workspaceRoleDetails(issued.role_key)?.label ? workspaceRoleDetails(issued.role_key)?.label + ' invitation created. Not emailed.' : 'Invitation created. Not emailed.'}</b><p className="muted">Email delivery is not configured. Share this one-time link privately with {issued.email}. They need to sign in with that address. It expires {new Date(issued.expires_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}.</p><label className="field-wrap"><span className="field-label">Invitation link</span><input className="field" ref={linkField} value={invitationUrl} readOnly autoComplete="off" spellCheck={false} /></label>{typeof navigator.share==='function'&&<button type="button" className="button button-dark" onClick={()=>void shareInvitation()}>Share invitation</button>}<button type="button" className="button button-light" onClick={()=>void copyInvitation()}>Copy invitation link</button>{manualCopy&&<p className="muted" role="status">Couldn’t copy automatically. Copy the selected link, then share it privately.</p>}</div>}

    <div className="panel-head"><h3>Invitations awaiting acceptance</h3>{loaded&&<span className="muted">{pending.length} pending</span>}</div>
    {loaded&&(pending.length===0?<p className="muted">No pending invitations.</p>:<div className="member-list">{pending.map(invitationRow)}</div>)}
    {history.length>0&&<details><summary>Invitation history ({history.length})</summary><div className="member-list">{history.map(invitationRow)}</div></details>}
    <details><summary>Role permissions</summary><p className="muted">What each role can see and do. Choose the right access when inviting somebody.</p>
      {roleError?<p role="alert">Could not check role permissions. <button type="button" className="button button-light" onClick={()=>void load()}>Try again</button></p>:busy&&!roleDefinitions.length?<p role="status">Checking role permissions…</p>:roleDefinitions.length?<div className="role-permission-grid">{roleDefinitions.map(role=><article className="role-permission-card" key={role.key}>
        <h4>{role.name}</h4><p className="muted">{role.description || role.key}</p><details><summary>View permissions</summary><ul>{role.permissions.map(permission=><li key={permission.key}><b>{permission.key}</b>{permission.description?<small className="muted"> · {permission.description}</small>:null}</li>)}</ul></details>
      </article>)}</div>:<p className="muted">No role definitions were returned.</p>}
    </details>
    <details onToggle={event=>{if(event.currentTarget.open)setTeamsOpened(true);}}><summary>Teams</summary>{teamsOpened&&<OrganizationTeamsSettings onChanged={()=>setTeamRevision(value=>value+1)}/>}</details>
    <details onToggle={event=>{if(event.currentTarget.open)setRoutingOpened(true);}}><summary>Automatic work routing</summary>{routingOpened&&<OrganizationWorkRoutingSettings refreshRevision={teamRevision}/>}</details>
  </section>;
}
