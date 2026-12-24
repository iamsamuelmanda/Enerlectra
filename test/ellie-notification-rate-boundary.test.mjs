import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../server/src/index.ts', import.meta.url), 'utf8');
const notificationRoute = readFileSync(new URL('../server/src/routes/ellieNotifications.ts', import.meta.url), 'utf8');

test('Ellie notifications retain the global limiter without spending the inference budget', () => {
  const globalGate = source.indexOf("app.use('/api', apiLimiter);");
  const notifications = source.indexOf("app.use('/api/intelligence/ellie/notifications', createEllieNotificationsRouter");
  const aiGate = source.indexOf("app.use('/api/intelligence', aiLimiter, enforceAiDailyQuota);");
  const inference = source.indexOf("app.use('/api/intelligence', createEllieRouter");
  const transcription = source.indexOf("app.use('/api/intelligence/ellie', createEllieTranscriptionRouter");
  assert.ok(globalGate >= 0 && globalGate < notifications && notifications < aiGate);
  assert.ok(aiGate < inference && aiGate < transcription);
});

test('notification feed, preferences and receipts still check scoped read access', () => {
  assert.match(notificationRoute, /const context = await tenant\(req\)/);
  assert.match(notificationRoute, /context\.permissions\.includes\('recommendation\.read'\)/);
  for (const [verb, path] of [['get','/'], ['get','/preferences'], ['put','/preferences'], ['post','/:notificationId/read']]) {
    const handler = notificationRoute.split(`router.${verb}('${path}',`)[1]?.split('router.')[0];
    assert.ok(handler?.includes('await requireRead(req, res)'), `${verb} ${path} must check access`);
  }
});
