import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function key(): Buffer {
  const raw = process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;
  if (!raw) throw new Error('BYOC_CREDENTIAL_ENCRYPTION_KEY_MISSING');
  const value = Buffer.from(raw, 'base64');
  if (value.length !== 32) throw new Error('BYOC_CREDENTIAL_ENCRYPTION_KEY_INVALID');
  return value;
}

export function encryptConnectorCredentials(value: Record<string, unknown>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptConnectorCredentials(envelope: string): Record<string, unknown> {
  const [version, ivPart, tagPart, dataPart, extra] = envelope.split('.');
  if (version !== 'v1' || !ivPart || !tagPart || !dataPart || extra) throw new Error('BYOC_CREDENTIAL_ENVELOPE_INVALID');
  const tag = Buffer.from(tagPart, 'base64url');
  if (tag.length !== 16) throw new Error('BYOC_CREDENTIAL_ENVELOPE_INVALID');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(ivPart, 'base64url'), { authTagLength: 16 });
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64url')), decipher.final()]).toString('utf8');
    const parsed: unknown = JSON.parse(plaintext);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error('BYOC_CREDENTIAL_DECRYPTION_FAILED');
  }
}
