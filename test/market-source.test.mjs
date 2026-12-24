import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateAddress, publicHttpUrl, articleText, readArticle, googleNewsArticleId, decodeLegacyGoogleNewsId, decodeGoogleNewsUrl, originalSourceUrl }
  from '../server/src/services/marketSource.ts';

const publicDns = async () => [{ address: '93.184.216.34' }];
const article = (body) => `<html><head><title>Story</title><meta name="description" content="A short description of the story."></head>
<body><nav><p>Home News About Contact Subscribe to our newsletter today please</p></nav><article><h1>Story</h1>${body}</article>
<footer><p>Copyright and cookie notice for this website, all rights reserved.</p></footer><script>alert(1)</script></body></html>`;
const longText = '<p>The African Development Bank approved a $400 million loan to Nigeria to support reforms in the power sector this week.</p>'
  + '<p>The financing will help the Transmission Company of Nigeria expand capacity and connect more homes and businesses.</p>';

test('only public addresses are ever fetched', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1'])
    assert.equal(isPrivateAddress(ip), true, ip);
  assert.equal(isPrivateAddress('93.184.216.34'), false);
  assert.equal(await publicHttpUrl('http://169.254.169.254/latest/meta-data'), null);
  assert.equal(await publicHttpUrl('https://localhost/x'), null);
  assert.equal(await publicHttpUrl('https://user:pw@example.com/'), null);
  assert.equal(await publicHttpUrl('https://example.com:8443/'), null);
  assert.equal(await publicHttpUrl('ftp://example.com/'), null);
  assert.equal(await publicHttpUrl('https://rebind.example.com/', async () => [{ address: '10.0.0.5' }]), null, 'A name that resolves to a private address is refused');
  assert.equal((await publicHttpUrl('https://example.com/a', publicDns))?.href, 'https://example.com/a');
});

test('an article is read from its main text, without menus, footers or scripts', () => {
  const read = articleText(article(longText));
  assert.equal(read.title, 'Story'); assert.equal(read.description, 'A short description of the story.');
  assert.match(read.text, /\$400 million loan to Nigeria/);
  assert.doesNotMatch(read.text, /newsletter|cookie|alert/);
});

test('reading follows redirects only to public pages and needs enough text', async () => {
  const pages = {
    'https://short.example.com/a': new Response(null, { status: 301, headers: { location: 'https://news.example.com/story' } }),
    'https://news.example.com/story': new Response(article(longText), { headers: { 'content-type': 'text/html' } }),
    'https://evil.example.com/a': new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } }),
    'https://thin.example.com/a': new Response('<p>Too short.</p>', { headers: { 'content-type': 'text/html' } }),
    'https://pdf.example.com/a': new Response('%PDF', { headers: { 'content-type': 'application/pdf' } }),
  };
  const fetcher = async (url) => pages[url] ?? new Response('', { status: 404 });
  const read = await readArticle('https://short.example.com/a', { fetcher, resolve: publicDns });
  assert.equal(read.url, 'https://news.example.com/story'); assert.match(read.text, /Transmission Company of Nigeria/);
  for (const url of ['https://evil.example.com/a', 'https://thin.example.com/a', 'https://pdf.example.com/a', 'https://missing.example.com/a'])
    assert.equal(await readArticle(url, { fetcher, resolve: publicDns }), null, url);
});

test('the publisher link behind a Google News link is found', async () => {
  const target = 'https://www.esi-africa.com/finance/afdb-nigeria-loan/';
  const legacyId = Buffer.concat([Buffer.from([0x08, 0x13, 0x22, target.length]), Buffer.from(target), Buffer.from([0xd2, 0x01, 0x00])])
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.equal(googleNewsArticleId('https://news.google.com/rss/articles/' + legacyId + '?oc=5'), legacyId);
  assert.equal(googleNewsArticleId('https://example.com/rss/articles/' + legacyId), null);
  assert.equal(decodeLegacyGoogleNewsId(legacyId), target);
  assert.equal(await originalSourceUrl('https://news.google.com/rss/articles/' + legacyId + '?oc=5'), target);

  const newId = 'AU_yqLN' + 'x'.repeat(40);
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push([url, init?.method ?? 'GET']);
    if (url.endsWith(newId)) return new Response(`<div jscontroller="x" data-n-a-sg="SIG123" data-n-a-ts="1766000000"></div>`);
    const req = new URLSearchParams(init.body).get('f.req');
    assert.match(req, /Fbv4je/); assert.match(req, /SIG123/); assert.match(req, /1766000000/);
    return new Response(`)]}'\n[["wrb.fr","Fbv4je","[\\"garturlres\\",\\"${target}\\",1]",null,null,null,"generic"]]`);
  };
  assert.equal(await decodeGoogleNewsUrl('https://news.google.com/rss/articles/' + newId, { fetcher }), target);
  assert.deepEqual(calls.map(c => c[1]), ['GET', 'POST']);
  assert.equal(await decodeGoogleNewsUrl('https://news.google.com/rss/articles/' + newId, { fetcher: async () => new Response('blocked', { status: 429 }) }), null);
  assert.equal(await originalSourceUrl('https://news.google.com/search?q=x'), null, 'A Google page that is not an article is never treated as the source');
  assert.equal(await originalSourceUrl('https://www.zesco.co.zm/notice'), 'https://www.zesco.co.zm/notice');
});
