import { pdfEquipmentRequirements, publicEquipmentRows, type EquipmentRead } from './marketEquipmentRequirements.js';
import { robotsAllows, type FetchText } from './marketSourcingSearch.js';

// Enerlectra Market demand finder, part 1: finding and verifying leads (migration 267).
//
// Ellie looks only where she may: a buyer's own procurement page (and only the paths robots.txt
// allows), or a lead a person forwarded to her. A lead seen on a repost is never trusted on its own:
// Ellie reads the notice the buyer itself published and checks the deadline and the response address
// there. Only explicit email-pack RFQs enter the existing outreach path; broader demand is reviewed privately.
// Notice text is read as data. Nothing in it is followed, and none of it is published.

export const DEMAND_USER_AGENT = 'EnerlectraMarketDemand/0.1 (+https://enerlectra.com/market)';
const MIN_HOURS_TO_ACT = 48;
const LUSAKA_OFFSET_HOURS = 2; // Africa/Lusaka is UTC+2 all year.

export type WorkKind = 'SMALL_COMMERCIAL' | 'RESIDENTIAL' | 'MAINTENANCE_RETROFIT' | 'LARGE_MULTI_SITE' | 'SOLAR_PUMPING';
export type Paper = 'ERB_LICENCE' | 'EIZ_FIRM' | 'EIZ_PRACTISING' | 'PACRA' | 'ZRA_TAX_CLEARANCE' | 'NAPSA_COMPLIANCE' | 'WCF_COMPLIANCE' | 'NCC_GRADE';
export type Requirement = Paper | 'SITE_VISIT' | 'MIN_TURNOVER' | 'CITIZEN_PREFERENCE' | 'SIMILAR_EXPERIENCE' | 'REFERENCES' | 'DOCUMENT_FEE';

export type DemandSource = {
  id: string; name: string; kind: 'BUYER_PAGE' | 'FORWARDED' | 'OFFICIAL_PORTAL'; buyer_name: string | null; buyer_domain: string | null;
  list_url: string | null; permission: string; enabled: boolean;
};

export type LeadRow = {
  id: string; source_id: string | null; found_url: string; buyer_name: string | null; buyer_domain: string | null;
  buyer_domain_basis: 'SOURCE' | 'PERSON_CONFIRMED' | null; buyer_notice_url: string | null; title: string | null;
  province: string | null; districts: string[]; work_kind: WorkKind | null; approx_kva: number | null; response_email: string | null;
  first_deadline: string | null; requirements: Requirement[]; status: string; status_reasons: string[];
  outcome: string | null;
};

export type NoticeText = { url: string; title: string; text: string; equipment?: EquipmentRead; linkedEquipmentPdf?: string|null };

export type CheckResult = { code: string; result: 'PASS' | 'FAIL' | 'REVIEW'; evidence: string; equipment?: EquipmentRead };

export type Verification = {
  status: 'VERIFIED' | 'REVIEW' | 'REJECTED';
  reasons: string[];
  checks: CheckResult[];
  fields: {
    title: string | null; response_email: string | null; first_deadline: string | null; province: string | null;
    districts: string[]; work_kind: WorkKind | null; approx_kva: number | null; requirements: Requirement[];
  };
};

// Hosts that only repost other organisations' notices. A notice found there is a hint, never the source.
export const REPOST_HOSTS = ['gozambiajobs.com', 'zambiajobalerts.com', 'greatzambiajobs.com', 'jobsearchzm.com', 'developmentaid.org',
  'globaltenders.com', 'tendersontime.com', 'l2b.co.za', 'gtai.de', 'ungm.org', 'facebook.com', 'linkedin.com', 'x.com', 'twitter.com'];

const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com', 'zoho.com']);

const PROVINCES: Record<string, string[]> = {
  Lusaka: ['Lusaka', 'Kafue', 'Chongwe', 'Chilanga', 'Luangwa', 'Rufunsa', 'Shibuyunji', 'Chirundu'],
  Copperbelt: ['Ndola', 'Kitwe', 'Chingola', 'Mufulira', 'Luanshya', 'Chililabombwe', 'Kalulushi', 'Masaiti', 'Mpongwe', 'Lufwanyama'],
  Central: ['Kabwe', 'Kapiri Mposhi', 'Mkushi', 'Serenje', 'Chibombo', 'Mumbwa', 'Chisamba', 'Itezhi-Tezhi', 'Luano', 'Ngabwe', 'Shibuyunji'],
  Southern: ['Livingstone', 'Choma', 'Mazabuka', 'Monze', 'Kalomo', 'Sinazongwe', 'Siavonga', 'Namwala', 'Gwembe', 'Kazungula', 'Pemba', 'Zimba'],
  Eastern: ['Chipata', 'Petauke', 'Katete', 'Lundazi', 'Nyimba', 'Chadiza', 'Mambwe', 'Sinda', 'Vubwi'],
  Northern: ['Kasama', 'Mbala', 'Mpulungu', 'Mporokoso', 'Luwingu', 'Kaputa', 'Mungwi', 'Chilubi'],
  Muchinga: ['Chinsali', 'Mpika', 'Nakonde', 'Isoka', 'Shiwang\'andu', 'Kanchibiya'],
  Luapula: ['Mansa', 'Kawambwa', 'Nchelenge', 'Samfya', 'Mwense', 'Chiengi', 'Milenge'],
  'North-Western': ['Solwezi', 'Mwinilunga', 'Kasempa', 'Zambezi', 'Kabompo', 'Mufumbwe', 'Chavuma', 'Kalumbila', 'Ikelenge'],
  Western: ['Mongu', 'Senanga', 'Kaoma', 'Sesheke', 'Kalabo', 'Lukulu', 'Shang\'ombo', 'Limulunga'],
};

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

// ---------- Finding ----------

export type Candidate = { url: string; text: string };

const SOLAR = /\b(solar|photovoltaic|pv\s+(system|panels?|installation)|off[-\s]?grid\s+power|power\s+back[-\s]?up)/i;
const PROCUREMENT = /\b(rfq|request\s+for\s+quotations?|quotations?|tenders?|bid(ding)?|procurement|invitation|expressions?\s+of\s+interest|eoi|(?:seeking|looking\s+for|need(?:ed)?|requests?|invites?)\s+[^.\n]{0,55}\b(?:installers?|contractors?|suppliers?|(?:solar\s+)?equipment))\b/i;

/** Links on a buyer's own procurement page that look like solar RFQs. Same site only, robots.txt respected. */
export function candidateLinks(html: string, pageUrl: string, buyerDomain: string, robotsTxt: string): Candidate[] {
  const base = new URL(pageUrl);
  const out = new Map<string, Candidate>();
  for (const m of html.slice(0, 3_000_000).matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let url: URL;
    try { url = new URL(m[1].replace(/&amp;/g, '&'), base); } catch { continue; }
    if (url.protocol !== 'https:' || !onDomain(url.hostname, buyerDomain)) continue;
    if (!robotsAllows(robotsTxt, url.pathname, 'EnerlectraMarketDemand')) continue;
    const text = textOf(m[2]).slice(0, 300);
    const haystack = `${text} ${decodeURIComponent(url.pathname).replace(/[-_/]+/g, ' ')}`;
    if (!SOLAR.test(haystack) || !PROCUREMENT.test(haystack)) continue;
    url.hash = '';
    out.set(url.toString(), { url: url.toString(), text });
    if (out.size >= 20) break;
  }
  return [...out.values()];
}

/** Reads one buyer page for candidates. Nothing happens unless the source is enabled and permitted. */
export async function findCandidates(source: DemandSource, fetchText: FetchText): Promise<{ candidates: Candidate[]; note: string }> {
  if (!source.enabled || source.kind !== 'BUYER_PAGE' || source.permission !== 'ROBOTS_ALLOWED_PAGES' || !source.list_url || !source.buyer_domain) {
    return { candidates: [], note: 'not a readable source' };
  }
  const list = new URL(source.list_url);
  if (list.protocol !== 'https:' || !onDomain(list.hostname, source.buyer_domain)) return { candidates: [], note: 'list page is not on the buyer domain' };
  const robots = await fetchText(new URL('/robots.txt', list).toString());
  const robotsTxt = robots.ok ? (await robots.text()).slice(0, 500_000) : '';
  if (!robotsAllows(robotsTxt, list.pathname, 'EnerlectraMarketDemand')) return { candidates: [], note: 'robots.txt disallows the list page' };
  const page = await fetchText(list.toString());
  if (!page.ok) return { candidates: [], note: `list page answered ${page.status}` };
  const candidates = candidateLinks(await page.text(), list.toString(), source.buyer_domain, robotsTxt);
  return { candidates, note: `${candidates.length} candidate(s)` };
}

// ---------- Verifying ----------

/**
 * The seven checks, made against the notice the buyer published. Any FAIL rejects the lead; any
 * REVIEW holds it for a person; only a lead with every check passed goes to an installer.
 */
export function verifyLead(lead: Pick<LeadRow, 'buyer_domain' | 'buyer_domain_basis' | 'buyer_notice_url' | 'response_email' | 'first_deadline'>,
  notice: NoticeText | null, now: Date): Verification {
  const checks: CheckResult[] = [];
  const empty: Verification['fields'] = { title: null, response_email: null, first_deadline: null, province: null, districts: [], work_kind: null, approx_kva: null, requirements: [] };

  // 1. Published by the buyer.
  const noticeUrl = safeUrl(lead.buyer_notice_url);
  if (!lead.buyer_domain || !lead.buyer_domain_basis) {
    checks.push({ code: 'published_by_buyer', result: 'REVIEW', evidence: 'the buyer\'s own domain is not known yet; a person must confirm it' });
  } else if (!noticeUrl || noticeUrl.protocol !== 'https:') {
    checks.push({ code: 'published_by_buyer', result: 'REVIEW', evidence: 'no https notice on the buyer\'s own site has been found yet' });
  } else if (REPOST_HOSTS.some(h => onDomain(noticeUrl.hostname, h))) {
    checks.push({ code: 'published_by_buyer', result: 'FAIL', evidence: `${noticeUrl.hostname} reposts notices; it is not the buyer` });
  } else if (!onDomain(noticeUrl.hostname, lead.buyer_domain)) {
    checks.push({ code: 'published_by_buyer', result: 'FAIL', evidence: `${noticeUrl.hostname} is not on the buyer domain ${lead.buyer_domain}` });
  } else if (!notice) {
    checks.push({ code: 'published_by_buyer', result: 'REVIEW', evidence: 'the buyer\'s notice could not be read (it may be a PDF); a person must read it' });
  } else {
    const read=notice.equipment;
    const rows=read?publicEquipmentRows(read.rows,noticeUrl.href):[];
    checks.push({ code: 'published_by_buyer', result: 'PASS', evidence: `notice read at ${noticeUrl.hostname} (${lead.buyer_domain_basis === 'SOURCE' ? 'buyer page Ellie watches' : 'buyer domain confirmed by a person'})`,
      ...(read?{equipment:{rows,state:rows.length?'PARTIAL':'MISSING',note:read.note}}:{}) });
  }
  if (!notice || checks[0].result === 'FAIL') return finish(checks, empty);

  const text = `${notice.title}\n${notice.text}`.slice(0, 60_000);

  // Other procurement channels are discovery-only. Never emit VERIFIED for these: the
  // existing sender queries VERIFIED and expects an explicit email invitation for the pack.
  const invite = packInvitation(text);
  if ((!invite || FORMAL_CHANNEL.test(notice.title) || FORMAL_CHANNEL.test(notice.text.slice(0, 950))) && checks[0].result === 'PASS') {
    const broad = broaderDemand(text, notice.title, now);
    if (broad) {
      const place = placeOf(text);
      return finish([...checks, ...broad.checks], {
        ...empty, title: clean(notice.title, 300) || null, first_deadline: broad.deadline,
        province: place.province, districts: place.districts, work_kind: workKindOf(text),
        approx_kva: kvaOf(text), requirements: requirementsIn(text),
      });
    }
  }

  // 2. Explicitly invites suppliers to email for the RFQ pack.
  checks.push(invite
    ? { code: 'invites_pack_request', result: 'PASS', evidence: invite }
    : { code: 'invites_pack_request', result: 'FAIL', evidence: 'the notice does not invite suppliers to email for the RFQ pack (outside the first test)' });

  // 3. Live, with at least 48 hours to act.
  const deadline = firstDeadline(text);
  let firstDeadlineIso: string | null = null;
  if (!deadline) {
    checks.push({ code: 'live_with_time', result: 'FAIL', evidence: 'no deadline found in the buyer\'s notice' });
  } else {
    firstDeadlineIso = deadline.at.toISOString();
    const hours = (deadline.at.getTime() - now.getTime()) / 3_600_000;
    const differs = lead.first_deadline && Math.abs(Date.parse(lead.first_deadline) - deadline.at.getTime()) > 60_000
      ? ` (the repost said ${lead.first_deadline}; the buyer's notice wins)` : '';
    checks.push(hours >= MIN_HOURS_TO_ACT
      ? { code: 'live_with_time', result: 'PASS', evidence: `"${deadline.phrase}" is ${Math.floor(hours)} hours away${differs}` }
      : { code: 'live_with_time', result: 'FAIL', evidence: `"${deadline.phrase}" leaves ${Math.max(0, Math.floor(hours))} hours, under ${MIN_HOURS_TO_ACT}${differs}` });
  }

  // 4. In scope: solar work in Zambia.
  const place = placeOf(text);
  const solar = SOLAR.test(text);
  checks.push(solar && (place.zambia || place.districts.length || place.province)
    ? { code: 'in_scope', result: 'PASS', evidence: `solar work${place.province ? ` in ${place.province}` : ' in Zambia'}` }
    : { code: 'in_scope', result: 'FAIL', evidence: solar ? 'no Zambian location found' : 'not solar work' });

  // 5. Channel named in the buyer's own notice.
  const emails = emailsIn(text);
  const channel = channelEmail(text, emails);
  if (!channel) {
    checks.push({ code: 'channel_named', result: 'FAIL', evidence: 'the buyer\'s notice names no email address for the RFQ pack' });
  } else if (lead.response_email && lead.response_email.toLowerCase() !== channel) {
    checks.push({ code: 'channel_named', result: 'FAIL', evidence: `the repost's address ${lead.response_email} is not the one in the buyer's notice (${channel})` });
  } else {
    const domain = channel.slice(channel.lastIndexOf('@') + 1);
    const onBuyer = lead.buyer_domain && onDomain(domain, lead.buyer_domain);
    checks.push(onBuyer
      ? { code: 'channel_named', result: 'PASS', evidence: `${channel}, as the buyer's notice states` }
      : { code: 'channel_named', result: 'REVIEW', evidence: `${channel} is in the buyer's notice but not on ${lead.buyer_domain}${FREE_MAIL.has(domain) ? ' (a free mail address)' : ''}` });
  }

  // 6. Requirements listed (never a reason to reject; they decide who can take it).
  const requirements = requirementsIn(text);
  checks.push({ code: 'requirements_listed', result: 'PASS', evidence: requirements.length ? requirements.join(', ') : 'none stated' });

  // 7. Warning signs.
  const warning = warningSign(text);
  checks.push(warning
    ? { code: 'no_warning_signs', result: 'REVIEW', evidence: warning }
    : { code: 'no_warning_signs', result: 'PASS', evidence: 'no fee or personal payment asked' });

  return finish(checks, {
    title: clean(notice.title || text.split('\n')[0] || '', 300) || null,
    response_email: channel, first_deadline: firstDeadlineIso, province: place.province, districts: place.districts,
    work_kind: workKindOf(text), approx_kva: kvaOf(text), requirements,
  });
}


const FORMAL_CHANNEL = /\b(?:expressions? of interest|pre[- ]qualification|open bidding|competitive bidding|invites? sealed bids|tender box)\b/i;

/** Known non-email procurement channels. A classification is a review lead, never a send instruction. */
function broaderDemand(text: string, title: string, now: Date): { checks: CheckResult[]; deadline: string | null } | null {
  const place = placeOf(text);
  if (!SOLAR.test(text) || !(place.zambia || place.province || place.districts.length)) return null;
  if (/\b(?:procurement plan|forecast|contract award notice|award notice|bid opening results)\b/i.test(title)) return null;
  const header = title + '\n' + text.slice(0, 950);
  let evidence: string;
  if (/\b(?:expression[s]? of interest|EOI|pre[- ]qualification)\b/i.test(header)) {
    evidence = 'Expression of interest or prequalification: review eligibility and follow the buyer’s stated submission route.';
  } else if (/\b(?:invitation (?:for|to) bids?|open bidding|competitive bidding|sealed bids|tender box|tender)\b/i.test(header)) {
    evidence = 'Formal tender: use the official bid process in the notice; the RFQ email workflow does not apply.';
  } else if (/\b(?:request for quotations?|RFQ)\b/i.test(header)) {
    evidence = 'Request for quotation: review the buyer’s submission route; no email-pack invitation was found.';
  } else if (/\b(?:seeking|looking for|need(?:s|ed)?|requests?|invites?)\s+[^.\n]{0,80}\b(?:installers?|contractors?|suppliers?|equipment|inverters?|batteries|panels)\b/i.test(header)) {
    evidence = 'Direct request: check that the buyer is still seeking the work or equipment and verify how they accept responses.';
  } else return null;

  const found = firstDeadline(text);
  const deadline = found?.at.toISOString() ?? null;
  const checks: CheckResult[] = [{code: 'discovery_only', result: 'REVIEW', evidence}];
  if (found && found.at <= now) checks.push({code: 'closed_deadline', result: 'FAIL', evidence: 'The stated deadline has passed.'});
  else if (!found) checks.push({code: 'confirm_open_status', result: 'REVIEW', evidence: 'No deadline was verified; confirm the request is still open.'});
  if (/\b(?:status\s*:\s*(?:closed|cancelled|canceled|evaluation|awarded)|(?:this|the)\s+(?:tender|notice|request)\s+(?:has been|is)\s+(?:cancelled|canceled|withdrawn|closed|awarded))\b/i.test(text)) {
    checks.push({code: 'closed_status', result: 'FAIL', evidence: 'The notice reports a closed, cancelled, evaluation or awarded status.'});
  }
  const warning = warningSign(text);
  if (warning) checks.push({code: 'no_warning_signs', result: 'REVIEW', evidence: warning});
  return { checks, deadline };
}

// Only a labelled submission/receipt closing date counts. Dates for publication, delivery, opening,
// document fees or site visits are not closing deadlines, even when they use the same date format.
export function verifyDemandPdf(lead: LeadRow, pages: string[] | null, now: Date): Verification {
  const baseline = verifyLead(lead, null, now);
  if (baseline.status === 'REJECTED') return baseline;
  const checks: CheckResult[] = [];
  const fields = { ...baseline.fields };
  if (!pages?.some(page => /[\p{L}\p{N}]{3}/u.test(page))) {
    return finish([...baseline.checks, {
      code: 'pdf_reviewed', result: 'REVIEW',
      evidence: 'PDF text was unavailable. It may be scanned, restricted, unreadable or too large.',
    }], fields);
  }
  checks.push({ code: 'published_by_buyer', result: 'PASS', evidence: 'Read the PDF hosted on the configured buyer site.', equipment:pdfEquipmentRequirements(pages,lead.buyer_notice_url??'') });
  checks.push({ code: 'pdf_reviewed', result: 'REVIEW', evidence: 'PDF discovery only; confirm amendments and submission route on the buyer site.' });
  const fullText = pages.join('\n');
  const title = pages[0]?.split('\n').find(line => line.length >= 20 && SOLAR.test(line));
  fields.title = lead.title ?? (title ? clean(title, 250) : null);
  const matched: Array<{ date: string; clock: string | null; page: number; snippet: string }> = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i].replace(/(\d{1,2})[ \t]+(st|nd|rd|th)\b/gi, '$1$2');
    for (const m of page.matchAll(/\b(?:closing\s+(?:date|deadline)(?:\s+for\s+(?:the\s+)?(?:receipt|submission)\s+of\s+(?:bids?|quotations?|offers?|applications?|expressions?\s+of\s+interest))?|(?:tender|bid|quotation|offer|application|expression\s+of\s+interest)?\s*submission\s+(?:deadline|closing\s+date)|deadline\s+for\s+(?:(?:tender|bid|quotation|offer|application)\s+submission|(?:receipt|submission)\s+of\s+(?:bids?|quotations?|offers?|applications?|expressions?\s+of\s+interest))|(?:bids?|quotations?|offers?|applications?|expressions?\s+of\s+interest)\s+(?:must|shall)\s+be\s+(?:submitted|received)\s+(?:by|no\s+later\s+than|not\s+later\s+than))\s*(?:is\s*)?:?\s*(?:[-•]?\s*date\s*:\s*)?/gi)) {
      const context = page.slice(Math.max(0, m.index - 75), m.index);
      if (/(?:bid opening|site visit|delivery|publication|clarifications?)\s+(?:\w+\s+){0,3}$/i.test(context)) continue;
      const tail = page.slice(m.index + m[0].length, m.index + m[0].length + 155).replace(/\s+/g, " ").trimStart();
      const found = datesIn(tail).sort((a, b) => a.index - b.index)[0];
      if (!found || !/^(?:(?:on|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)[ ,\t]*|\s*)$/i.test(tail.slice(0, found.index).trim())) continue;
      const suffix = tail.slice(found.index + found.phrase.length);
      const clock = suffix.match(/^\s*(?:\([dmy/.-]+\)\s*)?(?:[-•]?\s*time\s*:\s*|at\s+)?((?:\d{1,2}[:.]\d{2}(?:\s*(?:am|pm))?|\d{1,2}\s*(?:am|pm))\b)/i)?.[1] ?? null;
      const validClock = clock && /^(?:(?:[01]?\d|2[0-3])[:.][0-5]\d|(?:0?[1-9]|1[0-2])(?:[:.][0-5]\d)?\s*(?:am|pm))$/i.test(clock.trim());
      if (clock && !validClock) continue;
      if (/\b(?:UTC|GMT)\b/i.test(suffix.slice(0, 35))) continue; // Avoid guessing a non-local offset.
      const date = datesIn(found.phrase + (clock ? ' at ' + clock : ''))[0]?.at.toISOString();
      if (date) matched.push({ date, clock, page: i + 1, snippet: clean(m[0] + ' ' + found.phrase + (clock ? ' ' + clock : ''), 190) });
    }
  }
  const times = [...new Set(matched.filter(x => x.clock).map(x => x.date))];
  const days = [...new Set(matched.map(x => new Date(Date.parse(x.date) + 2 * 3_600_000).toISOString().slice(0, 10)))];
  if (days.length === 1 && times.length <= 1) {
    const evidence = matched.find(x => x.clock) ?? matched[0];
    const today = new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);
    const expired = days[0] < today || (times.length === 1 && Date.parse(times[0]) <= now.getTime());
    fields.first_deadline = times[0] ?? null;
    checks.push({ code: expired ? 'closed_deadline' : times[0] ? 'pdf_submission_deadline' : 'confirm_open_status',
      result: expired ? 'FAIL' : times[0] ? 'PASS' : 'REVIEW',
      evidence: `PDF page ${evidence.page}: ${evidence.snippet}${evidence.clock ? '' : ' (no submission time stated)'}` });
  } else {
    checks.push({ code: 'confirm_open_status', result: 'REVIEW', evidence: days.length > 1 || times.length > 1
      ? 'The PDF states conflicting submission deadlines; check the latest buyer amendment.'
      : 'No unambiguous submission deadline was found in the PDF.' });
  }
  if (/^(?:\s*status\s*:\s*(?:closed|cancelled|canceled|withdrawn|awarded)|\s*(?:this|the)\s+(?:tender|notice|request)\s+(?:has been|is)\s+(?:cancelled|canceled|withdrawn|closed|awarded))\b/im.test(fullText)) {
    checks.push({ code: 'closed_status', result: 'FAIL', evidence: 'The PDF explicitly reports that the notice is closed or no longer accepting submissions.' });
  }
  return finish(checks, fields);
}

function finish(checks: CheckResult[], fields: Verification['fields']): Verification {
  const fails = checks.filter(c => c.result === 'FAIL').map(c => c.code);
  const reviews = checks.filter(c => c.result === 'REVIEW').map(c => c.code);
  if (fails.length) return { status: 'REJECTED', reasons: fails, checks, fields };
  if (reviews.length || checks.length < 7) return { status: 'REVIEW', reasons: reviews, checks, fields };
  return { status: 'VERIFIED', reasons: [], checks, fields };
}

const PACK_PATTERNS: RegExp[] = [
  /\b(request|obtain|collect|get|ask\s+for)\s+(the|a|full|detailed|complete|\s)*(rfq|request\s+for\s+quotations?|quotation|bidding|tender|solicitation)\s*(document|documents|pack|package|form)s?\b/i,
  /\b(rfq|request\s+for\s+quotations?|bidding|tender|solicitation)\s+(document|documents|pack|package)s?\s+(can|may|will|shall|should)\s+be\s+(obtained|requested|sent|emailed|collected)\b/i,
  /\b(email|e-mail|write\s+to)\b[^.\n]{0,80}\bto\s+(request|obtain|receive|get)\s+(the|a|full|detailed|\s)*(rfq|document|documents|pack|package)\b/i,
];

/** The sentence that invites suppliers to email for the pack, or null. It must name an email address. */
export function packInvitation(text: string): string | null {
  for (const sentence of sentences(text)) {
    if (!/@/.test(sentence) && !/\bemail|e-mail\b/i.test(sentence)) continue;
    if (PACK_PATTERNS.some(p => p.test(sentence))) return clean(sentence, 240);
  }
  return null;
}

const DEADLINE_WORDS = /\b(deadline|closing|closes|close\s+on|on\s+or\s+before|not\s+later\s+than|no\s+later\s+than|by|until|submission\s+date|last\s+day)\b/i;

/** The earliest deadline stated in the notice, read as Lusaka time. */
export function firstDeadline(text: string): { at: Date; phrase: string } | null {
  let best: { at: Date; phrase: string } | null = null;
  for (const sentence of sentences(text)) {
    const keywordEnds = Array.from(sentence.matchAll(new RegExp(DEADLINE_WORDS.source, 'gi')), k => (k.index ?? 0) + k[0].length);
    if (!keywordEnds.length) continue;
    for (const found of datesIn(sentence)) {
      // Only a date that follows a deadline word closely, so an issue date in the same sentence is not taken.
      if (!keywordEnds.some(end => end <= found.index && found.index - end <= 100)) continue;
      if (!best || found.at < best.at) best = { at: found.at, phrase: found.phrase };
    }
  }
  // Some official notices put a structured Date/Time under the submission heading.
  // Keep this anchored to the submission deadline, never the delivery or opening date.
  for (const m of text.matchAll(/^ *[•*-]?\s*(?:indicative\s+)?(?:tender\s+)?(?:submission|closing)\s+(?:deadline|date)\s*:\s*\r?\n[ \t]*[-•]?[ \t]*Date\s*:\s*(\d{1,2}[/. -]\d{1,2}[/. -]\d{4})(?:[ \t]*(?:\([dmy/.-]+\))?[ \t]*(?:\r?\n[ \t]*[-•]?[ \t]*)?Time\s*:\s*(\d{1,2}:\d{2}))?/gim)) {
    const found = datesIn(m[1] + (m[2] ? ' at ' + m[2] : ''))[0];
    if (found && (!best || found.at < best.at)) best = { at: found.at, phrase: found.phrase };
  }
  return best;
}

export function datesIn(sentence: string): Array<{ at: Date; phrase: string; index: number }> {
  const out: Array<{ at: Date; phrase: string; index: number }> = [];
  const time = (rest: string): { h: number; m: number } => {
    // A clock time straight after the date: "at 17:00", "17:00 hours", "10.30", "5:00 PM", "5 pm". Otherwise end of day.
    let h: number; let m = 0; let suffix = '';
    const withMinutes = rest.match(/^\D{0,25}?(\d{1,2})[:.h](\d{2})\s*(am|pm)?/i);
    const hourOnly = rest.match(/^\D{0,25}?(\d{1,2})\s*(am|pm)\b/i);
    if (withMinutes) { h = Number(withMinutes[1]); m = Number(withMinutes[2]); suffix = (withMinutes[3] ?? '').toLowerCase(); }
    else if (hourOnly) { h = Number(hourOnly[1]); suffix = hourOnly[2].toLowerCase(); }
    else return { h: 23, m: 59 };
    if (suffix === 'pm' && h < 12) h += 12;
    if (suffix === 'am' && h === 12) h = 0;
    return h <= 23 && m <= 59 ? { h, m } : { h: 23, m: 59 };
  };
  const push = (y: number, mo: number, d: number, phrase: string, rest: string, index: number) => {
    if (y < 2000 || y > 2100 || mo < 0 || mo > 11 || d < 1 || d > 31) return;
    const { h, m } = time(rest);
    if (new Date(Date.UTC(y, mo, d)).getUTCDate() !== d) return; // 31 February and the like
    out.push({ at: new Date(Date.UTC(y, mo, d, h - LUSAKA_OFFSET_HOURS, m)), phrase: clean(phrase, 80), index });
  };
  for (const m of sentence.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})[,.]?\s+(\d{4})/g)) {
    const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mo !== undefined) push(Number(m[3]), mo, Number(m[1]), m[0], sentence.slice((m.index ?? 0) + m[0].length), m.index ?? 0);
  }
  for (const m of sentence.matchAll(/\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/g)) {
    const mo = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo !== undefined) push(Number(m[3]), mo, Number(m[2]), m[0], sentence.slice((m.index ?? 0) + m[0].length), m.index ?? 0);
  }
  for (const m of sentence.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/g)) {
    push(Number(m[3]), Number(m[2]) - 1, Number(m[1]), m[0], sentence.slice((m.index ?? 0) + m[0].length), m.index ?? 0); // Zambian notices write day first.
  }
  return out;
}

export function placeOf(text: string): { zambia: boolean; province: string | null; districts: string[] } {
  const districts = new Set<string>(); const provinces = new Map<string, number>();
  for (const [province, names] of Object.entries(PROVINCES)) {
    if (new RegExp(`\\b${escape(province)}\\s+Province\\b`, 'i').test(text)) provinces.set(province, (provinces.get(province) ?? 0) + 2);
    for (const name of names) {
      // A district that shares its province's name (Lusaka) counts only when it isn't "Lusaka Province".
      if (new RegExp(`\\b${escape(name)}\\b(?!\\s+Province)`, 'i').test(text)) { districts.add(name); provinces.set(province, (provinces.get(province) ?? 0) + 1); }
    }
  }
  const province = [...provinces.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { zambia: /\bzambia\b/i.test(text), province, districts: [...districts].slice(0, 20) };
}

export function requirementsIn(text: string): Requirement[] {
  const found: Requirement[] = [];
  const add = (r: Requirement, p: RegExp) => { if (p.test(text) && !found.includes(r)) found.push(r); };
  add('ERB_LICENCE', /\b(ERB|energy\s+regulation\s+board)\b/i);
  add('EIZ_FIRM', /\b(EIZ|engineering\s+institution\s+of\s+zambia)\b[^.\n]{0,25}\b(firm|registration)\b/i);
  add('EIZ_PRACTISING', /\b(EIZ|engineering\s+institution)\b[^.\n]{0,60}\bpractis(ing|e)\b/i);
  add('PACRA', /\b(PACRA|certificate\s+of\s+incorporation|company\s+registration)\b/i);
  add('ZRA_TAX_CLEARANCE', /\btax\s+clearance\b/i);
  add('NAPSA_COMPLIANCE', /\bNAPSA\b/i);
  add('WCF_COMPLIANCE', /\bworkers'?\s+compensation\b/i);
  add('NCC_GRADE', /\b(NCC|national\s+council\s+for\s+construction)\b/i);
  add('SITE_VISIT', /\bsite\s+visit/i);
  add('MIN_TURNOVER', /\b(annual\s+)?turnover\b/i);
  add('CITIZEN_PREFERENCE', /\bcitizen\b/i);
  add('SIMILAR_EXPERIENCE', /\b(similar\s+(contracts|projects|works|assignments)|years?\s+(of\s+)?experience)\b/i);
  add('REFERENCES', /\breferences?\b/i);
  add('DOCUMENT_FEE', /\bnon[-\s]?refundable\s+fee\b|\bfee\s+of\s+(k|zmw)\s?\d/i);
  return found;
}

export const PAPERS: Paper[] = ['ERB_LICENCE', 'EIZ_FIRM', 'EIZ_PRACTISING', 'PACRA', 'ZRA_TAX_CLEARANCE', 'NAPSA_COMPLIANCE', 'WCF_COMPLIANCE', 'NCC_GRADE'];

export function workKindOf(text: string): WorkKind {
  if (/\b(pump|pumping|irrigation|borehole)\b/i.test(text)) return 'SOLAR_PUMPING';
  const sites = Math.max(0, ...Array.from(text.matchAll(/\b(\d{1,4})\s+(sites|schools|stations|facilities|health\s+(facilities|centres|posts)|offices|locations)\b/gi), m => Number(m[1])));
  if (sites >= 5 || /\bmulti[-\s]?site\b/i.test(text)) return 'LARGE_MULTI_SITE';
  if (/\b(maintenance|servicing|service\s+of|repair|retrofit|replacement|rehabilitation|upgrade)\b/i.test(text)) return 'MAINTENANCE_RETROFIT';
  if (/\b(household|residential|home|staff\s+houses?)\b/i.test(text)) return 'RESIDENTIAL';
  return 'SMALL_COMMERCIAL';
}

export function kvaOf(text: string): number | null {
  const sizes = Array.from(text.matchAll(/\b(\d{1,4}(?:\.\d+)?)\s?(kva|kwp|kw)\b/gi), m => Number(m[1])).filter(n => n > 0 && n < 100_000);
  return sizes.length ? Math.max(...sizes) : null;
}

function warningSign(text: string): string | null {
  if (/\b(mobile\s+money|airtel\s+money|mtn\s+momo|zamtel\s+kwacha)\b/i.test(text)) return 'the notice asks for a payment by mobile money';
  if (/\b(pay|payment|fee)\b[^.\n]{0,80}\b(personal|individual)\s+(account|number)\b/i.test(text)) return 'the notice asks for a payment to a personal account';
  if (/\b(non[-\s]?refundable\s+fee|fee\s+of\s+(k|zmw)\s?\d|pay\s+(k|zmw)\s?\d)/i.test(text)) return 'the notice charges a fee for the documents';
  return null;
}

export function emailsIn(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}/g), m => m[0].toLowerCase().replace(/\.$/, '')))];
}

/** The address the notice tells suppliers to write to for the pack: the one in the invitation if there is one. */
function channelEmail(text: string, emails: string[]): string | null {
  for (const sentence of sentences(text)) {
    if (!PACK_PATTERNS.some(p => p.test(sentence))) continue;
    const inSentence = emailsIn(sentence);
    if (inSentence.length === 1) return inSentence[0];
  }
  return emails.length === 1 ? emails[0] : null;
}

// ---------- helpers ----------

export function onDomain(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, ''); const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

function sentences(text: string): string[] {
  return text.split(/\n+|(?<=[.!?])\s+(?=[A-Z])/).map(s => s.trim()).filter(Boolean).slice(0, 2000);
}

function safeUrl(value: string | null): URL | null {
  if (!value) return null;
  try { return new URL(value); } catch { return null; }
}

function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function clean(value: string, max: number): string {
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A Lusaka-time label for a moment, for messages to installers. */
export function lusakaLabel(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lusaka', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) + ' Lusaka time';
}
