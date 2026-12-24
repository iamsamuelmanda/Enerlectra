import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from '../../client/node_modules/vite/dist/node/index.js';

// Real app UI. Both identity services are isolated fixtures, not Google production evidence.
const supabase = 'https://google-login-fixture.supabase.co';
const clientId = 'fixture-only.apps.googleusercontent.com';
const vite = await createServer({
  root: resolve('client'),
  server: { host: '127.0.0.1', port: 0 },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(supabase),
    'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('sb_publishable_ci_browser_fixture_only'),
    'import.meta.env.VITE_GOOGLE_WEB_SIGN_IN_CLIENT_ID': JSON.stringify(clientId),
  },
});
let browser;
try {
  await vite.listen();
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
  browser = await chromium.launch({
    ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}),
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 360, height: 800 }, hasTouch: true });
  const nonces = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let rejectAttempt = true;
  let blockScript = true;
  let oldRedirectCalls = 0;
  await page.route('https://accounts.google.com/gsi/client', route => {
    if (blockScript) return route.abort();
    return route.fulfill({ contentType: 'application/javascript', body: `
      window.google = { accounts: { id: {
        initialize(options) { window.identityOptions = options; },
        renderButton(host) {
          const button = document.createElement('button');
          button.textContent = 'Continue with Google';
          button.onclick = () => {
            const callback = window.identityOptions.callback;
            callback({credential:'synthetic-google-identity'});
            callback({credential:'synthetic-google-identity'});
          };
          host.append(button);
        }
      } } };
    ` });
  });
  const session = {
    access_token: 'fixture-access-token', token_type: 'bearer', expires_in: 3600,
    refresh_token: 'fixture-refresh-token',
    user: { id: '79386309-8b53-4718-a16d-56159c57d568', aud: 'authenticated', role: 'authenticated', email: 'test@example.invalid' },
  };
  await page.route(supabase + '/auth/v1/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/authorize') { oldRedirectCalls++; return route.abort(); }
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: session.user });
    assert.equal(url.pathname, '/auth/v1/token');
    assert.equal(url.searchParams.get('grant_type'), 'id_token');
    const body = route.request().postDataJSON();
    assert.equal(body.provider,'google');
    assert.equal(body.id_token,'synthetic-google-identity');
    assert.match(body.nonce,/^[a-f0-9]{64}$/);
    nonces.push(body.nonce);
    if(rejectAttempt) return route.fulfill({ status: 400, json: { message:'Fixture rejection' } });
    return route.fulfill({ json: session });
  });
  await page.route(origin + '/invitations/accept', route => route.fulfill({body:'Fixture invitation destination',contentType:'text/html'}));
  await page.route(origin + '/api/**', route => route.fulfill({json:{organizations:[]}}));
  const path = '/invitations/accept';
  // The first load on a cold CI runner waits for Vite to prepare dependencies; allow for it.
  await page.goto(origin + '/signin?redirect=' + encodeURIComponent(path), { timeout: 120_000 });
  await page.getByRole('alert').filter({ hasText: 'Google sign-in didn’t work' }).waitFor();
  assert.equal(await page.getByLabel('Password',{exact:true}).isVisible(),true);
  blockScript = false;
  const retry = page.getByRole('button',{name:'Try Google again'});
  const google = page.getByRole('button',{name:'Continue with Google',exact:true});
  await retry.click();
  await google.waitFor();
  const firstInit = await page.evaluate(() => window.identityOptions);
  assert.equal(firstInit.client_id, clientId);
  assert.equal(firstInit.auto_select, false);
  assert.equal(firstInit.button_auto_select, false);
  await google.click();
  await retry.waitFor();
  assert.equal(nonces.length, 1, 'A repeated credential callback must not create another request');
  assert.equal(createHash('sha256').update(nonces[0]).digest('hex'), firstInit.nonce);
  rejectAttempt = false;
  await retry.click();
  await google.waitFor();
  const secondNonce = await page.evaluate(() => window.identityOptions.nonce);
  await google.click();
  await page.waitForURL(origin + path);
  assert.equal(nonces.length,2);
  assert.notEqual(nonces[0],nonces[1]);
  assert.equal(createHash('sha256').update(nonces[1]).digest('hex'),secondNonce);
  assert.equal(oldRedirectCalls,0);
  assert.deepEqual(errors,[]);
  console.log('PASS website Google identity handoff: scoped invitation, failed script retry, rejected identity retry and one-time nonce exchange.');
} finally {
  await browser?.close();
  await vite.close();
}
