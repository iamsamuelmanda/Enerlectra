import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assertTestDatabase } from '../support/test-database.mjs';

const run = promisify(execFile);
const fixture = fileURLToPath(new URL('../fixtures/native-support-browser/', import.meta.url));
const root = fileURLToPath(new URL('../../client/', import.meta.url));

async function missingChromiumLibraries(executable,env) {
  const {stdout}=await run('ldd',[executable],{env,timeout:15000,maxBuffer:32768});
  return stdout.split(/\r?\n/).flatMap(line=>{
    const missing=line.match(/^\s*([\w.+-]+)\s*=>\s*not found/);
    return missing ? [missing[1]] : [];
  });
}

export function canProvisionProtectedBrowser({ container, uid, distro, job, branch, protectedRef }) {
  return container && uid === 0 && branch === 'main' && protectedRef === 'true'
    && (job === 'authenticated-candidate-gates' || job === 'authenticated-live-gates')
    && /^ID=debian$/m.test(distro) && /^VERSION_CODENAME=bookworm$/m.test(distro);
}

async function verifyChromiumLibraries(executable, env, routing) {
  let missing=await missingChromiumLibraries(executable,env);
  if(!missing.length)return;
  const container=(await Promise.all(['/.dockerenv','/run/.containerenv'].map(
    path=>access(path).then(()=>true,()=>false)))).some(Boolean);
  const distro=await readFile('/etc/os-release','utf8');
  if(!canProvisionProtectedBrowser({container,uid:process.getuid?.(),distro,
    job:process.env.CI_JOB_NAME,branch:process.env.CI_COMMIT_BRANCH,protectedRef:process.env.CI_COMMIT_REF_PROTECTED})) {
    throw new Error('Chromium runtime libraries missing: '+missing.join(', '));
  }
  // The pinned Playwright CLI installs Debian packages only inside the
  // disposable protected main/candidate job container. It never sees database credentials.
  await run(process.execPath,[join(fixture,'node_modules/playwright-core/cli.js'),'install-deps','chromium'],
    {cwd:fixture,env:{...routing,DEBIAN_FRONTEND:'noninteractive'},timeout:300000,maxBuffer:1048576});
  missing=await missingChromiumLibraries(executable,env);
  if(missing.length)throw new Error('Chromium runtime libraries still missing: '+missing.join(', '));
}

export async function prepareNativeSupportBrowser() {
  const scratch = await mkdtemp(join(tmpdir(),'native-support-browser-'));
  // Package processes and Chromium do not inherit the test database keys.
  const env = {PATH:process.env.PATH,HOME:scratch,TMPDIR:scratch,LANG:'C.UTF-8',
    npm_config_cache:join(scratch,'npm-cache'),npm_config_registry:'https://registry.npmjs.org/'};
  // Honor runner routing and certificate settings without inheriting secrets.
  const npmEnv={...env,npm_config_fetch_retries:'1'};
  for(const name of ['HTTPS_PROXY','HTTP_PROXY','https_proxy','http_proxy',
    'npm_config_https_proxy','npm_config_proxy','NPM_CONFIG_HTTPS_PROXY','NPM_CONFIG_PROXY']){
    const value=process.env[name];
    if(!value) continue;
    try{
      const proxy=new URL(value);
      if(['http:','https:'].includes(proxy.protocol)&&!proxy.username&&!proxy.password)npmEnv[name]=value;
    }catch{}
  }
  for(const name of ['NODE_EXTRA_CA_CERTS','SSL_CERT_FILE']){
    const value=process.env[name];
    if(value?.startsWith('/'))npmEnv[name]=value;
  }
  const clean = () => rm(scratch,{recursive:true,force:true});
  try {
    for (const cwd of [fixture,root]) await run('npm',['ci','--ignore-scripts','--no-audit','--no-fund'],
      {cwd,env:npmEnv,timeout:180000,maxBuffer:262144});
    const {stdout}=await run(process.execPath,['--input-type=module','-e',
      "import browser from '@sparticuz/chromium';console.log(await browser.executablePath());"],
      {cwd:fixture,env,timeout:90000,maxBuffer:32768});
    const executablePath=stdout.trim();
    assert.equal(executablePath,join(scratch,'chromium'),'Chromium must be isolated to this test');
    await verifyChromiumLibraries(executablePath,env,npmEnv);
    const {chromium}=await import('../fixtures/native-support-browser/node_modules/playwright-core/index.mjs');
    return { chromium, executablePath, env, clean };
  } catch (error) {
    await clean();
    if(error instanceof Error && error.message.startsWith('Chromium runtime libraries')) throw error;
    const exitCode=typeof error?.code==='number' || typeof error?.code==='string' ? ' ('+error.code+')' : '';
    throw new Error('Could not prepare pinned browser and client dependencies for protected Support test'+exitCode);
  }
}


// The protected runner serves a cold Vite application. All fonts, icons, and
// optimized modules need not reach window.load before the real form is usable.
// Still require the real visible sign-in controls, and never inject a session.
export async function waitForWorkspaceSignInForm(page, origin) {
  const failed = [];
  const remember = request => {
    try {
      const path = new URL(request.url()).pathname;
      // Record only resource type and a bounded error category, never URLs or credentials.
      if (path && failed.length < 8) failed.push(request.resourceType()+': '+(request.failure()?.errorText?.slice(0,80)||'failed'));
    } catch {}
  };
  page.on('requestfailed', remember);
  try {
    const response = await page.goto(origin+'/signin', {waitUntil:'commit',timeout:30_000});
    assert.ok(response?.ok(), 'Sign-in document did not return a successful response');
    const email=page.getByLabel('Email',{exact:true});
    const password=page.getByLabel('Password',{exact:true});
    const submit=page.getByRole('button',{name:'Sign in',exact:true});
    await Promise.all([email.waitFor({state:'visible',timeout:60_000}),password.waitFor({state:'visible',timeout:60_000}),submit.waitFor({state:'visible',timeout:60_000})]);
    return {email,password,submit};
  } catch (error) {
    throw new Error('Sign-in form was not usable: '+error.name+'; '+failed.join(', '),{cause:error});
  } finally {
    page.off('requestfailed',remember);
  }
}

export async function openNativeSupportBrowser({ backend, organizationId, caseId, url, anon }) {
  assertTestDatabase(url);
  assert.equal(new URL(backend).hostname,'127.0.0.1');
  assert.ok(anon.startsWith('sb_publishable_') || JSON.parse(Buffer.from(anon.split('.')[1],'base64url').toString()).role==='anon',
    'Browser requires a public anon credential');
  const {chromium,executablePath,env,clean}=await prepareNativeSupportBrowser();
  let vite,browser;
  try {
    const {createServer}=await import('../../client/node_modules/vite/dist/node/index.js');
    vite = await createServer({
    root, envDir:false, envPrefix:'NATIVE_SUPPORT_BROWSER_PUBLIC_', configFile: fileURLToPath(new URL('../../client/vite.config.ts', import.meta.url)),
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(url),
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify(anon),
    },
    server: { host:'127.0.0.1',port:0,proxy:{'/api':{target:backend}} },
  });
    await vite.listen();
    browser = await chromium.launch({executablePath,headless:true,env});
    const port = vite.httpServer.address().port;
    async function open(identity, view) {
      const context = await browser.newContext();
      const page = await context.newPage();
      const query = new URLSearchParams({organization:organizationId,case:caseId,view});
      await page.goto('http://127.0.0.1:'+port+'/test/native-support-browser.html?'+query);
      await page.getByLabel('Email').fill(identity.email);
      try { await page.getByLabel('Password').fill(identity.password); }
      catch { throw new Error('Could not enter the synthetic browser sign-in'); }
      await page.getByRole('button',{name:'Sign in',exact:true}).click();
      return page;
    }
    async function openWorkspace(identity) {
      const context = await browser.newContext({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:2 });
      // The browser may talk only to the isolated application and public-auth test project.
      const origin='http://127.0.0.1:'+port;
      await context.route('**/*', route=>{
        const target=new URL(route.request().url());
        return target.origin===origin||target.origin===new URL(url).origin ? route.continue() : route.abort();
      });
      const page=await context.newPage();
      const {email,password,submit}=await waitForWorkspaceSignInForm(page,origin);
      await email.fill(identity.email);
      await password.fill(identity.password);
      await submit.click();
      await page.waitForURL('**/workspace',{timeout:30_000});
      return page;
    }
    return {open, openWorkspace, async close(){try{await browser.close();}finally{try{await vite.close();}finally{await clean();}}}};
  } catch (error) {
    try { await browser?.close(); } finally { try { await vite?.close(); } finally { await clean(); } }
    throw error;
  }
}
