// The server names each failure with a code such as INVITATION_ALREADY_PENDING. Code can act on it
// (ApiRequestError.code); people read a sentence instead.
const RAW_CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;

const plainMessages: Record<string, string> = {
  INVITATION_ALREADY_PENDING: 'This person already has an invitation waiting. Revoke it first if you need a new link.',
  INVITATION_NOT_FOUND: 'We couldn’t find that invitation. Refresh and try again.',
  INVITATION_NOT_PENDING: 'That invitation has already been used or revoked.',
  INVITATION_ROLE_NOT_ALLOWED: 'You can’t invite someone with that role.',
  MEMBER_ALREADY_PRESENT: 'This person is already in your workspace.',
  MEMBERSHIP_NOT_FOUND: 'We couldn’t find that person in this workspace, or your own access has changed. Refresh and try again.',
  MEMBERSHIP_ROLE_NOT_ALLOWED: 'You can’t give someone that role.',
  MEMBERSHIP_MANAGE_PERMISSION_REQUIRED: 'You need permission to manage the team. Ask your workspace administrator.',
  FINAL_OWNER_CANNOT_BE_REMOVED: 'A workspace needs at least one owner, so this person can’t be removed.',
  OWNER_ROLE_REQUIRES_TRANSFER: 'Ownership has to be transferred. It can’t be changed here.',
  ACTOR_INACTIVE: 'That account is not active.',
  ORGANIZATION_NOT_ACTIVE: 'This workspace is not active.',
};

export function apiErrorMessage(details: { error?: unknown; message?: unknown; code?: unknown } | null | undefined, status: number, fallback?: string): string {
  if (details?.error === 'AI_DAILY_QUOTA_EXCEEDED') return 'You have reached today’s limit for Ellie. Try again tomorrow.';
  if (typeof details?.code === 'string' && Object.prototype.hasOwnProperty.call(plainMessages, details.code)) return plainMessages[details.code];
  for (const text of [details?.error, details?.message]) {
    if (typeof text === 'string' && text.trim() && !RAW_CODE.test(text.trim())) return text;
  }
  if (status === 429) return 'Too many requests just now. Wait a minute and try again.';
  if (fallback) return fallback;
  if (status === 401) return 'Your session has expired. Sign in again.';
  if (status === 403) return 'You don’t have access to do that. Ask your workspace administrator.';
  return 'That didn’t work. Refresh and try again.';
}
