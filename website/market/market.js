// Enerlectra Market: the live deal feed. Everything shown comes from /api/market,
// which Ellie keeps filling from original announcements and from submissions checked against their source.
import { RETURN_KEY, shareDeal } from './market-deal.js';
import { startFollow } from './market-follow.js';

const API = '/api/market';
const REFRESH_MS = 90_000;
const SITE = 'https://enerlectra.com';
const TYPE_LABEL = {FINANCING:'Financing',INVESTMENT:'Investment',ACQUISITION:'Acquisition',PPA:'Power purchase agreement',TENDER:'Tender',
  GRANT:'Grant',PROJECT:'Project',POLICY:'Policy',PARTNERSHIP:'Partnership',PRICE:'Prices'};

export function ago(iso, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
  const days = Math.round(hours / 24);
  return days < 14 ? days + (days === 1 ? ' day ago' : ' days ago')
    : new Date(iso).toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric'});
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'className') node.className = value; else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) if (child != null && child !== '') node.append(child);
  return node;
}
const safeLink = url => { try { const u = new URL(url); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null; } catch { return null; } };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Each deal's own Enerlectra brief page. */
export const briefPath = id => UUID.test(String(id)) ? '/market/deal/' + String(id).toLowerCase() : null;

export function dealCard(deal, now = Date.now()) {
  const link = safeLink(deal.sourceUrl);
  const brief = briefPath(deal.id);
  const tags = [...(deal.countries ?? []), ...(deal.technologies ?? [])].slice(0, 6);
  return el('li', {className:'market-deal', 'data-id':deal.id},
    el('div', {className:'market-deal-meta'},
      el('span', {className:'market-deal-type'}, TYPE_LABEL[deal.type] ?? 'Deal'),
      deal.amount ? el('span', {className:'market-deal-amount'}, deal.amount) : null,
      deal.tenderDeadline ? el('span', {className:'market-deal-deadline'}, (tenderClosed(deal.tenderDeadline, now) ? 'Closed ' : 'Closes ') + deal.tenderDeadline) : null,
      el('time', {datetime:deal.publishedAt, title:new Date(deal.publishedAt).toLocaleString('en-GB')}, ago(deal.publishedAt, now))),
    el('h3', {}, brief ? el('a', {href:brief, 'data-brief':true}, deal.headline) : deal.headline),
    deal.summary ? el('p', {className:'market-deal-summary'}, deal.summary) : null,
    deal.whyItMatters ? el('p', {className:'market-deal-why'}, el('strong', {}, 'Why it matters: '), deal.whyItMatters) : null,
    deal.type === 'TENDER' ? el('p', {className:'market-deal-unchecked'}, REPORTED_CALL) : null,
    el('div', {className:'market-deal-foot'},
      tags.length ? el('ul', {className:'market-deal-tags', 'aria-label':'Where and what'}, tags.map(t => el('li', {}, t))) : null,
      el('span', {className:'market-deal-source'}, deal.fromLinkedIn ? 'Shared on LinkedIn by ' + (deal.sharedBy ?? deal.publisher) : 'Source: ' + (deal.publisher ?? 'news'),
        deal.submitted && deal.sharedBy ? ' · Submitted by ' + deal.sharedBy : null,
        link ? [' · ', el('a', {href:link, rel:'noopener noreferrer nofollow', target:'_blank'}, deal.fromLinkedIn ? 'View the post' : 'Read the original source')] : null,
        deal.alsoReported?.length ? ' · Also reported by ' + deal.alsoReported.slice(0, 3).join(', ') : null),
      brief ? el('button', {type:'button', className:'market-share-button', 'data-share-url':SITE + brief, 'data-share-title':deal.headline}, 'Share') : null,
      brief ? el('span', {className:'market-share-status', role:'status', 'aria-live':'polite'}) : null));
}

/** A tender in the news is a report of a call. Ellie hasn't read the buyer's own notice for it. */
export const REPORTED_CALL = 'Reported call. Ellie hasn’t checked the buyer’s own notice, so read it before you spend time on a bid.';

/** Whether a reported tender deadline ("December 30, 2026") has passed: closed only after that whole day. */
export function tenderClosed(deadline, now = Date.now()) {
  const day = Date.parse(String(deadline ?? '').replace(/(\d)(st|nd|rd|th)\b/g, '$1'));
  return Number.isFinite(day) && day + 86_400_000 < now;
}

/** One open opportunity: who it suits, what the notice asks for, when to respond and the next step. */
export function opportunityCard(o, sourcingReady = false) {
  const notice = safeLink(o.noticeUrl);
  const checked = Date.parse(o.checkedAt);
  const portal = o.route === 'EGP';
  const facts = [
    o.buyer ? ['Buyer', o.buyer] : null,
    o.reference ? ['Tender reference', o.reference] : null,
    o.scope ? ['What is being bought', o.scope] : null,
    o.where ? ['Where', o.where] : null,
    ['Who it’s for', o.forWho],
    portal ? null : ['What the notice asks for', o.requirements?.length ? o.requirements.join(', ')
      : 'Ellie picked out no licences or papers. The notice has the full terms.'],
    o.terms?.length ? ['Terms on the notice', o.terms.join('. ') + '.'] : null,
    o.unknown?.length ? ['Not stated on the notice', o.unknown.join('. ') + '.'] : null,
    o.submission ? ['How to bid', o.submission] : null,
    ...(o.equipment?.length?[['Equipment requirements',o.equipment.length+' explicit equipment lines found; check the source and full scope before asking for prices.']]:[]),
    ['Respond by', o.respondByLabel],
    ['Next step', o.nextStep],
  ].filter(Boolean);
  return el('li', {className:'market-opp', 'data-id':o.id, id:jobAnchor(o.id)},
    el('div', {className:'market-deal-meta'},
      el('span', {className:'market-deal-type'}, 'Open opportunity'),
      el('span', {className:'market-deal-deadline'}, 'Respond by ' + o.respondByLabel)),
    el('h3', {}, o.title),
    el('dl', {className:'market-opp-facts'}, facts.map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v)))),
    el('div', {className:'market-opp-actions'},
      notice ? el('a', {className:'btn dark small', href:notice, rel:'noopener noreferrer nofollow', target:'_blank'}, portal ? 'View the notice on ZPPA e-GP' : 'View the buyer’s notice') : null,
      sourcingReady === true && UUID.test(String(o.id)) ? el('a',{className:'btn small',href:'/market/source/?opportunity='+encodeURIComponent(o.id)},'Cost equipment for this job'):null,
      Number.isFinite(checked) ? el('span', {className:'market-opp-checked'}, (portal ? 'Checked on the official e-GP notice on ' : 'Checked against the buyer’s notice on ')
        + new Date(checked).toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'Africa/Lusaka'}) + '.') : null));
}

/** The address of one job on the page, so a WhatsApp Channel update can link straight to it:
 * https://enerlectra.com/market/#job-<id>. Only ids made of letters, digits and dashes get one. */
export const jobAnchor = id => /^[A-Za-z0-9-]{1,64}$/.test(String(id ?? '')) ? 'job-' + id : null;

/** Bring a linked job into view once, after the jobs load. A link to a job that has closed lands on the list. */
export function showLinkedJob(root = document, hash = globalThis.location?.hash ?? '') {
  if (!/^#job-[A-Za-z0-9-]{1,64}$/.test(hash)) return false;
  const card = root.getElementById(hash.slice(1));
  if (!card) return false;
  card.scrollIntoView?.({block:'start'});
  return true;
}

/** Jobs whose respond-by time is still ahead. A page left open drops a job the moment it closes. */
export const stillOpen = (opportunities, now = Date.now()) => opportunities.filter(o => Date.parse(o.respondBy) > now);

export async function startOpportunities(root = document) {
  const list = root.getElementById('market-opps');
  if (!list) return;
  const empty = root.getElementById('market-opps-empty'), failed = root.getElementById('market-opps-error');
  const lead = root.querySelector('.market-opps-lead');
  let shown = []; let sourcingReady=false;
  const paint = () => {
    shown = stillOpen(shown);
    list.replaceChildren(...shown.map(o=>opportunityCard(o,sourcingReady)));
    empty.hidden = shown.length > 0;
    // With nothing open, one line says so; the explanation is for when there are jobs to read.
    if (lead) lead.hidden = shown.length === 0;
    showStart(root, 'work', true, shown.length);
  };
  try {
    const response = await fetch(API + '/opportunities', {credentials:'omit', headers:{Accept:'application/json'}, signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error('opportunities ' + response.status);
    const {opportunities = []} = await response.json();
    shown = opportunities;
    paint();
    showLinkedJob(root);
    setInterval(() => { if (shown.length && stillOpen(shown).length !== shown.length) paint(); }, 60_000);
    // Do not advertise sourcing unless all its existing gates are ready.
    try {const sr=await fetch(API+'/sourcing/status',{credentials:'omit',headers:{Accept:'application/json'},signal:AbortSignal.timeout(10000)});sourcingReady=sr.ok&&(await sr.json()).ready===true;if(sourcingReady)paint();}catch{}
  } catch {
    list.replaceChildren(); failed.hidden = false;
  } finally { list.setAttribute('aria-busy', 'false'); }
}

export const NO_OPPORTUNITIES = 'No verified open opportunities right now.';

/** Market's WhatsApp Channel. Empty until the Channel exists; set it to the Channel's own invite link
 * (https://whatsapp.com/channel/...) and the "Follow on WhatsApp" link appears. Updates are posted by hand. */
export const MARKET_CHANNEL_URL = '';

/** Only a real WhatsApp Channel invite link is shown; anything else keeps the link hidden. */
export const channelLink = url => /^https:\/\/(www\.)?whatsapp\.com\/channel\/[A-Za-z0-9]{10,40}$/.test(String(url ?? '')) ? String(url) : null;

export function startChannelLink(root = document, url = MARKET_CHANNEL_URL) {
  const link = channelLink(url);
  const places = [...root.querySelectorAll('[data-market-channel]')];
  for (const place of places) {
    const a = place.querySelector('a');
    if (!link || !a) { place.hidden = true; continue; }
    a.href = link;
    place.hidden = false;
  }
  return Boolean(link) && places.length > 0;
}
export const workNote = count => count === 0 ? NO_OPPORTUNITIES
  : count + (count === 1 ? ' open job' : ' open jobs') + ', each checked against the buyer’s own notice.';

/** A way to start shows only when it works: "Find work" once open opportunities load, "Find equipment" once
 * the server says a request can be carried through to an answer, not only accepted. */
function showStart(root, which, on, count) {
  const item = root.querySelector('[data-start="' + which + '"]');
  if (!item) return;
  item.hidden = !on;
  if (which === 'work' && on) { const note = item.querySelector('[data-start-work-note]'); if (note) note.textContent = workNote(count); }
  const section = root.querySelector('[data-market-start]');
  if (section) section.hidden = !section.querySelector('[data-start]:not([hidden])');
}

export async function startEquipment(root = document) {
  if (!root.querySelector('[data-start="equipment"]')) return;
  try {
    const response = await fetch(API + '/sourcing/status', {credentials:'omit', headers:{Accept:'application/json'}, signal:AbortSignal.timeout(10000)});
    const status = response.ok ? await response.json() : null;
    showStart(root, 'equipment', status?.ready === true);
  } catch { showStart(root, 'equipment', false); }
}

/** How long a feed may go without a new deal and still be called live. */
export const LIVE_FOR_MS = 48 * 3_600_000;
/**
 * The newest deal on all of Market, which is what "updated" should mean to a reader. Pass the unfiltered
 * feed: a filter shows fewer deals, not an older Market. "Live" only while the newest deal is recent.
 */
export function latestStory(deals, now = Date.now()) {
  const newest = deals.map(d => Date.parse(d.publishedAt)).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (!newest) return 'No deals published yet';
  const when = ago(new Date(newest).toISOString(), now);
  return now - newest <= LIVE_FOR_MS ? 'Live · latest deal ' + when : 'Latest deal ' + (/^\d+ (min|hour|day)/.test(when) ? when : 'on ' + when);
}

/** Filters live in the address, so Back, refresh and shared links keep them. */
export function filtersFrom(search) {
  const q = new URLSearchParams(search);
  const type = (q.get('type') ?? '').toUpperCase(), country = q.get('country') ?? '';
  return {type: TYPE_LABEL[type] ? type : '', country: /^[A-Za-z][A-Za-z .'-]{1,59}$/.test(country) ? country : ''};
}
export function filtersQuery({type, country}) {
  const q = new URLSearchParams();
  if (type) q.set('type', type.toLowerCase());
  if (country) q.set('country', country);
  const text = q.toString();
  return text ? '?' + text : '';
}

async function getDeals(params) {
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  const response = await fetch(API + '/deals?' + query, {credentials:'omit', headers:{Accept:'application/json'}, signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error('feed ' + response.status);
  return response.json();
}

export function startMarketFeed(root = document) {
  const feed = root.getElementById('market-feed');
  if (!feed) return;
  const pulse = root.getElementById('market-pulse'), empty = root.getElementById('market-empty');
  const more = root.getElementById('market-more'), fresh = root.getElementById('market-new');
  const country = root.getElementById('market-country');
  const state = {type:'', country:'', next:null, seen:new Set(), pending:[], newest:null, pages:1, ...filtersFrom(location.search)};
  const storage = globalThis.sessionStorage;
  const here = () => location.pathname + filtersQuery(state);
  function showFilters() {
    for (const button of root.querySelectorAll('.market-filters [data-type]')) button.setAttribute('aria-pressed', String(button.dataset.type === state.type));
    if (country) country.value = state.country;
  }
  function remember() { history.replaceState(history.state, '', here()); }
  // Leaving for a brief page: keep where the reader was, so Back returns to the same place.
  feed.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    const share = target?.closest('[data-share-url]');
    if (share) { void shareDeal(share, share.nextElementSibling); return; }
    if (target?.closest('a[data-brief]')) {
      try { storage?.setItem(RETURN_KEY, JSON.stringify({url:here(), y:Math.round(scrollY), pages:state.pages})); } catch { /* private mode */ }
    }
  });

  function setPulse(text) { if (pulse) pulse.textContent = text; }
  function render(deals, append) {
    if (!append) { feed.replaceChildren(); state.seen.clear(); }
    for (const deal of deals) if (!state.seen.has(deal.id)) { state.seen.add(deal.id); feed.append(dealCard(deal)); }
    const count = feed.children.length;
    empty.hidden = count > 0;
    if (!count) empty.textContent = state.type || state.country ? 'No deals of this kind yet. Ellie adds new ones as they are reported.'
      : 'Ellie is reading today’s energy news. The first deals appear here within minutes.';
  }
  async function load(append = false) {
    feed.setAttribute('aria-busy', 'true');
    try {
      const result = await getDeals({type:state.type, country:state.country, before:append ? state.next : null, limit:'20'});
      render(result.deals, append);
      state.next = result.next; more.hidden = !result.next;
      state.pages = append ? state.pages + 1 : 1;
      if (!append) { state.newest = result.deals[0]?.publishedAt ?? null; state.pending = []; fresh.hidden = true; }
      if (!append) setPulse(latestStory(state.type || state.country ? (await getDeals({limit:'1'})).deals : result.deals));
    } catch {
      setPulse('The feed could not be reached. Retrying shortly.');
    } finally { feed.setAttribute('aria-busy', 'false'); }
  }
  async function poll() {
    if (document.hidden) return;
    try {
      const result = await getDeals({type:state.type, country:state.country, limit:'20'});
      const incoming = result.deals.filter(d => !state.seen.has(d.id) && (!state.newest || d.publishedAt >= state.newest));
      if (!feed.children.length && result.deals.length) { render(result.deals, false); state.newest = result.deals[0].publishedAt; state.next = result.next; more.hidden = !result.next; }
      else if (incoming.length) {
        state.pending = incoming;
        fresh.textContent = incoming.length === 1 ? 'Show 1 new deal' : 'Show ' + incoming.length + ' new deals';
        fresh.hidden = false;
      }
      setPulse(latestStory(state.type || state.country ? (await getDeals({limit:'1'})).deals : result.deals));
    } catch { /* keep what is shown; the next poll tries again */ }
  }
  fresh.addEventListener('click', () => {
    for (const deal of [...state.pending].reverse()) if (!state.seen.has(deal.id)) { state.seen.add(deal.id); feed.prepend(dealCard(deal)); }
    state.newest = state.pending[0]?.publishedAt ?? state.newest; state.pending = []; fresh.hidden = true; empty.hidden = feed.children.length > 0;
  });
  more.addEventListener('click', () => void load(true));
  for (const button of root.querySelectorAll('.market-filters [data-type]')) button.addEventListener('click', () => {
    for (const other of root.querySelectorAll('.market-filters [data-type]')) other.setAttribute('aria-pressed', String(other === button));
    state.type = button.dataset.type; remember(); void load(false);
  });
  country?.addEventListener('change', () => { state.country = country.value; remember(); void load(false); });
  setInterval(poll, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void poll(); });
  showFilters();
  void restore();
  // Coming back from a brief page: load as many pages as were open, then return to the same spot.
  async function restore() {
    let saved = null;
    try { saved = JSON.parse(storage?.getItem(RETURN_KEY) ?? 'null'); storage?.removeItem(RETURN_KEY); } catch { /* ignore */ }
    await load(false);
    if (!saved || saved.url !== here()) return;
    for (let page = 1; page < Math.min(Number(saved.pages) || 1, 5) && state.next; page++) await load(true);
    if (Number.isFinite(saved.y)) scrollTo(0, saved.y);
  }
}

export function startShareForm(root = document) {
  const form = root.getElementById('market-share-form');
  if (!form) return;
  const status = root.getElementById('market-share-status');
  const messages = {MARKET_POST_LINK_INVALID:'Paste the full https:// link to the public page where the deal was announced.',
    MARKET_POST_TEXT_TOO_SHORT:'Copy a few lines of the announcement, with any amounts and dates.', MARKET_POST_COMPANY_REQUIRED:'Add your company name.',
    MARKET_POST_LIMIT:'Too many submissions from here in the last hour. Try again later.'};
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const button = form.querySelector('button[type=submit]');
    button.disabled = true; status.textContent = 'Sending…';
    try {
      const response = await fetch(API + '/posts', {method:'POST', credentials:'omit', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data), signal:AbortSignal.timeout(10000)});
      const body = await response.json().catch(() => ({}));
      if (!response.ok) { status.textContent = messages[body.code] ?? 'That could not be sent. Try again.'; return; }
      form.reset();
      status.textContent = body.duplicate ? 'We already have this link for review.' : 'Thanks, we received it. We check every submission against its source before anything is published.';
    } catch { status.textContent = 'That could not be sent. Check your connection and try again.'; }
    finally { button.disabled = false; }
  });
}

/** The three newest deals on the home page. */
export async function startHomePreview(root = document) {
  const list = root.getElementById('home-market-deals');
  if (!list) return;
  const status = root.getElementById('home-market-status');
  list.addEventListener('click', event => {
    const share = event.target instanceof Element ? event.target.closest('[data-share-url]') : null;
    if (share) void shareDeal(share, share.nextElementSibling);
  });
  try {
    const result = await getDeals({limit:'3'});
    list.replaceChildren(...result.deals.map(deal => dealCard(deal)));
    status.textContent = result.deals.length ? '' : 'Ellie is reading today’s energy news. New deals appear on Market within minutes.';
  } catch { status.textContent = 'Open Market to see the latest deals.'; }
}

if (typeof document !== 'undefined') {
  const start = () => { void startOpportunities(); void startEquipment(); startMarketFeed(); startShareForm(); void startHomePreview(); void startFollow(); startChannelLink(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
}
