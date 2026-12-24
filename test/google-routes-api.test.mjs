import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { computeGoogleRoute } from '../server/src/services/googleRoutes.ts';

test('Google Routes uses the server key, bounded field mask and coordinate-only request', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url, init };
    return new Response(JSON.stringify({ routes: [{ distanceMeters: 12500, duration: '900s' }] }), { status: 200 });
  };
  try {
    const result = await computeGoogleRoute({ latitude: -15.4, longitude: 28.2 }, { latitude: -15.5, longitude: 28.3 }, 'server-only-key');
    assert.deepEqual(result, { distanceMeters: 12500, durationSeconds: 900 });
    assert.equal(request.url, 'https://routes.googleapis.com/directions/v2:computeRoutes');
    assert.equal(request.init.headers['X-Goog-Api-Key'], 'server-only-key');
    assert.equal(request.init.headers['X-Goog-FieldMask'], 'routes.distanceMeters,routes.duration');
    assert.equal(request.init.body.includes('server-only-key'), false);
    assert.deepEqual(JSON.parse(request.init.body), {
      origin: { location: { latLng: { latitude: -15.4, longitude: 28.2 } } },
      destination: { location: { latLng: { latitude: -15.5, longitude: 28.3 } } },
      travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE',
    });
  } finally { globalThis.fetch = originalFetch; }
});

test('Google Routes fails closed when configuration is missing or provider access is denied', async () => {
  await assert.rejects(computeGoogleRoute({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 1 }, ''), /GOOGLE_MAPS_NOT_CONFIGURED/);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('sensitive provider body', { status: 403 });
  try {
    await assert.rejects(computeGoogleRoute({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 1 }, 'server-only-key'), /GOOGLE_MAPS_API_ACCESS_DENIED/);
  } finally { globalThis.fetch = originalFetch; }
});

test('site route lookup is authenticated and organization-filtered before sending coordinates to Google', async () => {
  const route = await readFile(new URL('../server/src/routes/resources.ts', import.meta.url), 'utf8');
  const start = route.indexOf("router.post('/sites/route'");
  const end = route.indexOf("router.get('/assets'", start);
  assert.ok(start >= 0 && end > start, 'site route endpoint must be registered before assets');
  const siteRoute = route.slice(start, end);
  assert.match(siteRoute, /const t = await tenant\(req\)/);
  assert.match(siteRoute, /t\.permissions\.includes\('site\.read'\)/);
  assert.match(siteRoute, /\.eq\('organization_id', t\.organizationId\)/);
  assert.match(siteRoute, /\.in\('id', \[originSiteId, destinationSiteId\]\)/);
  assert.match(siteRoute, /computeGoogleRoute\(/);
});

test('existing site coordinates can be added only by a site writer within the active organization', async () => {
  const route = await readFile(new URL('../server/src/routes/resources.ts', import.meta.url), 'utf8');
  const start = route.indexOf("router.put('/sites/:siteId/location'");
  const end = route.indexOf("router.post('/sites/route'", start);
  assert.ok(start >= 0 && end > start, 'site location update must be registered before route calculation');
  const locationRoute = route.slice(start, end);
  assert.match(locationRoute, /t\.permissions\.includes\('site\.write'\)/);
  assert.match(locationRoute, /\.eq\('id', siteId\)\.eq\('organization_id', t\.organizationId\)/);
  assert.match(locationRoute, /latitude < -90/);
  assert.match(locationRoute, /longitude > 180/);
});
