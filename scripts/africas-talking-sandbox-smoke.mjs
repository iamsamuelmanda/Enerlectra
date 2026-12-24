import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { normalizeMobileNumber, parseAfricasTalkingCredentials, sendAfricasTalkingSms } from '../server/src/services/smsOutboundMessaging.ts';

const endpoint = 'https://api.sandbox.africastalking.com/version1/messaging';

export async function smoke(env = process.env, fetcher = fetch) {
  const recipientE164 = normalizeMobileNumber(env.AFRICAS_TALKING_SANDBOX_RECIPIENT);
  if (!recipientE164?.startsWith('+260')) throw new Error('Set a Zambian simulator number in AFRICAS_TALKING_SANDBOX_RECIPIENT.');
  if (!env.AFRICAS_TALKING_SANDBOX_API_KEY) throw new Error('Set the scoped Africa’s Talking sandbox API key.');
  const credentials = parseAfricasTalkingCredentials({
    environment: 'sandbox', username: 'sandbox', api_key: env.AFRICAS_TALKING_SANDBOX_API_KEY,
  });
  const reference = 'AT-' + randomUUID().slice(0, 8);
  const report = await sendAfricasTalkingSms({
    recipientE164, credentials, text: 'Enerlectra sandbox SMS check ' + reference,
  }, (input, init) => {
    if (String(input) !== endpoint) throw new Error('Non-sandbox endpoint blocked.');
    return fetcher(input, { ...init, redirect: 'error' });
  });
  return { reference, statusCode: report.statusCode };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await smoke();
    console.log(`Sandbox API accepted one SMS: ${result.reference} (status ${result.statusCode}). Confirm it appears in the simulator. Enerlectra delivery callbacks and handset delivery were not tested.`);
  } catch (e) {
    const reason = e instanceof Error ? e.message : '';
    const safeReason = /^SMS_[A-Z0-9_]+$/.test(reason) || reason.startsWith('Set a Zambian simulator number') || reason.startsWith('Set the scoped Africa') ? reason : 'SANDBOX_CHECK_FAILED';
    console.error(safeReason);
    process.exitCode = 1;
  }
}
