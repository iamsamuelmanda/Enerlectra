import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { getActiveOrganizationId } from '@/lib/api';
import { apiErrorMessage } from '@/lib/api-error-message';
import {
  INVITABLE_WORKSPACE_ROLES,
  ellieRoleAccessSummary,
  workspaceRoleDetails,
  workspaceRoleOptions,
} from '@/lib/workspace-role-presentation';
import { roleBlueprintForKey, type TeamStructure } from '@/lib/operating-model-blueprints';
import toast from 'react-hot-toast';
import OrganizationTeamsSettings from './OrganizationTeamsSettings';
import OrganizationWorkRoutingSettings from './OrganizationWorkRoutingSettings';

type Member = {
  membershipId: string;
  actorId: string;
  name: string | null;
  email: string | null;
  actorStatus: string | null;
  membershipStatus: string;
  roles: { key: string; name: string; primary: boolean }[];
  createdAt: string;
  updatedAt: string;
};
type Directory = { organizationId: string; members: Member[] };
type RoleDefinition = {
  key: string;
  name: string;
  description: string | null;
  permissions: { key: string; description: string | null }[];
};
type Invitation = { invitation_id: string; token: string; email: string; role_key: string; expires_at: string };
type PendingInvitation = { id: string; email: string; status: string; created_at: string; expires_at: string; accepted_at: string | null };
type MembershipScope = {
  organizationId: string;
  userId: string;
  businessModels?: readonly string[];
  teamStructure?: TeamStructure;
  plannedRoles?: readonly string[];
};

async function checkedSession(scope: { organizationId: string; userId: string }) {
  const { data } = await supabase.auth.getSession();
  if (!data.session?.access_token) throw new Error('Your session expired. Sign in again.');
  if (data.session.user.id !== scope.userId || getActiveOrganizationId() !== scope.organizationId) {
    throw new Error('Your workspace or account changed. Reopen People for the right workspace.');
  }
  return data.session;
}

async function request<T>(scope: { organizationId: string; userId: string }, path: string, init: RequestInit = {}): Promise<T> {
  const { access_token: token } = await checkedSession(scope);
  const response = await fetch('/api/organization/members' + path, {
    ...init,
    headers: {
      ...init.headers,
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      'X-Organization-ID': scope.organizationId,
    },
  });
  const body = await response.json();
  await checkedSession(scope);
  if (!response.ok) throw new Error(apiErrorMessage(body, response.status));
  return body as T;
}

export default function PeopleTeamsSettings({
  organizationId,
  userId,
  businessModels = [],
  teamStructure = 'TEAM',
  plannedRoles = [],
}: MembershipScope) {
  const [members, setMembers] = useState<Member[]>([]);
  const [roleDefinitions, setRoleDefinitions] = useState<RoleDefinition[]>([]);
  const [invitations, setInvitations] = useState<PendingInvitation[]>([]);
  const [busy, setBusy] = useState(true);
  const [email, setEmail] = useState('');
  const [roleKey, setRoleKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [issued, setIssued] = useState<Invitation | null>(null);
  const [manualCopy, setManualCopy] = useState(false);
  const linkField = useRef<HTMLInputElement>(null);
  const invitationUrl = issued ? window.location.origin + '/invitations/accept#' + encodeURIComponent(issued.token) : '';

  const modelRoles = workspaceRoleOptions(businessModels, teamStructure);
  const roleLabel = (key: string, fallback?: string) =>
    roleBlueprintForKey(key, businessModels, teamStructure)?.label ?? fallback ?? key;
  const selectedRoleDetail = workspaceRoleDetails(roleKey, businessModels, teamStructure);

  const people = useCallback(
    <T,>(path: string, init?: RequestInit) => request<T>({ organizationId, userId }, path, init),
    [organizationId, userId],
  );

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [directory, pending] = await Promise.all([
        people<Directory>(''),
        people<{ invitations: PendingInvitation[] }>('/invitations'),
      ]);
      if (directory.organizationId !== organizationId) throw new Error('Could not confirm which workspace these members belong to.');
      setMembers(directory.members || []);
      setInvitations(pending.invitations || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load members');
    }
    try {
      const catalogue = await people<{ roles: RoleDefinition[] }>('/roles');
      setRoleDefinitions(catalogue.roles || []);
    } catch (error) {
      setRoleDefinitions([]);
      toast.error(error instanceof Error ? error.message : 'Could not load role permissions');
    } finally {
      setBusy(false);
    }
  }, [organizationId, people]);

  useEffect(() => {
    void load();
  }, [load]);

  const invite = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceRoleDetails(roleKey, businessModels, teamStructure)) return;
    setSaving(true);
    setIssued(null);
    setManualCopy(false);
    try {
      const result = await people<{ invitation: Invitation; delivery: string }>('/invitations', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), roleKey }),
      });
      setIssued(result.invitation);
      setEmail('');
      setRoleKey('');
      await load();
      toast.success('Invitation created. Email delivery is not configured.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not create invitation');
    } finally {
      setSaving(false);
    }
  };

  async function copyInvitation() {
    try {
      await checkedSession({ organizationId, userId });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Reopen People before copying the link.');
      return;
    }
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
    if (!window.confirm('Revoke the pending invitation for ' + invitation.email + '?')) return;
    try {
      await people('/invitations/' + encodeURIComponent(invitation.id) + '/revoke', { method: 'POST' });
      setIssued(current => (current?.invitation_id === invitation.id ? null : current));
      toast.success('Invitation revoked.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not revoke invitation');
    }
  };

  const confirmations: Record<string, string> = {
    REVOKE: 'Remove this person from the workspace? They lose access straight away.',
    SUSPEND: 'Suspend this person? They can’t open the workspace until you reactivate them.',
    REACTIVATE: 'Give this person access to the workspace again?',
  };
  const update = async (member: Member, operation: string, nextRole?: string) => {
    if (!window.confirm(confirmations[operation] ?? 'Change this person’s role?')) return;
    try {
      await people('/' + encodeURIComponent(member.membershipId), {
        method: 'PATCH',
        body: JSON.stringify({ operation, ...(nextRole ? { roleKey: nextRole } : {}) }),
      });
      toast.success('Membership updated.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update membership');
    }
  };

  // Someone who joined is in the team list; Ellie's own system identities are not roles you can give a person.
  const shownInvitations = invitations.filter(item => item.status !== 'ACCEPTED');
  const peopleRoles = roleDefinitions.filter(role => !role.key.startsWith('ELLIE_'));
  return (
    <section className="panel people-settings">
      <p className="muted">
        Invite people and choose what each of them can see and do.
        {plannedRoles.length > 0 && (
          <> Planned during setup: {plannedRoles.map(key => roleLabel(key)).join(', ')}.</>
        )}
      </p>
      <form className="form-stack" onSubmit={invite}>
        <h3>Invite a person</h3>
        <div className="form-grid">
          <label className="field-wrap">
            <span className="field-label">Email address</span>
            <input
              className="field"
              type="email"
              required
              maxLength={320}
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="person@company.com"
            />
          </label>
          <label className="field-wrap">
            <span className="field-label">Access role</span>
            <select
              className="field"
              value={roleKey}
              required
              aria-describedby="invite-role-help"
              onChange={e => setRoleKey(e.target.value)}
            >
              <option value="" disabled>Choose a role</option>
              {INVITABLE_WORKSPACE_ROLES.map(key => (
                <option key={key} value={key}>
                  {workspaceRoleDetails(key, businessModels, teamStructure)?.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div id="invite-role-help" className="muted" aria-live="polite">
          {roleKey ? (
            <>
              <p>{selectedRoleDetail?.summary}</p>
              <p>
                {busy && !roleDefinitions.length
                  ? 'Checking Ellie access for this role…'
                  : ellieRoleAccessSummary(roleDefinitions.find(role => role.key === roleKey)?.permissions)}
              </p>
            </>
          ) : (
            <p>Choose the role that fits the work this person needs to do.</p>
          )}
        </div>
        <button className="button button-dark" disabled={saving || !roleKey}>
          {saving ? 'Creating invitation…' : 'Create invitation'}
        </button>
      </form>

      {issued && (
        <div className="notice invitation-result">
          <b>
            {workspaceRoleDetails(issued.role_key, businessModels, teamStructure)?.label
              ? workspaceRoleDetails(issued.role_key, businessModels, teamStructure)?.label + ' invitation created. Not emailed.'
              : 'Invitation created. Not emailed.'}
          </b>
          <p className="muted">
            Email delivery is not configured. Share this one-time link privately with {issued.email}. They need to sign in with that address. It expires{' '}
            {new Date(issued.expires_at).toLocaleString('en-GB', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
            .
          </p>
          <label className="field-wrap">
            <span className="field-label">Invitation link</span>
            <input className="field" ref={linkField} value={invitationUrl} readOnly autoComplete="off" spellCheck={false} />
          </label>
          <button type="button" className="button button-light" onClick={() => void copyInvitation()}>
            Copy invitation link
          </button>
          {manualCopy && (
            <p className="muted" role="status">
              Couldn’t copy automatically. Copy the selected link, then share it privately.
            </p>
          )}
        </div>
      )}

      <div className="panel-head">
        <div><h3>Invitations</h3></div>
        <span className="muted">
          {invitations.filter(item => item.status === 'PENDING' && new Date(item.expires_at).getTime() > Date.now()).length} waiting
        </span>
      </div>
      {shownInvitations.length === 0 ? (
        <p className="muted">No one is waiting to join.</p>
      ) : (
        <div className="member-list">
          {shownInvitations.map(invitation => {
            const expired = invitation.status === 'PENDING' && new Date(invitation.expires_at).getTime() <= Date.now();
            const status = expired ? 'Expired' : ({ PENDING: 'Waiting', ACCEPTED: 'Joined', REVOKED: 'Revoked', EXPIRED: 'Expired' } as Record<string, string>)[invitation.status] ?? invitation.status;
            return (
              <article className="member-row" key={invitation.id}>
                <div>
                  <b>{invitation.email}</b>
                  <p className="muted">
                    Created{' '}
                    {new Date(invitation.created_at).toLocaleDateString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })}{' '}
                    · Expires{' '}
                    {new Date(invitation.expires_at).toLocaleString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                </div>
                <span className="muted">{status}</span>{' '}
                {invitation.status === 'PENDING' && !expired && (
                  <button type="button" className="button button-light" onClick={() => void revokeInvitation(invitation)}>
                    Revoke invitation
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}

      <div className="panel-head">
        <div>
          <h3>Role permissions</h3>
          <p className="muted">What each role can see and do. You choose a role when you invite someone.</p>
        </div>
      </div>
      {peopleRoles.length ? (
        <div className="role-permission-grid">
          {peopleRoles.map(role => {
            const blueprint = roleBlueprintForKey(role.key, businessModels, teamStructure);
            return (
              <article className="role-permission-card" key={role.key}>
                <h4>{blueprint?.label ?? role.name}</h4>
                <p className="muted">{blueprint?.summary ?? role.description ?? role.key}</p>
                <span className="muted">{role.permissions.length} {role.permissions.length === 1 ? 'permission' : 'permissions'}</span>
                <details>
                  <summary>View permissions</summary>
                  <ul>
                    {role.permissions.map(permission => (
                      <li key={permission.key}>{permission.description || permission.key.replaceAll('.', ' ').replaceAll('_', ' ')}</li>
                    ))}
                  </ul>
                </details>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="muted">No role definitions were returned.</p>
      )}

      <div className="panel-head">
        <div><h3>People in this organisation</h3></div>
        <button type="button" className="button button-light" onClick={() => void load()} disabled={busy}>
          Refresh
        </button>
      </div>
      {busy ? (
        <p className="muted">Loading members…</p>
      ) : members.length === 0 ? (
        <p className="muted">No memberships were returned for this organization.</p>
      ) : (
        <div className="member-list">
          {members.map(member => {
            const owner = member.roles.some(role => role.key === 'OWNER');
            return (
              <article className="member-row" key={member.membershipId}>
                <div>
                  <b>{member.name || member.email || 'Organization member'}</b>
                  <p className="muted">
                    {member.email || 'No email recorded'} ·{' '}
                    {member.roles.map(role => roleLabel(role.key, role.name)).join(', ') || 'No role'} · {member.membershipStatus}
                  </p>
                </div>
                {!owner && member.membershipStatus === 'ACTIVE' && (
                  <div className="member-actions">
                    <select
                      aria-label={'Change role for ' + (member.email || member.membershipId)}
                      className="field"
                      value={member.roles.find(role => role.primary)?.key || member.roles[0]?.key || 'OPERATOR'}
                      onChange={e => void update(member, 'ROLE', e.target.value)}
                    >
                      {modelRoles.map(option => (
                        <option key={option.role} value={option.role}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <button type="button" className="button button-light" onClick={() => void update(member, 'SUSPEND')}>
                      Suspend
                    </button>
                    <button type="button" className="button button-light" onClick={() => void update(member, 'REVOKE')}>
                      Revoke
                    </button>
                  </div>
                )}
                {!owner && ['SUSPENDED', 'REVOKED'].includes(member.membershipStatus) && (
                  <button type="button" className="button button-light" onClick={() => void update(member, 'REACTIVATE')}>
                    Reactivate membership
                  </button>
                )}
                {owner && <span className="muted">{roleLabel('OWNER', 'Owner')} · transfer separately</span>}
              </article>
            );
          })}
        </div>
      )}
      <OrganizationTeamsSettings />
      <OrganizationWorkRoutingSettings />
    </section>
  );
}
