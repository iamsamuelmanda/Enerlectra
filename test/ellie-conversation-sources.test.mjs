import { ellieMessageDisplayText } from '../client/src/lib/ellie-message-display.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { attachConversationSources, citeMentionedMonitoringAlerts } from '../server/src/platform/intelligence/conversation-sources.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const key = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [open, closed, work, missing, other, alert] = [1, 2, 3, 4, 5, 6].map(key);
const turn = { role: 'ASSISTANT', content: 'Sample answer', metadata: {
  targetSituationId: open, evidenceUsed: [work, open, closed, missing, other],
} };
const rows = {
  monitoring_alerts: [
    { id: alert, organization_id: 'qa', title: 'QA reported inverter alert', status: 'OPEN', owner_id: null, updated_at: null },
    { id: other, organization_id: 'other', title: 'Foreign alert', status: 'OPEN', owner_id: null, updated_at: null },
  ],
  situations: [
    { id: open, organization_id: 'qa', status: 'OPEN', title: 'Sample access case', updated_at: '2026-12-08T17:00:00Z' },
    { id: closed, organization_id: 'qa', status: 'RESOLVED', title: 'Closed case' },
    { id: other, organization_id: 'other', status: 'OPEN', title: 'Other organisation' },
  ],
  work_items: [{ id: work, organization_id: 'qa', status: 'COMPLETED', title: 'Check receipt', updated_at: null }],
};
const tenant = { organizationId: 'qa', permissions: ['work.read', 'situation.read'] };

function fixture(failingTable) {
  const queried = [];
  return {
    queried,
    from(table) {
      queried.push(table);
      let result = rows[table].slice();
      const query = {
        select: () => query,
        eq(field, value) { result = result.filter(row => row[field] === value); return query; },
        in(field, values) { result = result.filter(row => values.includes(row[field])); return query; },
        then(resolve, reject) {
          return Promise.resolve(table === failingTable ? { error: { code: 'UNAVAILABLE' } } : { data: result })
            .then(resolve, reject);
        },
      };
      return query;
    },
  };
}

test('saved chat sources resolve only current tenant-scoped records and preserve answer order', async () => {
  const [answer] = await attachConversationSources(fixture(), tenant, [turn]);
  assert.deepEqual(answer.sources, [
    { id: open, kind: 'SITUATION', title: 'Sample access case', status: 'OPEN', updatedAt: '2026-12-08T17:00:00Z' },
    { id: work, kind: 'WORK', title: 'Check receipt', status: 'COMPLETED', updatedAt: null },
  ]);
  assert.equal(answer.sourcesUnavailable, true);
  assert.equal(answer.content, turn.content);
});

test('source visibility follows current role, not saved chat metadata', async () => {
  const db = fixture();
  const [restricted] = await attachConversationSources(db, { ...tenant, permissions: [] }, [turn]);
  assert.deepEqual(db.queried, []);
  assert.deepEqual(restricted.sources, []);
  assert.equal(restricted.sourcesUnavailable, true);
  const [workOnly] = await attachConversationSources(db, { ...tenant, permissions: ['work.read'] }, [turn]);
  assert.deepEqual(db.queried, ['work_items']);
  assert.deepEqual(workOnly.sources.map(source => source.id), [work]);
});

test('unavailable lookup keeps the answer and remaining records readable', async () => {
  const [answer] = await attachConversationSources(fixture('situations'), tenant, [turn]);
  assert.deepEqual(answer.sources.map(source => source.id), [work]);
  assert.equal(answer.sourcesUnavailable, true);
  assert.equal(answer.content, turn.content);
});

test('new source links use fixed native paths and situation detail can query one record', () => {
  const list = read('../client/src/components/EllieSourceLinks.tsx');
  const routes = read('../server/src/routes/operations.ts');
  const page = read('../client/src/pages/Console.tsx');
  assert.match(list, /paths\[source.kind\] \+ encodeURIComponent\(source.id\)/);
  assert.match(page, /getOperationalQueue\(detail\?\.\[1\]\)/);
  assert.match(routes, /situationQuery = situationQuery\.eq\('id', recordId\)/);
});

const native = id => 'native:MONITORING:' + id;
const enabled = { capabilities: ['MONITORING'] };
const monitoringAnswer = { role: 'ASSISTANT', content: 'Alert is open; follow-up is complete.', metadata: {
  evidenceUsed: [work, native(alert), native(other), 'native:MONITORING:https://example.org'],
} };

test('a cited live native alert precedes completed legacy Work and supplies the same routing next step as Home', async () => {
  const db = fixture();
  const [answer] = await attachConversationSources(db, {
    ...tenant, operatingContext: enabled, permissions: [...tenant.permissions, 'work.assign', 'work.execute'],
  }, [monitoringAnswer]);
  assert.deepEqual(answer.sources.map(source => [source.kind, source.id]), [['MONITORING', alert], ['WORK', work]]);
  assert.equal(answer.sources[0].status, 'OPEN');
  assert.equal(answer.sources[0].nextStep, 'Assign this alert to someone who can investigate it.');
  assert.equal(answer.sourcesUnavailable, true);
  const ui = read('../client/src/components/EllieSourceLinks.tsx');
  assert.match(ui, /MONITORING: '\/workspace\/capabilities\/MONITORING\?recordId='/);
  assert.match(ui, /Current next step: \{source.nextStep\}/);
});

test('native alert citation does not require Work access and is rechecked when Monitoring access changes', async () => {
  const visible = fixture();
  const [reader] = await attachConversationSources(visible, { ...tenant, operatingContext: enabled, permissions: ['situation.read'] }, [monitoringAnswer]);
  assert.deepEqual(visible.queried, ['monitoring_alerts']);
  assert.deepEqual(reader.sources.map(it => it.id), [alert]);
  assert.match(reader.sources[0].nextStep, /Ask an authorised team member/);
  for (const restrict of [{ operatingContext: { capabilities: [] }, permissions: ['situation.read'] }, { operatingContext: enabled, permissions: [] }]) {
    const db = fixture();
    const [denied] = await attachConversationSources(db, { ...tenant, ...restrict }, [monitoringAnswer]);
    assert.deepEqual(db.queried, []);
    assert.deepEqual(denied.sources, []);
  }
});

test('an exact alert UUID omitted from citations can be linked only from the scoped evidence', () => {
  const evidence = [
    { id: native(alert), metadata: { sourceKey: 'MONITORING', recordId: alert } },
    { id: 'native:FIELD_SERVICE:' + other, metadata: { sourceKey: 'FIELD_SERVICE', recordId: other } },
  ];
  assert.deepEqual(citeMentionedMonitoringAlerts([work], 'Alert ' + alert + ', related ' + other + ', guessed ' + missing, evidence), [native(alert), work]);
  assert.deepEqual(citeMentionedMonitoringAlerts([work], 'Alert ' + alert + '00', evidence), [work]);
});


test('Ellie displays friendly names for exact internal citations, not internal handles', () => {
  const citation = 'native:MONITORING:' + alert;
  const otherCitation = 'visibility:asset:' + alert.toUpperCase();
  assert.equal(ellieMessageDisplayText('Related: ' + citation + '. ' + otherCitation + '?', 'ASSISTANT'),
    'Related: monitoring alert. asset record?');
  assert.equal(ellieMessageDisplayText('See ' + String.fromCharCode(96) + citation + String.fromCharCode(96) + ' (OPEN)', 'ASSISTANT'),
    'See monitoring alert (OPEN)');
  assert.equal(ellieMessageDisplayText('See (' + citation + ', visibility:alert:' + alert + ')', 'ASSISTANT'),
    'See (monitoring alert, monitoring alert)');
});

test('presentation preserves user turns, business references, URLs and unrecognized IDs', () => {
  const citation = 'native:MONITORING:' + alert;
  const input = ['PAY-392', alert, 'serial-' + citation, 'native:CUSTOM_DOMAIN:' + alert, 'native:MONITORING:too-short',
    'https://example.invalid/' + citation, 'https://example.invalid/?ref=' + citation,
    citation + '.external'].join(' ');
  assert.equal(ellieMessageDisplayText(input, 'ASSISTANT'), input);
  assert.equal(ellieMessageDisplayText(citation, 'USER'), citation);
  assert.equal(ellieMessageDisplayText(citation, 'SYSTEM'), citation);
});
