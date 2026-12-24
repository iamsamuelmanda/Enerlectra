#!/usr/bin/env node
/**
 * Rendered responsive check for a running Enerlectra instance.
 *
 * This is browser-viewport evidence, not physical-device acceptance. It detects
 * horizontal overflow, uncaught page errors and failed console requests at the
 * phone, tablet and desktop widths the design guidance requires. Screenshots
 * are written for human inspection.
 *
 * Usage:
 *   BASE_URL=http://localhost:3000 node scripts/ci/responsive-check.mjs
 *   BASE_URL=https://enerlectra.onrender.com ROUTES=/login,/ node scripts/ci/responsive-check.mjs
 *
 * Environment:
 *   BASE_URL   origin to inspect (required)
 *   ROUTES     comma-separated paths, default "/"
 *   OUT_DIR    screenshot directory, default /tmp/opencode/responsive
 *   WAIT_MS    settle delay after load, default 1200
 */

import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const { BASE_URL, ROUTES = '/', OUT_DIR = '/tmp/opencode/responsive', WAIT_MS = '1200' } = process.env;

if (!BASE_URL) {
  console.error('BASE_URL is required, for example BASE_URL=http://localhost:3000');
  process.exit(2);
}

const viewports = [
  { name: 'phone', width: 375, height: 812 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'desktop', width: 1440, height: 1000 },
];

const routes = ROUTES.split(',').map(route => route.trim()).filter(Boolean);
const wait = Number(WAIT_MS) || 1200;
const origin = BASE_URL.replace(/\/$/, '');

await mkdir(OUT_DIR, { recursive: true });

const browser = await chromium.launch();
const failures = [];

try {
  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    for (const route of routes) {
      const url = `${origin}${route.startsWith('/') ? route : `/${route}`}`;
      const label = `${viewport.name}-${route.replace(/[^a-z0-9]+/gi, '_') || 'root'}`;
      try {
        const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 45_000 });
        await page.waitForTimeout(wait);
        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          title: document.title,
        }));
        const overflow = Math.max(0, metrics.scrollWidth - metrics.clientWidth);
        const status = response?.status() ?? 0;
        const shot = `${OUT_DIR}/${label}-${viewport.width}x${viewport.height}.png`;
        await page.screenshot({ path: shot, fullPage: true });

        if (status >= 400) failures.push(`${label}: HTTP ${status}`);
        if (overflow > 1) failures.push(`${label}: horizontal overflow ${overflow}px`);
        if (pageErrors.length) failures.push(`${label}: page errors: ${pageErrors.join(' | ')}`);
        if (consoleErrors.length) failures.push(`${label}: console errors: ${consoleErrors.join(' | ')}`);

        console.log(
          `${status < 400 && overflow <= 1 ? 'PASS' : 'FAIL'} ${label} ` +
            `${viewport.width}x${viewport.height} scrollWidth=${metrics.scrollWidth} ` +
            `clientWidth=${metrics.clientWidth} -> ${shot}`,
        );
      } catch (error) {
        failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        console.error(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`);
      }
      pageErrors.length = 0;
      consoleErrors.length = 0;
    }
    await context.close();
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\n${failures.length} responsive failure(s):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`\nAll ${viewports.length * routes.length} viewport checks passed.`);
