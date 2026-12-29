import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMorningBriefSummary,
  formatRelativeUpdate,
  greetingForHour,
  homeLayoutForRole,
  resolveHomeRoleMode,
  selectUniqueSituationalCues,
  smartPromptsForModel,
} from '../src/lib/home-role-brief';

test('resolveHomeRoleMode and homeLayoutForRole tailor Home per role without brief labels', () => {
  assert.equal(resolveHomeRoleMode(['OWNER']), 'OWNER_OPERATOR');
  assert.equal(resolveHomeRoleMode(['OPERATOR']), 'OPS_LEAD');
  assert.equal(resolveHomeRoleMode(['FINANCE']), 'FINANCE_COLLECTIONS');
  assert.equal(resolveHomeRoleMode(['TECHNICIAN']), 'FIELD_TECH');
  assert.equal(resolveHomeRoleMode(['VIEWER']), 'VIEWER');

  const techLayout = homeLayoutForRole('FIELD_TECH', ['PAYGO_PROVIDER']);
  assert.equal(techLayout.heading, 'Today’s field work');
  assert.equal(techLayout.showInviteShortcut, false);
  assert.equal(techLayout.sectionOrder[0], 'brief');
  assert.equal(techLayout.sectionOrder[1], 'attention');
  assert.equal('briefTitle' in techLayout, false);

  const financeLayout = homeLayoutForRole('FINANCE_COLLECTIONS', ['PAYGO_PROVIDER']);
  assert.equal(financeLayout.heading, 'Payments and tokens');
  assert.equal(financeLayout.sectionOrder[1], 'payments');
  assert.equal(financeLayout.showInviteShortcut, false);
});

test('greetingForHour, all-clear headline, and formatRelativeUpdate track live time', () => {
  assert.equal(greetingForHour(9, 'Chanda Mwale'), 'Good morning, Chanda');
  assert.equal(greetingForHour(14, 'Thandiwe'), 'Good afternoon, Thandiwe');
  assert.equal(greetingForHour(19), 'Good evening');

  const now = Date.parse('2026-06-01T14:30:00.000Z');
  assert.equal(formatRelativeUpdate('2026-06-01T14:29:40.000Z', now), 'Updated just now');
  assert.equal(formatRelativeUpdate('2026-06-01T14:25:00.000Z', now), 'Updated 5m ago');
  assert.equal(formatRelativeUpdate('2026-06-01T12:20:00.000Z', now), 'Updated 2h ago');

  const afternoonClear = buildMorningBriefSummary({
    roleMode: 'OWNER_OPERATOR',
    businessModels: ['PAYGO_PROVIDER'],
    outOfCreditCount: 0,
    awaitingDepositCount: 0,
    activePaygoCount: 2,
    unmatchedPaymentsCount: 0,
    openSituationsCount: 0,
    openWorkCount: 0,
    customerCount: 4,
    enabledCapabilityCount: 9,
    hour: 15,
  });
  assert.equal(afternoonClear.allClear, true);
  assert.ok(afternoonClear.headline.includes('this afternoon'));
  assert.equal(afternoonClear.headline.includes('morning'), false);

  const eveningClear = buildMorningBriefSummary({
    roleMode: 'OWNER_OPERATOR',
    businessModels: ['SOLAR_INSTALLER'],
    outOfCreditCount: 0,
    awaitingDepositCount: 0,
    activePaygoCount: 0,
    unmatchedPaymentsCount: 0,
    openSituationsCount: 0,
    openWorkCount: 0,
    customerCount: 3,
    enabledCapabilityCount: 6,
    hour: 20,
  });
  assert.ok(eveningClear.headline.includes('this evening'));
});

test('buildMorningBriefSummary handles empty start and busy state with singular/plural grammar', () => {
  const empty = buildMorningBriefSummary({
    roleMode: 'OWNER_OPERATOR',
    businessModels: ['PAYGO_PROVIDER'],
    outOfCreditCount: 0,
    awaitingDepositCount: 0,
    activePaygoCount: 0,
    unmatchedPaymentsCount: 0,
    openSituationsCount: 0,
    openWorkCount: 0,
    customerCount: 0,
    enabledCapabilityCount: 9,
    hour: 14,
  });
  assert.equal(empty.isEmptyStart, true);
  assert.ok(empty.headline.includes('PAYGo'));

  const busy = buildMorningBriefSummary({
    roleMode: 'FINANCE_COLLECTIONS',
    businessModels: ['PAYGO_PROVIDER'],
    outOfCreditCount: 2,
    awaitingDepositCount: 1,
    activePaygoCount: 1,
    unmatchedPaymentsCount: 1,
    openSituationsCount: 0,
    openWorkCount: 0,
    customerCount: 5,
    enabledCapabilityCount: 9,
    hour: 14,
  });
  assert.equal(busy.allClear, false);
  assert.ok(busy.headline.includes('2 PAYGo accounts are out of credit'));
  assert.ok(busy.headline.includes('1 payment needs checking'));
  assert.equal(busy.metrics[0]?.value, 2);
  assert.equal(busy.metrics[0]?.tone, 'warning');
});

test('selectUniqueSituationalCues prioritizes anomalies and missing setup over ready items', () => {
  const cues = selectUniqueSituationalCues([
    { id: 'r1', kind: 'READY', title: 'All good', detail: 'Fine' },
    { id: 'a1', kind: 'ATTENTION', title: 'Open alert', detail: 'Needs review' },
    { id: 'm1', kind: 'MISSING', title: 'No plans yet', detail: 'Add a PAYGo plan' },
    { id: 'o1', kind: 'OUT_OF_PLACE', title: 'Faulted inverter', detail: 'Chilanga Shed inverter faulted' },
  ], 2);
  assert.equal(cues.length, 2);
  assert.equal(cues[0]?.id, 'o1');
  assert.equal(cues[1]?.id, 'm1');

  const prompts = smartPromptsForModel(['PAYGO_PROVIDER', 'DISTRIBUTOR'], cues);
  assert.equal(prompts.length, 3);
  assert.ok(prompts[0]?.includes('needs my attention'));
  assert.ok(prompts[1]?.includes('out of place'));
});
