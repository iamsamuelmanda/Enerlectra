#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createServer } from '../../client/node_modules/vite/dist/node/index.js';
import { resolve } from 'node:path';

const root = resolve('client');
const stubUrl = 'https://stub-project.supabase.co';
const vite = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0 },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(stubUrl),
    'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('sb_publishable_ci_browser_fixture_only'),
  },
});
function run(file, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], { stdio: 'inherit', env });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(file+' failed (' +(signal??code)+')')));
  });
}
try {
  await vite.listen();
  const { port } = vite.httpServer.address();
  const env = { ...process.env, BASE_URL: 'http://127.0.0.1:'+port, VITE_SUPABASE_URL: stubUrl };
  for (const test of [
    'scripts/ci/sign-in-browser-check.mjs',
    'scripts/ci/google-website-sign-in-browser-check.mjs',
    'scripts/ci/support-case-first-browser-check.mjs',
    'scripts/ci/first-work-entry-browser-check.mjs',
    'scripts/ci/business-model-browser-check.mjs',
    'scripts/ci/day-route-browser-check.mjs',
    'scripts/ci/home-facelift-browser-check.mjs',
    'scripts/ci/connected-precision-native-browser-check.mjs',
    'scripts/ci/customer-record-browser-check.mjs',
    'scripts/ci/customer-import-browser-check.mjs',
    'scripts/ci/excel-import-browser-check.mjs',
    'scripts/ci/ask-for-payment-browser-check.mjs',
    'scripts/ci/commissioning-browser-check.mjs',
    'scripts/ci/installation-browser-check.mjs',
    'scripts/ci/site-activity-browser-check.mjs',
    'scripts/ci/home-order-browser-check.mjs',
    'scripts/ci/settings-access-browser-check.mjs',
    'scripts/ci/connection-recovery-browser-check.mjs',
    'scripts/ci/google-sheet-workspace-browser-check.mjs',
    'scripts/ci/google-sheets-picker-browser-check.mjs',
    'scripts/ci/microsoft365-browser-check.mjs',
    'scripts/ci/market-live-browser-check.mjs',
    'scripts/ci/send-from-phone-browser-check.mjs',
    'scripts/ci/connector-jobs-browser-check.mjs',
    'scripts/ci/connected-apps-browser-check.mjs',
    'scripts/ci/tools-in-workspace-browser-check.mjs',
    'scripts/ci/connected-work-browser-check.mjs',
    'scripts/ci/ask-for-payment-browser-check.mjs',
    'scripts/ci/visit-alerts-browser-check.mjs',
    'scripts/ci/business-phone-browser-check.mjs',
    'scripts/ci/equipment-connection-browser-check.mjs',
    'scripts/ci/tax-invoice-browser-check.mjs',
    'scripts/ci/supplier-bills-browser-check.mjs',
    'scripts/ci/inbox-browser-check.mjs',
    'scripts/ci/whatsapp-support-case-browser-check.mjs',
    'scripts/ci/quote-customer-review-browser-check.mjs',
    'scripts/ci/workspace-messages-browser-check.mjs',
    'scripts/ci/gmail-sync-outcome-browser-check.mjs',
    'scripts/ci/workspace-search-browser-check.mjs',
    'test/focused-field-visit-browser.mjs',
    'test/connected-message-support-cases-local-browser.mjs',
    'test/support-evidence-review-local-browser.mjs',
    'scripts/ci/ellie-message-context-browser-check.mjs',
  ]) await run(test, env);
} finally { await vite.close(); }
