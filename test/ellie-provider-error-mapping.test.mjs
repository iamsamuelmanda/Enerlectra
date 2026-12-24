// Ellie provider failure handling.
//
// Recovered from !90 ("surface actionable Ellie provider configuration errors").
// The original branch asserted provider codes that the current inference
// adapter no longer emits, so these tests pin the behaviour against the error
// surface the adapter actually produces, and they pin the rule that provider
// detail never reaches the caller.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  classifyEllieProviderError,
  ellieProviderErrorResponse,
} from '../server/src/services/ellieProviderErrors.ts';

const routeUrl = new URL('../server/src/routes/ellie.ts', import.meta.url);
const clientUrl = new URL('../client/src/lib/api.ts', import.meta.url);

test('a missing provider key is reported as an administrator action', () => {
  const error = new Error('Missing inference API key. Configure one of: OPENAI_API_KEY');
  assert.equal(classifyEllieProviderError(error), 'not_configured');
  const response = ellieProviderErrorResponse(error);
  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'ELLIE_PROVIDER_NOT_CONFIGURED');
  assert.equal(response.body.action, 'CONTACT_WORKSPACE_ADMIN');
});

test('provider base URL and provider selection problems are configuration failures', () => {
  for (const message of [
    'CF_ACCOUNT_ID or PLATFORM_ELLIE_INFERENCE_BASE_URL is required for cloudflare provider',
    'PLATFORM_ELLIE_INFERENCE_BASE_URL is required for openai_compatible provider',
    'Unsupported PLATFORM_ELLIE_INFERENCE_PROVIDER "acme". Supported: openai',
    'Invalid PLATFORM_ELLIE_INFERENCE_BASE_URL: not a url',
    'Inference base URL must use HTTPS, except for localhost development endpoints',
  ]) {
    assert.equal(classifyEllieProviderError(new Error(message)), 'not_configured', message);
  }
});

test('an unreachable or failing provider is reported as a transient failure', () => {
  for (const message of [
    'Inference provider "openai" returned HTTP 503: upstream busy',
    'Inference provider "openai" returned no user-facing content or tool calls (finish_reason=length, model=x)',
    'fetch failed',
    'connect ECONNREFUSED 127.0.0.1:443',
    'The operation was aborted due to timeout',
  ]) {
    assert.equal(classifyEllieProviderError(new Error(message)), 'request_failed', message);
  }
  const response = ellieProviderErrorResponse(new Error('fetch failed'));
  assert.equal(response.status, 502);
  assert.equal(response.body.code, 'ELLIE_PROVIDER_REQUEST_FAILED');
});

test('an unrelated failure is not presented as a provider problem', () => {
  assert.equal(classifyEllieProviderError(new Error('ELLIE_CANONICAL_VALIDATION_FAILED')), 'unknown');
  assert.equal(classifyEllieProviderError(new Error('boom')), 'unknown');
  assert.equal(classifyEllieProviderError(undefined), 'unknown');
});

test('the response never carries provider detail, key names or upstream bodies', () => {
  const secret = 'sk-live-abcdefghijklmnopqrstuvwxyz012345';
  const response = ellieProviderErrorResponse(
    new Error(`Inference provider "openai" returned HTTP 401: invalid key ${secret}`),
  );
  const serialized = JSON.stringify(response);
  assert.ok(!serialized.includes(secret), 'the provider key must not be returned');
  assert.ok(!serialized.includes('HTTP 401'), 'the upstream status must not be returned');
  assert.ok(!serialized.includes('openai'), 'the provider identity must not be returned');
});

test('the Ellie route uses the safe provider response and keeps canonical validation distinct', async () => {
  const route = await readFile(routeUrl, 'utf8');
  assert.ok(route.includes('ellieProviderErrorResponse'));
  assert.ok(route.includes("message.startsWith('ELLIE_')"));
  assert.ok(route.includes("'Ellie produced an inference that failed canonical validation'"));
  assert.ok(route.includes('ELLIE_RESPONSE_FAILED'));
});

test('the client turns provider failures into a next step for the member', async () => {
  const client = await readFile(clientUrl, 'utf8');
  assert.ok(client.includes('ELLIE_PROVIDER_NOT_CONFIGURED'));
  assert.ok(client.includes('ELLIE_PROVIDER_REQUEST_FAILED'));
  assert.ok(client.includes('workspace administrator must configure an AI provider'));
  assert.ok(client.includes('presentApiError(details, response.status)'));
});
