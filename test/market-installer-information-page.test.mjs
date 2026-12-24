import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../website/market/installers/index.html', import.meta.url), 'utf8');
const style = readFileSync(new URL('../website/market/installers/installers.css', import.meta.url), 'utf8');
const sitemap = readFileSync(new URL('../website/sitemap.xml', import.meta.url), 'utf8');

test('installer information page is static and contains no sign-up, outbound hooks or tracking', () => {
  assert.match(page, /Installer enrolment isn’t open yet/);
  assert.match(page, /href="\/market\/"/);
  assert.doesNotMatch(page, /<(?:form|input|textarea|select|button|script|iframe|object|embed)\b|\b(?:onclick|onload|data-installer)\s*=|(?:mailto:|\/api\/)/i);
  for (const url of page.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    assert.match(url[1], /^(?:\/(?!\/)|#|https:\/\/enerlectra\.com\/market\/installers\/$)/);
  }
});
test('page distinguishes delivery roles and connects to the public sitemap', () => {
  for (const label of ['Installation','Specialist work','Delivery partnerships','The role your team actually played','A match is not proof of eligibility']) assert.ok(page.includes(label), label);
  assert.match(page,/name="viewport"/);
  assert.match(style,/@media\(max-width:42rem\)/);
  assert.match(sitemap,/https:\/\/enerlectra\.com\/market\/installers\//);
});
