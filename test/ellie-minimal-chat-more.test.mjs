import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = path => readFileSync(new URL('../client/src/' + path, import.meta.url), 'utf8');
const ellie = load('components/EllieConversationPage.tsx');
const app = load('pages/Console.tsx');
const css = load('index.css');

test('Ellie opens into chat without a settings shortcut or visible message-card frame', () => {
  assert.doesNotMatch(ellie, /workspace\/settings/);
  assert.match(ellie, /aria-label="Message Ellie"/);
  assert.match(ellie, /Choose a saved Ellie conversation/);
  assert.match(ellie, /<EllieSourceLinks/);
  assert.match(css, /\.ellie-page \.ellie-dialog-answer,\.ellie-page \.ellie-dialog-working\{border:0;border-radius:0;background:transparent;box-shadow:none\}/);
});

test('a chat opens at its latest question and new answers come into view', () => {
  assert.match(ellie, /ref=\{item\.id === lastQuestionId \? latestQuestion : undefined\}/);
  assert.match(ellie, /chat\.scrollTop \+= /);
  assert.match(ellie, /\}, \[lastMessageId\]\);/);
});

test('Home and Ellie stay in main navigation, while Settings lives under More', () => {
  const nav = app.match(/<nav className="side-nav"[^>]*>.*?<\/nav>/)?.[0];
  assert.ok(nav);
  for (const id of ['overview', 'ellie', 'more']) assert.ok(nav.includes("nav('" + id + "')"));
  assert.ok(!nav.includes("nav('settings')"));
  assert.ok(nav.includes('<HousePlug size={22}'));
  assert.ok(nav.includes('<LayoutGrid size={22}'));
  assert.match(nav, /<EllieFlowmark/);
  assert.match(app, /navigate\('\/workspace\/more'\)/);
  assert.match(app, /<EllieGovernanceSettings/);
  assert.match(app, /<EllieVoiceSettings/);
});
