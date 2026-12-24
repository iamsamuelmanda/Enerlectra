// Check the real sign-in UI against isolated auth responses. No provider traffic or email.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4184';
const supabase = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const browser = await chromium.launch({
  ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}),
  args: ['--no-sandbox'],
});
try {
  for (const width of [320, 768, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 860 }, hasTouch: width < 1000 });
    const unexpected = [];
    page.on('pageerror', error => unexpected.push(error.message));
    let recovery = 0;
    let login = 0;
    let registrations = 0;
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== supabase) return route.abort();
      if (url.pathname === '/auth/v1/recover' && request.method() === 'POST') {
        recovery++;
        assert.equal(request.postDataJSON().email, 'test@example.invalid');
        assert.equal(url.searchParams.get('redirect_to'), origin + '/reset-password');
        return route.fulfill({ json: {} });
      }
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
        login++;
        assert.equal(request.postDataJSON().password, 'legacy');
        return route.fulfill({ status: 400, json: { msg: 'Fixture sign-in reached the auth service' } });
      }
      if (url.pathname === '/auth/v1/signup') {
        registrations++;
        assert.equal(request.postDataJSON().password, 'Strong-fixture9!');
        return route.fulfill({ json: { id: 'fixture-new-user', aud: 'authenticated' } });
      }
      unexpected.push(url.pathname);
      return route.abort();
    });
    await page.goto(origin + '/signin');
    const heading = name => page.getByRole('heading', { name, exact: true });
    const google = page.getByRole('button', { name: 'Continue with Google', exact: true });
    const field = name => page.getByLabel(name, { exact: true });
    const reset = page.getByRole('button', { name: 'Forgot your password?' });
    const assertLayout = async () => {
      assert.equal(await page.getByText(/magic link|welcome back|secure workspace access/i).count(), 0);
      assert.equal(await page.getByRole('tab').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    };
    await heading('Sign in').waitFor();
    assert.equal(await google.isVisible(), true);
    assert.equal(await field('Password').getAttribute('autocomplete'), 'current-password');
    assert.equal(await field('Email').getAttribute('autocomplete'), 'email');
    await assertLayout();
    if (process.env.AUTH_SCREENSHOT_DIR) {
      await mkdir(process.env.AUTH_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: `${process.env.AUTH_SCREENSHOT_DIR}/signin-${width}.png`, fullPage: true });
    }
    await field('Email').fill('test@example.invalid');
    await reset.click();
    await page.getByRole('status').filter({ hasText: 'password-reset email' }).waitFor();
    assert.equal(recovery, 1);
    await field('Password').fill('legacy');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Fixture sign-in reached the auth service' }).waitFor();
    assert.equal(login, 1);
    await page.getByRole('link', { name: 'Create an account', exact: true }).click();
    await heading('Create your account').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('mode'), 'signup');
    assert.equal(await google.isVisible(), true, 'New users can skip the password and continue with Google');
    assert.equal(await reset.count(), 0);
    assert.equal(await field('Create password').getAttribute('autocomplete'), 'new-password');
    assert.equal(await field('Create password').inputValue(), '');
    assert.equal(await page.locator('form input').count(), 2);
    await assertLayout();
    if (process.env.AUTH_SCREENSHOT_DIR) {
      await page.screenshot({ path: `${process.env.AUTH_SCREENSHOT_DIR}/signup-${width}.png`, fullPage: true });
    }
    await field('Email').fill('test@example.invalid');
    await field('Create password').fill('legacy');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: /at least 12 characters/ }).waitFor();
    assert.equal(registrations, 0);
    await field('Create password').fill('Strong-fixture9!');
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Check your email' }).waitFor();
    assert.equal(registrations, 1);
    await page.goBack();
    await heading('Sign in').waitFor();
    await page.goForward();
    await heading('Create your account').waitFor();
    await page.reload();
    await heading('Create your account').waitFor();
    await page.getByRole('link', { name: 'Sign in', exact: true }).click();
    await heading('Sign in').waitFor();
    await page.goto(origin + '/signin?redirect=%2Finvitations%2Faccept');
    await page.getByText(/Use the email address that received your workspace invitation/).waitFor();
    await page.getByRole('link', { name: 'Create an account', exact: true }).click();
    await heading('Create your account').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('redirect'), '/invitations/accept');
    assert.deepEqual(unexpected, []);
    await page.close();
    console.log(`PASS auth entry and password-reset fixture at ${width}px`);
  }
} finally {
  await browser.close();
}
