import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPrivateMarketReview as review } from '../enerlectra-core/src/domain/intelligence/external/market-commercial-review.mjs';

const now = '2026-12-12T18:00:00.000Z';
const workspaceId = 'enerlectra-zm';
const context = {isAuthenticated: true, workspaceId, permissions: ['market:inbound:review', 'market:capital:review']};
const a = 'c60bf376-351a-4f81-b1ac-c00f75414f21';
const b = 'c60bf376-351a-4f81-b1ac-c00f75414f22';
const optIn = {type: 'explicit_opt_in', origin: 'verified_consent_ledger', workspaceId,
  requestRef: a, purpose: 'pilot', time: '2026-12-12T17:00:00.000Z'};
const ascending = {workspaceId, recordKey: 'zm:rea:ascent:rbf-1', revision: 'original',
  instrument: 'results_based_financing', timing: 'confirmed', issuerStatus: 'unknown', fit: 'unverified',
  deadline: '2026-11-30T13:00:00.000Z',
  issuerEvidence: {relation: 'issuer', checkedAt: now, url: 'https://www.rea.org.zm/wp-content/uploads/2026/11/EOI-RBF-FACILITY-ASCENT-ZAMBIA-PROGRAM-27.10.26.pdf#page=2'}};
const tender = {workspaceId, recordKey: 'zm:zppa:egp:33463076', revision: 'two-printed-times',
  timing: 'conflicting', issuerStatus: 'unknown', fit: 'unverified', deadline: null,
  issuerEvidence: {relation: 'issuer', checkedAt: now, url: 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=33463076'}};
function check(args = {}) {
  return review({workspaceId, verifiedContext: context, now, ...args});
}

test('public visits, clicks, and unchecked browser form events never become private leads', () => {
  const result = check({consentEvents: ['page_view', 'contact_link_clicked', 'explicit_opt_in'].map(type =>
    ({...optIn, type, origin: type === 'explicit_opt_in' ? 'browser_form' : optIn.origin}))
  });
  assert.deepEqual(result.inbound, []);
  assert.equal(result.metrics.consentedRequestsForReview, 0);
});

test('explicit consent routes only opaque references; duplicate delivery is idempotent', () => {
  const result = check({consentEvents: [optIn, {...optIn, email: 'not-a-retained-field@example.org'},
    {...optIn, requestRef: b, workspaceId: 'another-business'}, {...optIn, requestRef: 'a@example.org'},
    {...optIn, requestRef: b, time: '2027-12-12T17:00:00.000Z'}]});
  assert.deepEqual(result.inbound, [{requestRef: a, purpose: 'pilot', disposition: 'review_inbound_request'}]);
  assert.equal(result.metrics.consentedRequestsForReview, 1);
  assert.doesNotMatch(JSON.stringify(result), /example.org/);
});

test('withdrawal applies regardless of ingestion order; it wins at identical times', () => {
  const withdrawal = {...optIn, type: 'withdrawal'};
  const newer = {...optIn, time: '2026-12-12T17:30:00.000Z'};
  const unrelated = {...optIn, purpose: 'partnership'};
  assert.deepEqual(check({consentEvents: [withdrawal, optIn, unrelated]}).inbound.map(x => x.purpose), ['partnership']);
  assert.equal(check({consentEvents: [withdrawal, newer, optIn]}).inbound.length, 1);
});

test('REA published cutoff archives the capital signal; unverified dates cannot claim closure or opening', () => {
  const {capital} = check({capitalItems: [ascending, tender]});
  assert.deepEqual(capital.map(({recordKey, disposition, nextAction}) => [recordKey, disposition, nextAction]),
    [[ascending.recordKey, 'archive_closed', null], [tender.recordKey, 'verify_source', null]]);
});

test('open and current source plus documented fit permits only internal human review', () => {
  const current = {...ascending, recordKey: 'fixture:future', issuerStatus: 'open',
    fit: 'documented', deadline: '2026-12-13T13:00:00.000Z'};
  assert.equal(check({capitalItems: [current]}).capital[0].nextAction, 'review_with_capital_owner');
  assert.equal(check({capitalItems: [{...current, fit: 'unknown'}]}).capital[0].disposition, 'verify_eligibility');
  assert.equal(check({capitalItems: [{...current, issuerStatus: 'unknown'}]}).capital[0].disposition, 'verify_source');
  assert.equal(check({capitalItems: [{...current, issuerEvidence: {...current.issuerEvidence, checkedAt: '2026-12-01T00:00:00.000Z'}}]}).capital[0].disposition, 'verify_source');
  assert.equal(check({capitalItems: [current, {...current, revision: 'changed'}]}).capital[0].nextAction, null);
});

test('anonymous, cross-workspace and unpermissioned users cannot read private signal projections', () => {
  assert.throws(() => check({verifiedContext: {...context, isAuthenticated: false}}), /DENIED/);
  assert.throws(() => check({verifiedContext: {...context, workspaceId: 'another-business'}}), /DENIED/);
  assert.throws(() => check({verifiedContext: {...context, permissions: []}}), /DENIED/);
  const capitalOnly = check({verifiedContext: {...context, permissions: ['market:capital:review']},
    consentEvents: [optIn], capitalItems: [ascending, {...tender, workspaceId: 'another-business'}]});
  assert.equal(capitalOnly.inbound, undefined);
  assert.equal(capitalOnly.metrics, undefined);
  assert.equal(capitalOnly.capital.length, 1);
  const inboundOnly = check({verifiedContext: {...context, permissions: ['market:inbound:review']}, capitalItems: [ascending]});
  assert.equal(inboundOnly.capital, undefined);
});
