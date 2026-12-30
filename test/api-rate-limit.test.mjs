import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const person = sub => 'Bearer h.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.s';

// The signed-in release tests raise the limit for their own server, so this one runs the real server with nothing set.
test('the real API refuses one person after 300 requests in a minute and still answers everyone else', { timeout: 120_000 }, async t => {
  const port = await freePort(), closed = await freePort();
  const server = spawn(process.execPath, ['--import', 'tsx', '-r', 'tsconfig-paths/register', './server/src/index.ts'], {
    cwd: root, stdio: ['ignore', 'ignore', 'pipe'],
    // No real database: the limit is counted before sign-in is checked, and nothing answers at this address.
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), LOG_LEVEL: 'silent',
      SUPABASE_URL: 'http://127.0.0.1:' + closed, SUPABASE_ANON_KEY: 'test-only', SUPABASE_SERVICE_ROLE_KEY: 'test-only',
      DISABLE_AGENT_WORKER: 'true', DISABLE_INTEGRATION_EVENT_WORKER: 'true' },
  });
  let stderr = ''; server.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  const exited = new Promise(resolve => server.once('exit', resolve));
  t.after(async () => { server.kill('SIGKILL'); await exited; });
  const call = who => fetch('http://127.0.0.1:' + port + '/api/no-such-page', { headers: { authorization: person(who) } });

  let first;
  for (const until = Date.now() + 60_000; ;) {
    try { first = await call('warm-up'); break; } catch (error) {
      if (server.exitCode !== null || Date.now() > until) throw new Error('The server did not start: ' + stderr, { cause: error });
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  await first.text();

  const statuses = [];
  for (let i = 0; i < 300; i++) { const response = await call('busy-person'); statuses.push(response.status); await response.text(); }
  assert.equal(statuses.filter(status => status === 429).length, 0, 'the first 300 requests are allowed');
  const refused = await call('busy-person');
  assert.equal(refused.status, 429, 'request 301 is refused');
  assert.deepEqual(await refused.json(), { error: 'RATE_LIMITED' });
  const other = await call('someone-else');
  assert.notEqual(other.status, 429, 'another person keeps their own allowance');
  await other.text();
});

test('only the throwaway test database raises the limit, never the deployed service', async () => {
  const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
  assert.doesNotMatch(await read('render.yaml'), /API_RATE_LIMIT_PER_MINUTE/);
  assert.doesNotMatch(await read('.github/workflows/candidate-ci.yml'), /API_RATE_LIMIT_PER_MINUTE/);
  const script = await read('scripts/ci/github-peekaboo-acceptance.sh');
  assert.equal(script.match(/API_RATE_LIMIT_PER_MINUTE/g).length, 1);
  assert.match(script, /if \[\[ "\$\{SUPABASE_TEST_MODE:-hosted\}" == isolated \]\]; then\n(?:(?!^fi$)[^\n]*\n)*  export API_RATE_LIMIT_PER_MINUTE=6000\nfi/m);
});
