import { spawn } from 'node:child_process';
import net from 'node:net';
import { assertTestDatabase } from './test-database.mjs';

/** The real server with Ellie's approved-action worker running, on its own port, against the throwaway database. */
export async function ellieServer() {
  assertTestDatabase(process.env.SUPABASE_URL);
  const port = await new Promise((resolve, reject) => { const probe = net.createServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
  const child = spawn(process.execPath, ['--import', 'tsx', '-r', 'tsconfig-paths/register', 'server/src/index.ts'], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED: 'true', DISABLE_AGENT_WORKER: 'false', DISABLE_INTEGRATION_EVENT_WORKER: 'true', DISABLE_GMAIL_SYNC_WORKER: 'true', API_RATE_LIMIT_PER_MINUTE: '6000' } });
  let log = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log = (log + data).slice(-4000); });
  const origin = 'http://127.0.0.1:' + port;
  const stop = () => new Promise(resolve => { if (child.exitCode !== null) return resolve(); const hard = setTimeout(() => child.kill('SIGKILL'), 5000); child.once('exit', () => { clearTimeout(hard); resolve(); }); child.kill(); });
  for (let tries = 0; tries < 120; tries++) {
    if (child.exitCode !== null) break;
    if (await fetch(origin + '/api/health').then(response => response.ok, () => false)) return { origin, stop };
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  await stop(); throw new Error('The test server did not start: ' + log);
}
