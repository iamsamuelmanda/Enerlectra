import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

// Each company switches its own tools to live by proving they work for it, instead of
// one platform-wide switch for everyone. The platform keeps an emergency stop per tool.
//
//  - SMS: a 6-digit code is sent from the company's own SMS account to a phone the owner
//    holds; typing it back proves the account sends to real phones. The proof is tied to
//    the exact stored credentials, so changing them means testing again.
//  - pawaPay: pawaPay itself confirms the company's account (account_verified), which is
//    already cleared whenever the token changes (migration 243).

export type LiveStopKind = 'SMS' | 'PAWAPAY' | 'PAWAPAY_LIVE';

/** Emergency stops: set to "true" to stop a tool for every company at once. */
export function platformStopped(kind: LiveStopKind, env: NodeJS.ProcessEnv = process.env): boolean {
  const name = kind === 'SMS' ? 'SMS_LIVE_STOP' : kind === 'PAWAPAY' ? 'PAWAPAY_STOP' : 'PAWAPAY_LIVE_STOP';
  return env[name] === 'true';
}

export function credentialFingerprint(ciphertext: string | null | undefined): string | null {
  return ciphertext ? createHash('sha256').update(ciphertext).digest('hex') : null;
}

type ConnectionLike = { id?: string; configuration?: Record<string, unknown> | null; credential_ciphertext?: string | null };

/** True when this connection's current credentials passed the live test. */
export function smsLiveVerified(connection: ConnectionLike): boolean {
  const proof = connection.configuration?.live_verification as Record<string, unknown> | undefined;
  return Boolean(proof && typeof proof.verified_at === 'string' &&
    proof.credential_fingerprint === credentialFingerprint(connection.credential_ciphertext));
}

/** Whether live SMS may go out on this connection right now, and why not if not. */
export function smsLiveAllowed(connection: ConnectionLike, env: NodeJS.ProcessEnv = process.env): { allowed: boolean; reason: string | null } {
  if (platformStopped('SMS', env)) return { allowed: false, reason: 'SMS_LIVE_STOPPED' };
  if (!smsLiveVerified(connection)) return { allowed: false, reason: 'SMS_LIVE_TEST_REQUIRED' };
  return { allowed: true, reason: null };
}

export const LIVE_TEST_MINUTES = 15;
export const LIVE_TEST_ATTEMPTS = 5;

export function newLiveTestCode(): string {
  return String(randomInt(100000, 1000000));
}
export function liveTestDigest(connectionId: string, code: string): string {
  return createHash('sha256').update(connectionId + ':' + code).digest('hex');
}
export function liveTestMatches(connectionId: string, code: string, digest: unknown): boolean {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || !/^[0-9]{6}$/.test(code)) return false;
  return timingSafeEqual(Buffer.from(liveTestDigest(connectionId, code), 'hex'), Buffer.from(digest, 'hex'));
}

/** Configuration fields that are never shown to the browser. */
export function withoutLiveTestSecrets(configuration: Record<string, unknown>): Record<string, unknown> {
  const { live_test: _test, ...rest } = configuration;
  const proof = rest.live_verification as Record<string, unknown> | undefined;
  if (proof) {
    const { credential_fingerprint: _f, ...visible } = proof;
    return { ...rest, live_verification: visible };
  }
  return rest;
}
