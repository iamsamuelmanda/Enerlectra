import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

describe('CI smoke checks', () => {
  it('loads root package.json', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    assert.equal(pkg.name, 'enerlectra-os');
    assert.ok(pkg.engines?.node);
  });

  it('has canonical workspace entrypoints and no retired Telegram runtime', () => {
    assert.ok(existsSync('client/package.json'));
    assert.ok(existsSync('server/src/index.ts'));
    assert.ok(existsSync('enerlectra-core/package.json'));
    assert.equal(existsSync('integrations/enerlectra-bot/package.json'), false);
    assert.equal(existsSync('integrations/telegram-bot/package.json'), false);
  });
});

describe('protected Inventory pilot pipeline', () => {
  const ci = readFileSync('.gitlab-ci.yml', 'utf8');

  it('accepts only off or a version 4 fixture UUID', () => {
    const input = ci.match(/inventory_fixture_run_id:\n\s+type: string\n\s+default: "off"\n\s+regex: '([^']+)'/);
    assert.ok(input);
    assert.ok(input[1].startsWith('\\A(') && input[1].endsWith(')\\z'));
    const pattern = new RegExp('^(?:' + input[1].slice(3, -3) + ')$');
    assert.ok(pattern.test('off'));
    assert.ok(pattern.test('e385a51b-c22b-4501-9945-b8aaafaa5666'));
    for (const invalid of ['', 'on', 'off\n', 'e385a51b-c22b-5501-9945-b8aaafaa5666',
      'e385a51b-c22b-4501-7945-b8aaafaa5666']) {
      assert.equal(pattern.test(invalid), false);
    }
  });

  it('passes fixture input as data only on the protected main API candidate rule', () => {
    const input = '$[[ inputs.inventory_fixture_run_id ]]';
    const job = ci.slice(ci.indexOf('\nauthenticated-candidate-gates:'), ci.indexOf('\ndependency-maintenance-export:'));
    const rules = job.slice(job.indexOf('  rules:'), job.indexOf('  allow_failure: true'));
    const restricted = rules.slice(0, rules.indexOf('$CI_PIPELINE_SOURCE == "push"'));
    assert.match(restricted, /"api".*"main".*"true".*"protected_candidate"/);
    assert.ok(restricted.includes('PEEKABOO_INVENTORY_FIXTURE_INPUT: "' + input + '"'));
    assert.equal(ci.split(input).length - 1, 1);
    assert.ok(job.includes('export INVENTORY_FIXTURE_RUN_ID="$' + '{PEEKABOO_INVENTORY_FIXTURE_INPUT:-off}"'));
  });

  it('keeps pilot flags off for release gates and scopes them to isolated suites', () => {
    const job = ci.slice(ci.indexOf('\nauthenticated-candidate-gates:'), ci.indexOf('\ndependency-maintenance-export:'));
    const disabled = job.indexOf('export ENERLECTRA_INVENTORY_PILOT_ENABLED=false ENERLECTRA_AFTER_SALES_PILOT_ENABLED=false');
    const startup = job.indexOf('server_pid=$!');
    const isolated = job.indexOf('ENERLECTRA_INVENTORY_PILOT_ENABLED=true');
    assert.ok(disabled > 0 && disabled < startup && startup < isolated);
    assert.match(job.slice(disabled, startup), /test -f test\/native-inventory-pilot\.live\.test\.mjs/);
    assert.match(job.slice(disabled, startup), /test -f test\/native-after-sales-pilot\.live\.test\.mjs/);
    assert.match(job, /REQUIRE_INVENTORY_PILOT_LIVE=true[^\n]*\n\s+node --import tsx --test test\/native-inventory-pilot\.live\.test\.mjs/);
    assert.match(job, /ENERLECTRA_AFTER_SALES_PILOT_ENABLED=true REQUIRE_AFTER_SALES_PILOT_LIVE=true[^\n]*\n\s+node --import tsx --test test\/native-after-sales-pilot\.live\.test\.mjs/);
    assert.doesNotMatch(job, /export\s+ENERLECTRA_(?:INVENTORY|AFTER_SALES)_PILOT_ENABLED=true/);
    assert.equal(ci.split('$[[ inputs.inventory_fixture_suite ]]').length - 1, 1);
  });
});
