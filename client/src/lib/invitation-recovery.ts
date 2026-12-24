export const INVITATION_PATH = '/invitations/accept';
const key = 'enerlectra.invitationRecovery';
const lifetime = 30 * 60 * 1000;
type PendingInvitation = { token: string; resume: boolean; expiresAt: number };

export function invitationToken(value: string): string {
  // Current links use hex. Preserve the URL-safe token length supported by the API.
  return /^[A-Za-z0-9_-]{32,256}$/.test(value) ? value : '';
}
export function invitationFromHash(hash: string): string {
  try { return invitationToken(decodeURIComponent(hash.replace(/^#/, ''))); }
  catch { return ''; }
}
export function pendingInvitation(): PendingInvitation | null {
  try {
    const entry = JSON.parse(window.sessionStorage.getItem(key) ?? 'null') as PendingInvitation | null;
    if (entry && typeof entry.token === 'string' && invitationToken(entry.token) &&
        typeof entry.resume === 'boolean' && Number.isFinite(entry.expiresAt) &&
        entry.expiresAt > Date.now()) return entry;
    clearPendingInvitation();
  } catch { clearPendingInvitation(); }
  return null;
}
export function retainInvitation(token: string, resume: boolean): void {
  if (!invitationToken(token)) return;
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ token, resume, expiresAt: Date.now() + lifetime }));
  } catch { /* The original invitation can still be reopened. */ }
}
export function clearPendingInvitation(): void {
  try { window.sessionStorage.removeItem(key); } catch { /* optional browser storage */ }
}
export function invitationProblem(code: unknown, status: number): { message: string; needsSignIn?: boolean } {
  if (code === 'INVITATION_EMAIL_MISMATCH') return {
    message: 'This invitation was sent to a different email address. Switch to the account that received it, then try again.',
    needsSignIn: true,
  };
  if (status === 401) return { message: 'Your sign-in has expired. Sign in with the email address that received the invitation.', needsSignIn: true };
  if (status === 410) return { message: 'This invitation has expired or is no longer available. Ask your workspace administrator for a new one.' };
  if (code === 'ORGANIZATION_NOT_ACTIVE') return { message: 'This workspace is not active. Contact your workspace administrator.' };
  return { message: 'We couldn’t accept the invitation. Try again. If it still doesn’t work, ask your workspace administrator for a new link.' };
}
