// Prints a new pair of phone alert keys. Changing the pair later means everyone has to turn alerts on again.
import { generateKeyPairSync } from 'node:crypto';
const { x, y, d } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
console.log('PHONE_ALERT_PUBLIC_KEY=' + Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString('base64url'));
console.log('PHONE_ALERT_PRIVATE_KEY=' + d);
