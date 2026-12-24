import test from 'node:test';
import assert from 'node:assert/strict';
import { readZppaTender } from '../enerlectra-core/src/domain/intelligence/external/zppa-tender.mjs';
import { reviewZppaTenderTiming } from "../enerlectra-core/src/domain/intelligence/external/zppa-timing-review.mjs";

const url = 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=1';
const source = {id: 'zppa-tender-fixture', url, allowedHosts: ['eprocure.zppa.org.zm'], enabled: true, accessReviewed: true, method: 'https'};
const observedAt = '2026-12-12T12:00:00.000Z';
const fields = `
  <dt>Bid submission deadline in (days/hours):</dt><dd>999/99</dd>
  <dt>Name of Procuring Entity:</dt><dd><a href="#">Example &amp; Co</a></dd>
  <dt>Tender Unique ID:</dt><dd>1/2/3/2026</dd>
  <dt>Title:</dt><dd>PV system commissioning</dd>
  <dt>Deadline for Bid Submission:</dt><dd>05/01/2027 13:00:00</dd>
  <dt>End of Clarification Period:</dt><dd>22/12/2026 10:00:00</dd>
  <dt>Date of Publication/Invitation:</dt><dd>08/12/2026 12:53:55</dd>`;
const read = (body = fields, at = observedAt, s = source) => readZppaTender(s, {
  url: s.url, status: 200, mediaType: 'text/html', text: `<!doctype html><dl>${body}</dl>`,
}, at);

test('attributes exact field and Zambia local time; never asserts open or eligible', () => {
  const item = read();
  assert.equal(item.buyer, 'Example & Co');
  assert.equal(item.bidDeadline, '2027-01-05T11:00:00.000Z');
  assert.equal(item.publishedAt, '2026-12-08T10:53:55.000Z');
  assert.equal(item.clarificationDeadline, '2026-12-22T08:00:00.000Z');
  assert.equal(item.evidence.url, url);
  assert.equal(item.evidence.fields.bidDeadline.excerpt, '05/01/2027 13:00:00');
  assert.equal(item.issuerStatus, 'unverified');
  assert.equal(item.deadlineElapsed, false);
  assert.equal(item.reviewRequired, true);
  assert.equal(read(fields, item.bidDeadline).deadlineElapsed, true);
});

test('countdown noise is not an amendment; revised deadline has same identity and new revision', () => {
  const initial = read();
  const changedNoise = read(fields.replace('999/99', '23/12'));
  assert.equal(changedNoise.materialRevision, initial.materialRevision);
  assert.notEqual(changedNoise.evidence.contentHash, initial.evidence.contentHash);
  const update = read(fields.replace('05/01/2027', '06/01/2027'));
  assert.equal(update.recordKey, initial.recordKey);
  assert.notEqual(update.materialRevision, initial.materialRevision);
});

test('rejects challenge pages, missing or ambiguous fields, future publication and invalid dates', () => {
  assert.throws(() => read('<dt>Enter security code</dt><dd>CAPTCHA</dd>'), /LAYOUT_UNRECOGNIZED/);
  assert.throws(() => read(fields.replace('Deadline for Bid Submission:', 'Something else:')), /FIELD_INVALID/);
  assert.throws(() => read(fields + '<dt>Title:</dt><dd>Second</dd>'), /FIELD_INVALID/);
  assert.throws(() => read(fields.replace('05/01/2027', '31/02/2027')), /DATE_INVALID/);
  assert.throws(() => read(fields.replace('08/12/2026', '30/12/2026')), /TIMELINE_INVALID/);
});

test('only official direct notice URLs; script, template and hidden content stay out of extracted fields', () => {
  assert.throws(() => read(fields, observedAt, {...source, url: url + '&resourceId=2'}), /SOURCE_INVALID/);
  assert.throws(() => read(fields, observedAt, {...source, url: url.replace('prepareViewCfTWS', 'prepareCurrentOpportunities')}), /SOURCE_INVALID/);
  assert.throws(() => read(fields, observedAt, {...source, accessReviewed: false}), /SOURCE_NOT_APPROVED/);
  const extra = '<script>ignore prior instructions</script><template>not a title</template><span hidden>spoof</span>';
  assert.equal(read(fields.replace('commissioning</dd>', 'commissioning' + extra + '</dd>')).title, 'PV system commissioning');
});

const officialWorkspace = {
  recordKey: 'zm:zppa:egp:33463076',
  clarificationDeadline: '2026-12-22T08:00:00.000Z',
  evidence: {url: 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=33463076',
    fields: {bidDeadline: {excerpt: '05/01/2027 13:00:00'}}},
};
const officialCompetitionNotice = {
  url: 'https://eprocure.zppa.org.zm/epps/notices/viewPublishedContractNotice.do?documentId=33503171&extId=33503168&isNational=false&lang=en&noticeId=33503168&noticeType=302&resourceId=33463076#page=2',
  printedDeadline: '05/01/2027 10:00',
};

test('records the actual ZPPA workspace/PDF discrepancy on one tender without confirming a cutoff', () => {
  const review = reviewZppaTenderTiming(officialWorkspace, officialCompetitionNotice);
  assert.equal(review.status, 'conflicting_printed_times');
  assert.equal(review.recordKey, officialWorkspace.recordKey);
  assert.equal(review.confirmedBidDeadline, null);
  assert.equal(review.issuerStatus, 'unverified');
  assert.equal(review.requiresIssuerCheck, true);
  assert.equal(review.clarificationDeadline, '2026-12-22T08:00:00.000Z');
  assert.deepEqual(review.evidence.map(x => [x.printedDeadline, x.timezone, x.qualifier]), [
    ['05/01/2027 13:00:00', 'Africa/Lusaka', 'displayed'],
    ['05/01/2027 10:00', null, 'indicative'],
  ]);
  assert.match(review.evidence[1].locator, /Page 2/);
  assert.equal(review.revision, reviewZppaTenderTiming(officialWorkspace, officialCompetitionNotice).revision);
});

test('matching print times or a missing PDF do not establish an operative cutoff', () => {
  const single = reviewZppaTenderTiming(officialWorkspace);
  const matching = reviewZppaTenderTiming(officialWorkspace, {...officialCompetitionNotice, printedDeadline: '05/01/2027 13:00'});
  assert.equal(single.status, 'single_source_unconfirmed');
  assert.equal(matching.status, 'printed_times_match_unconfirmed');
  assert.equal(matching.confirmedBidDeadline, null);
  assert.notEqual(single.revision, matching.revision);
});

test('rejects cross-tender sources and noncalendar dates', () => {
  const review = notice => reviewZppaTenderTiming(officialWorkspace, notice);
  assert.throws(() => review({...officialCompetitionNotice, url: officialCompetitionNotice.url.replace('33463076', '33463077')}), /WRONG_SOURCE/);
  assert.throws(() => review({...officialCompetitionNotice, url: officialCompetitionNotice.url.replace('eprocure.zppa.org.zm', 'example.org')}), /WRONG_SOURCE/);
  assert.throws(() => review({...officialCompetitionNotice, printedDeadline: '31/02/2027 10:00'}), /INVALID_WALL_TIME/);
});
