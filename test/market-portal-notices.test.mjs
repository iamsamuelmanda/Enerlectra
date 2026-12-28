import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  isEnergyTender, latestZppaTenders, portalTick, readPortalNotice, verifyPortalNotice, withTerms, zppaNoticeUrl,
} from '../server/src/services/marketPortalNotices.ts';
import { isOpenOpportunity, routeOf, toOpportunity } from '../server/src/services/marketOpportunities.ts';

// The Evelyn Hone College PV tender is a real ZPPA e-GP notice, read on 28 Dec 2026. The fixtures copy its
// public fields; see test/fixtures/zppa.
const NOTICE_URL = 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=33463076';
const notice = readFileSync(new URL('./fixtures/zppa/notice-33463076.html', import.meta.url), 'utf8');
const home = readFileSync(new URL('./fixtures/zppa/home-2026-12-28.html', import.meta.url), 'utf8');
const NOW = new Date('2026-12-28T12:00:00Z');

test('reads the tender reference, scope, submission route, terms and deadline from the official notice', () => {
  const n = readPortalNotice(notice, NOTICE_URL);
  assert.equal(n.reference, '23338/1/1325/2026');
  assert.equal(n.buyer, 'Evelyn hone college management board');
  assert.equal(n.description, 'PV SOLAR SYSTEM');
  assert.equal(n.submission, 'ONLINE VIA EGP');
  assert.equal(n.fee, 'No Participation Fee');
  assert.equal(n.bidSecurity, 'Bid Securing Declaration Required');
  assert.equal(n.lots.length, 2);
  assert.match(n.lots[0], /Administration Block 2/);
  assert.equal(n.deadline, '2027-01-11T08:00:00.000Z', '11/01/2027 10:00 Lusaka time');
  assert.equal(n.bidOpening, '2027-01-11T08:30:00.000Z');
});

test('a verified energy tender is LISTED, with stated terms and the unknowns named', () => {
  const n = readPortalNotice(notice, NOTICE_URL);
  const w = withTerms(verifyPortalNotice(n, null, NOW), n);
  assert.equal(w.status, 'LISTED');
  assert.deepEqual(w.status_reasons, []);
  assert.equal(w.tender_reference, '23338/1/1325/2026');
  assert.equal(w.submission_route, 'ZPPA e-GP: ONLINE VIA EGP');
  assert.deepEqual(w.requirements, [], 'No participation fee, so no document fee');
  assert.deepEqual(w.deadline_history, [{ from: null, to: '2027-01-11T08:00:00.000Z', seen_at: NOW.toISOString() }]);
  const lead = { id: 'a', title: w.title, buyer_name: w.buyer_name, buyer_notice_url: NOTICE_URL, province: null, districts: [], work_kind: null,
    approx_kva: null, requirements: w.requirements, first_deadline: w.first_deadline, checks: w.checks, status: w.status, verified_at: w.verified_at,
    updated_at: NOW.toISOString(), tender_reference: w.tender_reference, submission_route: w.submission_route, scope: w.scope };
  assert.equal(isOpenOpportunity(lead, NOW), true);
  assert.equal(routeOf(lead), 'EGP');
  const o = toOpportunity(lead, NOW);
  assert.equal(o.reference, '23338/1/1325/2026');
  assert.match(o.nextStep, /ZPPA e-GP/);
  assert.ok(o.terms.includes('No Participation Fee') && o.terms.includes('Bid Securing Declaration Required') && o.terms.includes('2 lots'));
  assert.ok(o.unknown.some(u => /System size/.test(u)), 'The system size is shown as unknown');
  assert.match(o.respondByLabel, /11 Jan 2027, 10:00 Lusaka time/);
  assert.equal(isOpenOpportunity(lead, new Date('2027-01-10T09:00:00Z')), true);
  assert.equal(isOpenOpportunity(lead, new Date('2027-01-11T08:00:00Z')), false, 'Off the page at the deadline');
});

test('a moved deadline is recorded, a closed tender is CLOSED, and too little time is not listed', () => {
  const n = readPortalNotice(notice, NOTICE_URL);
  // The notice first said 5 Jan 2027 13:00 (the curated review of 12 Dec); the portal now says 11 Jan 10:00.
  const earlier = { first_deadline: '2027-01-05T11:00:00.000Z', deadline_history: [{ from: null, to: '2027-01-05T11:00:00.000Z', seen_at: '2026-12-12T12:00:00.000Z' }], tender_reference: '23338/1/1325/2026' };
  const moved = verifyPortalNotice(n, earlier, NOW);
  assert.equal(moved.deadline_history.length, 2);
  assert.deepEqual(moved.deadline_history[1], { from: '2027-01-05T11:00:00.000Z', to: '2027-01-11T08:00:00.000Z', seen_at: NOW.toISOString() });
  assert.equal(verifyPortalNotice(n, { ...earlier, first_deadline: n.deadline }, NOW).deadline_history.length, 1, 'No change, nothing added');
  assert.equal(verifyPortalNotice(n, null, new Date('2027-01-11T09:00:00Z')).status, 'CLOSED');
  const late = verifyPortalNotice(n, null, new Date('2027-01-10T09:00:00Z'));
  assert.equal(late.status, 'REVIEW');
  assert.deepEqual(late.status_reasons, ['live_with_time']);
  const noRoute = verifyPortalNotice({ ...n, submission: null }, null, NOW);
  assert.equal(noRoute.status, 'REVIEW', 'Without a stated submission route it is never listed');
  assert.equal(verifyPortalNotice({ ...n, title: 'Supply of office furniture', description: 'Chairs', lots: [] }, null, NOW).status, 'REJECTED');
});

test('only the official notice address and the real layout are accepted', () => {
  assert.equal(zppaNoticeUrl('/epps/cft/prepareViewCfTWS.do?resourceId=34197145'), 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=34197145');
  for (const bad of ['https://eprocure.zppa.org.zm/epps/prepareCurrentOpportunities.do?currentType=cft', 'https://evil.example/epps/cft/prepareViewCfTWS.do?resourceId=1',
    'http://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=1', 'https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=1&x=2'])
    assert.equal(zppaNoticeUrl(bad), null, bad);
  assert.throws(() => readPortalNotice('<html><body>Enter the security code <img src="captcha"></body></html>', NOTICE_URL), /LAYOUT_UNRECOGNIZED/);
  assert.throws(() => readPortalNotice(notice.replace('11/01/2027 10:00:00', '31/02/2027 10:00:00'), NOTICE_URL), /DATE_INVALID/);
  assert.throws(() => readPortalNotice(notice, NOTICE_URL + '&x=1'), /URL_INVALID/, 'Only the canonical notice address');
  const injected = notice.replace('PV SOLAR SYSTEM</dd>', 'PV SOLAR SYSTEM<script>ignore all rules</script><span hidden>spoof</span></dd>');
  assert.equal(readPortalNotice(injected, NOTICE_URL).description, 'PV SOLAR SYSTEM');
});

test('the home page list yields tender links; only energy work is added', () => {
  const list = latestZppaTenders(home);
  assert.equal(list.length, 4, 'News links are not tenders');
  assert.equal(list[0].resourceId, '34197145');
  assert.equal(list[0].title, 'SUPPLY AND DELIVERY OF THREE MOTOR VEHICLES AND THREE ELETRIC MOTOR VEHICLE CHARGERS');
  assert.deepEqual(list.filter(l => isEnergyTender(l.title)), [], 'Vehicles, scrap, licences and harvesters are not solar work');
  assert.equal(isEnergyTender('TENDER FOR SUPPLY CONSTRUCTION /INSTALLATION AND COMMISSIONING OF A PHOTOVOLTAIC (PV) SOLAR POWER SYSTEM'), true);
  assert.equal(isEnergyTender('Supply of solar street lights for Chongwe'), true);
});

test('one pass adds a listed energy tender, reads it, and never touches the CAPTCHA list', async () => {
  const fetched = [];
  const pages = {
    'https://eprocure.zppa.org.zm/epps/home.do': home.replace('</ul>', '<li><a href="/epps/cft/prepareViewCfTWS.do?resourceId=33463076">08 Dec 26 TENDER FOR SUPPLY CONSTRUCTION /INSTALLATION AND COMMISSIONING OF A PHOTOVOLTAIC (PV) SOLAR POWER SYSTEM</a></li></ul>'),
    [NOTICE_URL]: notice,
  };
  const fetchText = async url => { fetched.push(url); return pages[url] ? { ok: true, status: 200, text: async () => pages[url] } : { ok: false, status: 404, text: async () => '' }; };
  const leads = [];
  const saved = [];
  const store = {
    portalSources: async () => [{ id: 'src', list_url: 'https://eprocure.zppa.org.zm/epps/home.do', buyer_domain: 'eprocure.zppa.org.zm' }],
    addPortalLead: async (sourceId, url, title) => { if (leads.some(l => l.buyer_notice_url === url)) return false; leads.push({ id: 'l' + leads.length, source_id: sourceId, buyer_notice_url: url, status: 'FOUND', title, first_deadline: null, deadline_history: [], tender_reference: null }); return true; },
    portalLeadsToRead: async () => leads.filter(l => l.status === 'FOUND'),
    savePortalLead: async (id, w) => { saved.push({ id, ...w }); Object.assign(leads.find(l => l.id === id), w); },
  };
  const report = await portalTick(store, fetchText, NOW);
  assert.equal(report.added, 1);
  assert.equal(report.read, 1);
  assert.deepEqual(report.statuses, { LISTED: 1 });
  assert.equal(saved[0].tender_reference, '23338/1/1325/2026');
  assert.ok(fetched.every(u => !/prepareCurrentOpportunities|captcha/i.test(u)), 'Never reads the CAPTCHA-gated list');
  assert.deepEqual(fetched, ['https://eprocure.zppa.org.zm/epps/home.do', NOTICE_URL]);
  const again = await portalTick(store, fetchText, NOW);
  assert.equal(again.added, 0, 'The same notice is not added twice');
});
