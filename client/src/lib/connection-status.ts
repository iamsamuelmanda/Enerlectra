export type ConnectionStatusInput = {
  status: string;
  provider_key: string;
  sync_status: string | null;
  last_error_code: string | null;
  last_event_at?: string | null;
  configuration?: Record<string, unknown> | null;
  authorization_required?: boolean;
};

const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const SHEETS_READ_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

/** Google ended the saved permission. Only signing in again fixes it; trying to sync again does not. */
export const GOOGLE_SIGN_IN_AGAIN_CODES: ReadonlySet<string> = new Set([
  'CREDENTIAL_EXPIRED', 'CREDENTIAL_REVOKED', 'GOOGLE_REFRESH_FAILED', 'GOOGLE_REFRESH_TOKEN_MISSING',
]);
export function googleSignInNeeded(connection: ConnectionStatusInput): boolean {
  return connection.provider_key === 'GOOGLE_WORKSPACE' && connection.status === 'ACTIVE' &&
    connection.sync_status === 'ERROR' && GOOGLE_SIGN_IN_AGAIN_CODES.has(connection.last_error_code ?? '');
}

function hasOnlySheetsAccess(connection: ConnectionStatusInput): boolean {
  const scopes = connection.configuration?.granted_provider_scopes;
  return Array.isArray(scopes) && scopes.includes(SHEETS_READ_SCOPE) && !scopes.includes(GMAIL_READ_SCOPE);
}

function hasAccountIdentity(connection: ConnectionStatusInput): boolean {
  const identity = connection.configuration?.provider_identity;
  return Boolean(identity && typeof identity === 'object');
}

export function connectionStatusLabel(connection: ConnectionStatusInput): string {
  if (connection.status === 'REVOKED') return 'Disconnected';
  if (connection.status === 'SUSPENDED') return 'Paused';

  if (connection.provider_key === 'PHONE_SMS_GATEWAY') {
    if (connection.authorization_required || connection.sync_status === 'PENDING_AUTH') return 'Connect your phone';
    const heartbeat = connection.configuration?.heartbeat === true;
    const times = [Date.parse(String(connection.last_event_at ?? '')), Date.parse(String(connection.configuration?.heartbeat_since ?? ''))].filter(Number.isFinite);
    if (heartbeat && times.length && Date.now() - Math.max(...times) > 30 * 60_000) return 'Phone offline · not syncing';
    return connection.configuration?.live_verification ? 'Ready to send SMS' : 'Connected · send the live test';
  }
  if (connection.provider_key === 'AFRICAS_TALKING_SMS') {
    if (connection.authorization_required || connection.sync_status === 'PENDING_AUTH') return 'Add your API key';
    if (connection.status === 'ACTIVE' && connection.sync_status === 'CONNECTED') {
      return connection.configuration?.environment === 'live' ? 'Ready to send SMS' : 'Ready to send SMS · test sandbox';
    }
    return 'Setup in progress';
  }
  if (connection.provider_key === 'PAWAPAY_MOBILE_MONEY') {
    if (connection.authorization_required) return 'Add your API token';
    if (connection.configuration?.account_verified !== true) return 'Token not checked yet';
    return connection.configuration?.environment === 'production' ? 'Ready to request payments' : 'Ready · test money only';
  }
  if (connection.authorization_required) return 'Finish sign-in';

  const google = connection.provider_key === 'GOOGLE_WORKSPACE';
  const identity = hasAccountIdentity(connection);
  const error = connection.last_error_code;

  if (google && identity) {
    // Pending consent can retain an earlier sync error from the existing account.
    if (connection.sync_status === 'PENDING_AUTH') return 'Google sign-in not finished';
    if (googleSignInNeeded(connection)) return 'Google access ended';
    if (error === 'GOOGLE_GMAIL_API_NOT_ENABLED') return 'Connected · Gmail needs setting up';
    if (error === 'GOOGLE_GMAIL_ACCOUNT_NOT_ENABLED') return 'Connected · Gmail unavailable';
    if (error === 'GOOGLE_ACCESS_BLOCKED_BY_ADMIN') return 'Connected · your Google administrator must approve this';
    if (error || ['ERROR', 'DEGRADED'].includes(connection.sync_status ?? '')) return 'Connected · needs attention';
    if (hasOnlySheetsAccess(connection)) return 'Connected · Google Sheets ready';
    if (connection.sync_status === 'HEALTHY') return 'Connected · Gmail ready';
    if (connection.sync_status === 'CONNECTED') return 'Connected · getting your messages';
    return 'Connected';
  }

  if (identity && (error || ['ERROR', 'DEGRADED'].includes(connection.sync_status ?? ''))) return 'Account connected · sync needs attention';
  if (connection.status === 'ACTIVE' && connection.sync_status === 'HEALTHY' && !error && (identity || connection.provider_key === 'WHATSAPP_BUSINESS')) return 'Account connected · sync ready';
  if (connection.sync_status === 'PENDING_AUTH') return 'Finish sign-in';
  if (connection.status === 'ACTIVE' && connection.sync_status === 'CONNECTED') return 'Account linked · first sync needed';
  if (error || connection.sync_status === 'ERROR' || connection.sync_status === 'DEGRADED') return 'Needs attention';
  if (connection.status === 'ACTIVE') return 'Setup in progress';
  return 'Not connected';
}

export function connectionStatusDetail(connection: ConnectionStatusInput): string {
  if (connection.status === 'SUSPENDED') return 'This connection is paused. Resume it when your team is ready to use it.';
  if (connection.status === 'REVOKED') return 'This account has been disconnected from Enerlectra.';
  if (connection.provider_key === 'PHONE_SMS_GATEWAY') {
    if (connection.authorization_required || connection.sync_status === 'PENDING_AUTH') return 'Enter the username and password shown in the SMS Gateway app on your business phone.';
    return 'Reminders and texts go out from your business SIM. Replies from customers show on their records.';
  }
  if (connection.provider_key === 'AFRICAS_TALKING_SMS') {
    if (connection.authorization_required || connection.sync_status === 'PENDING_AUTH') return "Enter your Africa's Talking username and API key to start sending.";
    return connection.configuration?.environment === 'live'
      ? 'Payment reminders and warranty notices go to customers by SMS from your Africa’s Talking account.'
      : 'Messages go to the Africa’s Talking test sandbox only. Switch to live once your sender ID is approved.';
  }
  if (connection.provider_key === 'PAWAPAY_MOBILE_MONEY') {
    if (connection.authorization_required) return 'Add the API token from your pawaPay account to start requesting payments.';
    if (connection.configuration?.account_verified !== true) return 'pawaPay has not confirmed the saved token yet. Check it before requesting payments.';
    return connection.configuration?.environment === 'production'
      ? 'Customers can pay you by mobile money through your own pawaPay account.'
      : 'This is a pawaPay test account. No real money moves until you add a live token.';
  }
  if (connection.authorization_required) return 'Finish signing in before this tool can read records.';
  if (connection.provider_key === 'GOOGLE_WORKSPACE' && connection.sync_status === 'PENDING_AUTH') {
    return hasAccountIdentity(connection)
      ? 'Your earlier Google connection is still linked. The latest access update didn’t finish, so earlier sync errors don’t confirm the current setup.'
      : 'Finish Google sign-in to connect an account. Gmail hasn’t been checked yet.';
  }
  const code = connection.last_error_code ?? '';
  if (code === 'GOOGLE_GMAIL_API_NOT_ENABLED') return 'At the last sync, Google reported that Gmail was switched off by a setting on Enerlectra’s side, not yours. Try syncing again. If it still fails, email hello@enerlectra.com.';
  if (code === 'GOOGLE_GMAIL_ACCOUNT_NOT_ENABLED') return 'Google reports that Gmail is unavailable for this account. Ask your Workspace administrator to check Gmail access, then sync again.';
  if (code === 'GOOGLE_GMAIL_SCOPE_REQUIRED') return 'Gmail read access has not been approved for this account. Choose Review Google access and approve Gmail messages (read only).';
  if (code === 'GOOGLE_DRIVE_API_NOT_ENABLED') return 'Google turned down access to Drive because of a setting on Enerlectra’s side, not yours. Email hello@enerlectra.com.';
  if (code === 'GOOGLE_SHEETS_API_NOT_ENABLED') return 'Google turned down access to Sheets because of a setting on Enerlectra’s side, not yours. Email hello@enerlectra.com.';
  if (code === 'GOOGLE_ACCESS_BLOCKED_BY_ADMIN') return 'Your Workspace policy blocks Enerlectra. Ask your administrator to allow this app.';
  if (GOOGLE_SIGN_IN_AGAIN_CODES.has(code)) return 'Google has ended Enerlectra’s access, so new email isn’t coming in. Email already here is safe.';
  if (connection.sync_status === 'PENDING_AUTH' && hasAccountIdentity(connection)) return 'Your Google account remains linked. A previous access update did not finish; try syncing with the existing access or review Google access again.';
  if (connection.sync_status === 'PENDING_AUTH') return 'Finish signing in with the account your organisation wants to connect.';
  if (connection.sync_status === 'HEALTHY') return 'This connection is working and its supported records have synchronized.';
  if (connection.sync_status === 'CONNECTED') return 'The account is linked. Its first synchronization has not been verified yet.';
  if (connection.configuration?.provider_identity) return 'The account is linked, but its latest synchronization needs attention. Try again after reviewing this message.';
  return 'Follow the setup steps for this service. Enerlectra will show whether account access and synchronization are ready.';
}

export function connectionScopeLabel(scope: unknown): string {
  if (typeof scope !== 'string') return 'Other approved access';
  const known: Record<string, string> = {
    openid: 'Google account sign-in',
    email: 'Google account email address',
    profile: 'Basic Google profile',
    'https://www.googleapis.com/auth/userinfo.email': 'Google account email address',
    'https://www.googleapis.com/auth/userinfo.profile': 'Basic Google profile',
    'https://www.googleapis.com/auth/gmail.readonly': 'Gmail messages · read only',
    'https://www.googleapis.com/auth/drive.metadata.readonly': 'Drive file details · read only',
    'https://www.googleapis.com/auth/drive.readonly': 'Google Drive files · read only',
    'https://www.googleapis.com/auth/drive.file': 'Files selected for Enerlectra',
    'https://www.googleapis.com/auth/calendar.events.owned': 'Your Google calendars · see and plan',
    'https://www.googleapis.com/auth/gmail.send': 'Gmail · send email',
    'https://www.googleapis.com/auth/spreadsheets.readonly': 'Google Sheets · read',
  };
  return known[scope] ?? `Other approved access: ${scope}`;
}

export function gmailSetupRequired(connection: { missingRequirements: string[]; syncStatus: string | null }): boolean {
  // Older servers may only send PENDING_AUTH. A healthy, published Gmail
  // capability bypasses this fallback in the reader.
  return connection.missingRequirements.includes('PROVIDER_AUTHORIZATION_REQUIRED') || connection.syncStatus === 'PENDING_AUTH';
}

export function connectedReaderError(error: unknown): string {
  if ((error as { code?: unknown } | null)?.code === 'INTEGRATION_CREDENTIALS_MISSING') {
    return 'Finish Google sign-in in Settings, Connections, before getting messages.';
  }
  return 'Could not load messages. Check it in Settings, Connections, then try again.';
}

/** Received history remains readable while an authorized import is pending or degraded. */
export function canOpenWhatsAppHistory(connection: ConnectionStatusInput & { access_scopes?: { read?: boolean } }): boolean {
  return connection.provider_key === 'WHATSAPP_BUSINESS' && connection.status === 'ACTIVE' &&
    connection.authorization_required === false && connection.access_scopes?.read === true;
}

/** Keep the reader and explicit sync out of an unfinished or Sheets-only setup. */
export function canOpenGmailReader(connection: ConnectionStatusInput & { access_scopes?: { read?: boolean } }): boolean {
  const scopes = connection.configuration?.granted_provider_scopes;
  return connection.provider_key === 'GOOGLE_WORKSPACE' && connection.status === 'ACTIVE' &&
    !connection.authorization_required && connection.access_scopes?.read !== false &&
    hasAccountIdentity(connection) &&
    (!Array.isArray(scopes) || scopes.includes(GMAIL_READ_SCOPE));
}

/** Label the account separately from the individual provider capabilities. */
export function googleAccountAccessLabel(connection: ConnectionStatusInput): string {
  if (connection.status === 'REVOKED') return 'Disconnected';
  if (connection.status === 'SUSPENDED') return 'Paused';
  if (googleSignInNeeded(connection)) return 'Google access ended';
  if (!hasAccountIdentity(connection) || connection.authorization_required) return 'Sign-in not finished';
  if (connection.sync_status === 'PENDING_AUTH') return 'Account linked · access update unfinished';
  if (connection.last_error_code || ['ERROR', 'DEGRADED'].includes(connection.sync_status ?? '')) return 'Account linked · needs attention';
  return 'Account linked';
}

/** Never display provider error bodies or unverified messages to the user. */
export function googleCompletionFailure(error: unknown): { message: string; canCheck: boolean } {
  switch ((error as {code?: unknown}|null)?.code) {
    case 'GOOGLE_CALENDAR_CONSENT_MISMATCH': return {message:'Google Calendar access was not confirmed. Use the same account and keep existing permissions selected when adding Calendar.',canCheck:false};
    case 'GMAIL_SEND_CONSENT_MISMATCH': return {message:'Gmail sending access was not confirmed. Use the same account and keep existing permissions selected when allowing sending.',canCheck:false};
    case 'GOOGLE_SHEETS_CONSENT_MISMATCH': return {message:'Spreadsheet read access was not confirmed. Use the same account and approve the requested read access.',canCheck:false};
    case 'GOOGLE_RETURN_NOT_CURRENT': return {message:'This Google connection attempt has expired or belongs to another session. Return to the account below to start a new authorization.',canCheck:false};
    case 'GOOGLE_DATA_USE_NOTICE_REQUIRED': return {message:'Review how Enerlectra uses Google data before starting a new authorization.',canCheck:false};
    case 'GOOGLE_RETURN_RETRY_REQUIRED':
    case 'GOOGLE_OAUTH_CALLBACK_FAILED': return {message:'Google did not finish this access update. No new access is confirmed. Review the existing account below before trying again.',canCheck:false};
    case 'GOOGLE_RETURN_STILL_FINISHING': return {message:'Google authorization is still finishing. Check connection status shortly; do not start another sign-in.',canCheck:true};
    default: return {message:'The access update has not been confirmed. Check connection status before starting another sign-in.',canCheck:true};
  }
}

/** Tell the user about the known permissions retained alongside a new request. */
export function googleConsentCapabilities(requested: readonly string[], granted: unknown): string[] {
  const known: Record<string,string> = {
    'https://www.googleapis.com/auth/gmail.readonly':'gmail_read',
    'https://www.googleapis.com/auth/gmail.send':'gmail_send',
    'https://www.googleapis.com/auth/spreadsheets.readonly':'sheets_read',
    'https://www.googleapis.com/auth/calendar.events.owned':'calendar',
  };
  return [...new Set([...requested, ...(Array.isArray(granted)?granted.flatMap(scope=>typeof scope==='string'&&Object.prototype.hasOwnProperty.call(known,scope)?[known[scope]]:[]):[])])];
}
