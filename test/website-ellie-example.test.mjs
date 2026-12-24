import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const read = path => readFile(new URL('../website/' + path, import.meta.url), 'utf8');

test('homepage removes the Ellie hero example without removing signup or the separate first-job guide', async () => {
  const [home, ellie, css] = await Promise.all(['index.html', 'ellie/index.html', 'styles.css'].map(read));
  assert.doesNotMatch(home, /Ellie · guided example|The battery isn’t charging\.|ellie-flow-title/);
  assert.match(home, /class="wrap hero-grid hero-copy-only"/);
  assert.match(css, /\.hero-grid\.hero-copy-only\{grid-template-columns:minmax\(0,1fr\)\}/);
  assert.match(home, /https:\/\/app\.enerlectra\.com\/signin\?mode=signup/);
  assert.match(home, /id="demo"/);
  assert.match(home, /Sample only.*Nothing here changes a real case/);
  assert.match(ellie, /Guided example/);
  assert.doesNotMatch(ellie, /Live Demo/i);
  assert.match(css, /\(prefers-reduced-motion:reduce\)\{\.ellie-flow ol\{perspective:none;[^}]+\}\.ellie-flow li\{transform:none/);
});

test('sample reports verification only when the dated result is selected', async () => {
  const script = await read('script.js');
  let onChange;
  const result = {textContent:''};
  const example = {querySelector:()=>result,addEventListener:(event,callback)=>{assert.equal(event,'change');onChange=callback;}};
  class Input { constructor(value){this.value=value;this.name='sample-reading';} }
  runInNewContext(script,{document:{querySelector:selector=>selector==='.ellie-reading'?example:null},HTMLInputElement:Input});
  assert.equal(result.textContent,'');
  onChange({target:new Input('visit')});
  assert.match(result.textContent,/^Not verified/);
  onChange({target:new Input('reading')});
  assert.match(result.textContent,/^Sample result: verified/);
});

test('all public pages share the same light shell and legal links', async () => {
  const pages=['index.html','platform/index.html','ellie/index.html','industries/index.html','privacy-policy/index.html','terms-of-use/index.html','data-deletion/index.html'];
  for(const path of pages){
    const html=await read(path);
    assert.match(html, /href="\/site-depth\.css"/, path);
    assert.match(html, /mailto:hello@enerlectra\.com(?:[?"])/i, path);
    assert.doesNotMatch(html, /enerlectra\.energy(?:@|%40)gmail\.com/i, path);
    assert.doesNotMatch(html, /Live Demo|☰|🏗|🔧|⚡|🏭|✉️|💼|●/i, path);
    const footer=html.slice(Math.max(html.lastIndexOf('<footer'),html.lastIndexOf('<div class="policy-footer"')));
    for(const slug of ['privacy-policy','terms-of-use','data-deletion'])assert.ok(footer.includes('href="/'+slug+'/"'),path+' '+slug);
  }
  const industry=await read('industries/index.html');
  assert.equal((industry.match(/<details class="industry-workflow">/g)??[]).length,4);
  assert.doesNotMatch(industry,/href="#(?:epc|om|paygo|ci)">Explore/);
  const css=await read('site-depth.css');
  assert.ok(Buffer.byteLength(css)<5100);
});

test('public homepage begins with an editorial pitch and keeps contact honest', async () => {
  const [home, platform, depth]=await Promise.all(['index.html','platform/index.html','site-depth.css'].map(read));
  assert.match(home,/FOR SOLAR AND RENEWABLE ENERGY TEAMS/);
  assert.doesNotMatch(home,/class="(?:capabilities-grid|byot-grid|industry-grid)"/);
  assert.match(home,/href="\/platform\/#connections"/);
  assert.match(platform,/id="connections"/);
  assert.match(home,/id="demo-request" method="post" action="\/api\/market\/demo-request"/);
  assert.match(home,/Request a Demo<\/button>/);
  assert.doesNotMatch(home,/Open email draft/);
  assert.match(home,/hello@enerlectra\.com/);
  assert.match(depth,/\.first-job-paths,.detail-cards,.workflow,.capabilities-grid,.capabilities,.byot-grid,.industry-grid,.contact-options\{display:block\}/);
});
