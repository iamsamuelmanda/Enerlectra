/**
 * Google stopped accepting the saved permission: only a person signing in again can fix it. A slow or
 * unreachable Google is not in this list, because asking someone to sign in again would not help.
 */
export const GOOGLE_SIGN_IN_AGAIN_CODES: ReadonlySet<string> = new Set([
  'CREDENTIAL_EXPIRED', 'CREDENTIAL_REVOKED', 'GOOGLE_REFRESH_FAILED', 'GOOGLE_REFRESH_TOKEN_MISSING',
]);

export function googleSignInNeeded(connection: { provider_key: string; status: string; sync_status?: string | null; last_error_code?: string | null }): boolean {
  return connection.provider_key === 'GOOGLE_WORKSPACE' && connection.status === 'ACTIVE' &&
    connection.sync_status === 'ERROR' && GOOGLE_SIGN_IN_AGAIN_CODES.has(connection.last_error_code ?? '');
}
