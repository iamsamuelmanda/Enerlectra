import test from 'node:test';
import assert from 'node:assert/strict';
import { canOpenGmailReader, canOpenWhatsAppHistory, connectionScopeLabel, connectionStatusDetail, connectionStatusLabel } from '../client/src/lib/connection-status.ts';

const google = (overrides = {}) => ({
  status: 'ACTIVE',
  provider_key: 'GOOGLE_WORKSPACE',
  sync_status: 'PENDING_AUTH',
  last_error_code: 'GOOGLE_GMAIL_API_NOT_ENABLED',
  configuration: { provider_identity: { email: 'account@example.com' } },
  ...overrides,
});

test('Google account identity is not mislabeled as a failed sign-in when Gmail setup fails', () => {
  const syncFailed = google({ sync_status: 'DEGRADED' });
  assert.equal(connectionStatusLabel(syncFailed), 'Connected · Gmail needs setting up');
  assert.match(connectionStatusDetail(syncFailed), /At the last sync, Google reported/);
  assert.doesNotMatch(connectionStatusDetail(syncFailed), /Workspace administrator/);
});

test('pending Google consent is not presented as a new Gmail API failure', () => {
  assert.equal(connectionStatusLabel(google()), 'Google sign-in not finished');
  assert.match(connectionStatusDetail(google()), /latest access update didn’t finish/);
  assert.doesNotMatch(connectionStatusDetail(google()), /Gmail API was disabled/);
  const noAccount = google({ configuration: null, last_error_code: null });
  assert.equal(connectionStatusLabel(noAccount), 'Finish sign-in');
  assert.match(connectionStatusDetail(noAccount), /Gmail hasn’t been checked yet/);
});

test('connected-tool statuses use the same account and sync language across providers', () => {
  assert.equal(connectionStatusLabel(google({ last_error_code: null, sync_status: 'HEALTHY' })), 'Connected · Gmail ready');
  assert.equal(connectionStatusLabel(google({ provider_key: 'WHATSAPP_BUSINESS', last_error_code: null, sync_status: 'HEALTHY' })), 'Account connected · sync ready');
  assert.equal(connectionStatusLabel(google({ configuration: null, last_error_code: null, sync_status: 'PENDING_AUTH' })), 'Finish sign-in');
});

test('approved Google scopes are summarized in plain language', () => {
  assert.equal(connectionScopeLabel('https://www.googleapis.com/auth/gmail.readonly'), 'Gmail messages · read only');
  assert.equal(connectionScopeLabel('https://www.googleapis.com/auth/userinfo.email'), 'Google account email address');
  assert.equal(connectionScopeLabel('https://www.googleapis.com/auth/spreadsheets.readonly'), 'Google Sheets · read');
});

test('missing provider credentials override an active row or stale ready label', () => {
  for (const provider_key of ['GOOGLE_WORKSPACE', 'WHATSAPP_BUSINESS']) {
    const connection = google({ provider_key, sync_status: 'HEALTHY', last_error_code: null, authorization_required: true });
    assert.equal(connectionStatusLabel(connection), 'Finish sign-in');
    assert.match(connectionStatusDetail(connection), /before this tool can read records/);
    assert.equal(connectionStatusLabel({ ...connection, status: 'SUSPENDED' }), 'Paused');
  }
});

test('the Gmail reader points to authorization instead of asking for another sync', async () => {
  const { gmailSetupRequired, connectedReaderError } = await import('../client/src/lib/connection-status.ts');
  assert.equal(gmailSetupRequired({ missingRequirements: ['PROVIDER_AUTHORIZATION_REQUIRED'], syncStatus: 'HEALTHY' }), true);
  assert.equal(gmailSetupRequired({ missingRequirements: [], syncStatus: 'PENDING_AUTH' }), true);
  assert.equal(gmailSetupRequired({ missingRequirements: [], syncStatus: 'CONNECTED' }), false);
  assert.match(connectedReaderError(Object.assign(new Error('Authorize Google Workspace before syncing'), { code: 'INTEGRATION_CREDENTIALS_MISSING' })), /Finish Google sign-in/);
  assert.doesNotMatch(connectedReaderError(new Error('private provider response')), /private provider response/);
});

test('authorized WhatsApp history stays available during an initial or degraded sync', () => {
  for (const sync_status of ['SYNCING', 'DEGRADED', 'HEALTHY']) {
    const authorized = google({ provider_key: 'WHATSAPP_BUSINESS', sync_status, authorization_required: false,
      access_scopes: { read: true } });
    assert.equal(canOpenWhatsAppHistory(authorized), true);
    assert.equal(canOpenWhatsAppHistory({ ...authorized, authorization_required: true }), false);
    assert.equal(canOpenWhatsAppHistory({ ...authorized, authorization_required: undefined }), false);
    assert.equal(canOpenWhatsAppHistory({ ...authorized, status: 'SUSPENDED' }), false);
    assert.equal(canOpenWhatsAppHistory({ ...authorized, access_scopes: { read: false } }), false);
  }
});

test('Gmail actions require a linked active Google account and approved access', () => {
  const healthy = google({ authorization_required: false, access_scopes: { read: true }, sync_status: 'HEALTHY', last_error_code: null });
  const identity = healthy.configuration.provider_identity;
  const sheetsOnly = { ...healthy, configuration: { provider_identity: identity,
    granted_provider_scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] } };
  const gmail = { ...healthy, configuration: { provider_identity: identity,
    granted_provider_scopes: ['https://www.googleapis.com/auth/gmail.readonly'] } };
  assert.equal(canOpenGmailReader(gmail), true);
  assert.equal(canOpenGmailReader({ ...gmail, status: 'REVOKED' }), false);
  assert.equal(canOpenGmailReader({ ...gmail, authorization_required: true }), false);
  assert.equal(canOpenGmailReader({ ...gmail, configuration: null }), false);
  assert.equal(canOpenGmailReader({ ...gmail, access_scopes: { read: false } }), false);
  assert.equal(canOpenGmailReader(sheetsOnly), false);
  assert.equal(connectionStatusLabel(sheetsOnly), 'Connected · Google Sheets ready');
  assert.equal(canOpenGmailReader(healthy), true, 'older records can use stored provider authorization');
});

test('pawaPay says what is left to do in payment words, not sign-in or syncing words', () => {
  const pawapay = extra => connectionStatusLabel({ provider_key: 'PAWAPAY_MOBILE_MONEY', status: 'ACTIVE', sync_status: 'CONNECTED', ...extra });
  assert.equal(pawapay({ authorization_required: true }), 'Add your API token');
  assert.equal(pawapay({ configuration: { account_verified: false } }), 'Token not checked yet');
  assert.equal(pawapay({ configuration: { account_verified: true, environment: 'sandbox' } }), 'Ready · test money only');
  assert.equal(pawapay({ configuration: { account_verified: true, environment: 'production' } }), 'Ready to request payments');
});

test('Google account status records linkage separately from Gmail or Calendar readiness', async () => {
 const {googleAccountAccessLabel} = await import('../client/src/lib/connection-status.ts');
 assert.equal(googleAccountAccessLabel(google({sync_status:'HEALTHY',last_error_code:null})), 'Account linked');
 assert.equal(googleAccountAccessLabel(google()), 'Account linked · access update unfinished');
 assert.equal(googleAccountAccessLabel(google({sync_status:'ERROR',last_error_code:'CREDENTIAL_EXPIRED'})), 'Google access ended');
 assert.equal(googleAccountAccessLabel(google({authorization_required:true})), 'Sign-in not finished');
 assert.equal(googleAccountAccessLabel(google({status:'REVOKED'})), 'Disconnected');
});
test('Google completion failures distinguish a pending check from missing access without exposing raw provider errors', async () => {
 const {googleCompletionFailure} = await import('../client/src/lib/connection-status.ts');
 assert.equal(googleCompletionFailure({code:'GOOGLE_RETURN_STILL_FINISHING'}).canCheck,true);
 assert.equal(googleCompletionFailure({code:'GOOGLE_CALENDAR_CONSENT_MISMATCH'}).canCheck,false);
 assert.match(googleCompletionFailure({code:'GOOGLE_CALENDAR_CONSENT_MISMATCH'}).message,/same account/);
 assert.match(googleCompletionFailure({code:'GMAIL_SEND_CONSENT_MISMATCH'}).message,/sending access was not confirmed/);
 assert.equal(googleCompletionFailure({code:'GOOGLE_RETURN_NOT_CURRENT'}).canCheck,false);
 assert.doesNotMatch(googleCompletionFailure(new Error('private provider payload')).message,/private provider payload/);
});
test('consent summarizes retained known permissions without silently requesting unknown scope', async () => {
 const {googleConsentCapabilities} = await import('../client/src/lib/connection-status.ts');
 assert.deepEqual(googleConsentCapabilities(['gmail_read','calendar'],[
  'https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/drive.readonly',
 ]),['gmail_read','calendar','gmail_send']);
});
