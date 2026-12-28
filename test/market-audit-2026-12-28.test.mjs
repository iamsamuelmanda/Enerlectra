// Regression tests from the live audit of Enerlectra Market on 28 Dec 2026.
// Each case is a card that was live on enerlectra.com/market that day. Source lines are short excerpts of the
// stories Ellie read (the full texts stay in the database), and the model answers are what a careless reading
// could return. The rules must hold whatever the model says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDeal, sameDeal, reviewMarketItems } from '../server/src/services/marketDealFeed.ts';
import { projectKey, milestoneOf, groundedTechnologies, unsourcedOrganisations, transactionEvidence } from '../server/src/services/marketDealChecks.ts';
import { linkDealCompanies } from '../server/src/services/marketCompanies.ts';

const reading = (fields) => JSON.stringify({ publish: true, relevance: 80, headline: 'h', summary: 's', ...fields });

test('a US battery order headlined "enters African market" is not an African deal (Aegis, 337f47e3)', () => {
  const story = { title: 'Aegis Enters African Market With Approximately C$1.9 Million Energy Storage Agreement', excerpt: '',
    text: 'Aegis entered the African market through an executed agreement with a new U.S.-based client to supply an integrated battery energy storage system valued at approximately C$1.9 million, excluding taxes and freight. Aegis Critical Energy Defence Corp. is a Canadian energy technology company.' };
  const quote = 'Aegis entered the African market through an executed agreement with a new U.S.-based client to supply an integrated battery energy storage system valued at approximately C$1.9 million, excluding taxes and freight.';
  const honest = readDeal(reading({ dealType: 'PROJECT', countries: ['United States'], locations: ['United States'], evidence: quote, amountText: 'approximately C$1.9 million' }), story);
  assert.equal(honest.publish, false); assert.equal(honest.outcome, 'SKIP'); assert.equal(honest.skipReason, 'The deal is outside Africa');
  const careless = readDeal(reading({ dealType: 'PROJECT', countries: ['Africa'], locations: ['Africa'], evidence: quote }), story);
  assert.equal(careless.publish, false, 'Mentioning Africa is not enough when the sentence places the client in the US');
  assert.equal(careless.outcome, 'HOLD');
});

test('an oil investment in India by a group with Zambian mines is not a Zambian energy deal (IRH, 755eb0b1)', () => {
  const story = { title: 'Abu Dhabi commodities giant expands into India with $1.25 billion energy deal after acquiring African copper and tin assets', excerpt: '',
    text: "Abu Dhabi's IRH Global Trading has announced a $1.25 billion investment in India's Essar Group energy business. Its parent company holds a 51% stake in Zambia's Mopani Copper Mines. The Emirati group has also expanded its African mining interests into the Democratic Republic of Congo." };
  const deal = readDeal(reading({ dealType: 'INVESTMENT', amountText: '$1.25 billion', countries: ['India', 'Zambia', 'Democratic Republic of Congo'],
    locations: ['India', 'Zambia'], evidence: "Abu Dhabi's IRH Global Trading has announced a $1.25 billion investment in India's Essar Group energy business.",
    whyItMatters: 'This could strengthen the position of African solar, PAYGo and mini-grid businesses in international petroleum markets.' }), story);
  assert.equal(deal.publish, false);
  assert.equal(deal.outcome, 'HOLD');
  assert.equal(deal.whyItMatters, '', 'No solar or mini-grid claim for a deal with no such technology');
});

test('a US solar stake sale is skipped (Shell / Silicon Ranch, 5abe6456)', () => {
  const story = { title: 'Shell to Sell Silicon Ranch Stake for $1.46 Billion, Reshaping US Renewable Energy Investment Strategy', excerpt: '',
    text: 'Shell has signed an agreement to sell its entire shareholding in US solar energy developer Silicon Ranch Corporation to funds managed by Apollo for $1.46 billion.' };
  const deal = readDeal(reading({ dealType: 'ACQUISITION', locations: ['United States'], countries: ['United States'],
    evidence: 'Shell has signed an agreement to sell its entire shareholding in US solar energy developer Silicon Ranch Corporation to funds managed by Apollo for $1.46 billion.' }), story);
  assert.equal(deal.outcome, 'SKIP');
});

test('a data centre bought with a renewable PPA is held, not published as an energy deal (AIIM JNB11, a8b940d5)', () => {
  const story = { title: 'AIIM acquires 16-megawatt JNB11 data centre in Johannesburg', excerpt: '',
    text: 'African Infrastructure Investment Managers (AIIM), through its IDEAS Fund, has acquired JNB11, a 16-megawatt hyperscale data centre in Johannesburg, from Vantage Data Centers. The facility is supported by a 20-year renewable-energy power purchase agreement.' };
  const deal = readDeal(reading({ dealType: 'ACQUISITION', locations: ['South Africa'], countries: ['South Africa'], primarilyEnergy: true,
    evidence: 'African Infrastructure Investment Managers (AIIM), through its IDEAS Fund, has acquired JNB11, a 16-megawatt hyperscale data centre in Johannesburg, from Vantage Data Centers.' }), story);
  assert.equal(deal.publish, false); assert.equal(deal.outcome, 'HOLD');
  assert.equal(deal.skipReason, 'The deal is for an asset that is not an energy business');
});

test('budget support with a renewables target is held (AfDB Egypt reform loan, f5f925ce)', () => {
  const story = { title: 'Egypt Secures $500 Million AfDB Loan for Business and Energy Reforms', excerpt: '',
    text: 'The African Development Bank approved a $500 million loan to Egypt, with targets for 600 registered startups, 6,000 jobs and more renewable power. It is general budget support, so it goes to the national budget instead of a single project.' };
  const deal = readDeal(reading({ dealType: 'FINANCING', amountText: '$500 million', locations: ['Egypt'], countries: ['Egypt'], primarilyEnergy: true,
    evidence: 'The African Development Bank approved a $500 million loan to Egypt, with targets for 600 registered startups, 6,000 jobs and more renewable power.' }), story);
  assert.equal(deal.publish, false); assert.equal(deal.skipReason, 'Energy is only part of this deal');
});

test('technologies come from the deal, not the outlet: a gas plant is not solar (Genser c1757618) and petroleum is not a Market technology (ERB e3009a38)', () => {
  const genser = { title: 'Genser Energy financing : why African banks lend to Ghana’s energy builders', excerpt: '',
    text: "Explore the details of Genser Energy financing, a €456m package empowering gas-to-power projects in Ghana and Côte d'Ivoire. The Genser Energy financing arranged by FirstRand Bank alongside Absa and Standard Bank, a credit package of €456m, will pay to convert the company’s open-cycle gas turbines in Ghana to combined cycle." };
  const g = readDeal(reading({ dealType: 'FINANCING', locations: ['Ghana', "Côte d'Ivoire"], countries: ['Ghana', "Côte d'Ivoire"], technologies: ['solar', 'gas', 'grid'],
    parties: ['Genser Energy', 'FirstRand Bank', 'Absa', 'Standard Bank'],
    evidence: 'The Genser Energy financing arranged by FirstRand Bank alongside Absa and Standard Bank, a credit package of €456m, will pay to convert the company’s open-cycle gas turbines in Ghana to combined cycle.' }), genser);
  assert.equal(g.publish, true); assert.deepEqual(g.technologies, ['gas']);
  const erb = { title: 'Zambia Approves 5.7 Billion Kwacha in Energy Investments as It Pursues 10,000 MW Power Target', excerpt: '',
    text: 'The approvals cover eight solar power plants, strategic electricity transmission lines and petroleum infrastructure. Zambia’s Energy Regulation Board (ERB) has approved energy projects representing investment commitments of 5.7 billion kwacha.' };
  assert.deepEqual(groundedTechnologies(['solar', 'grid', 'petroleum', 'coal', 'wind'], erb.title + ' ' + erb.text), ['solar', 'grid']);
});

test('organisations are named as the source names them (AFC / Gridworks, 27d1926d)', () => {
  const source = 'Africa Finance Corporation (AFC) has committed a US$306 million equity investment to Gridworks, the African electricity network developer.';
  assert.deepEqual(unsourcedOrganisations('African Finance Corporation committed US$306 million to Gridworks.', source), ['African Finance Corporation']);
  const deal = readDeal(reading({ dealType: 'INVESTMENT', amountText: 'US$306 million', locations: ['Africa'], countries: ['Africa'],
    summary: 'African Finance Corporation committed US$306 million to Gridworks, an African electricity network developer.',
    parties: ['African Finance Corporation', 'Gridworks'], evidence: source }), { title: 'AFC commits US$306 million to Gridworks', excerpt: '', text: source });
  assert.equal(deal.publish, false); assert.equal(deal.outcome, 'HOLD');
  assert.match(deal.skipReason, /African Finance Corporation/);
  assert.deepEqual(deal.parties, ['Gridworks'], 'A party the source never names is dropped');
});

test('the two Mailo 3 reports are one project and one deal; a later stage is news (22b6a6e6 and a52b6421)', () => {
  const esg = { headline: 'Solarcentury Africa Closes Financing for 59 MWp Zambia Solar Phase', parties: ['Solarcentury Africa', 'Standard Bank South Africa', 'FMO'],
    summary: 'Solarcentury Africa has closed financing for Mailo 3, a 59 MWp phase of its solar plant in Zambia, with a loan facility from Standard Bank South Africa and FMO.',
    amount_text: '$86.2 million', deal_type: 'FINANCING', countries: ['Zambia'] };
  const solarbytes = { headline: "Financing closes for 59 MW third phase of Zambia's Mailo solar plant", parties: [],
    summary: "Financing has closed for the 59 MW third phase of Zambia's Mailo solar plant.", amountText: null, dealType: 'FINANCING', countries: ['Zambia'] };
  assert.equal(sameDeal(solarbytes, esg), true, 'Without project keys: one capacity, one country, one type and the name Mailo');
  const sourceA = 'Solarcentury Africa has closed financing for Mailo 3, a 59 MWp phase that doubles its merchant solar plant in Zambia.';
  const sourceB = "Financing closes for 59 MW third phase of Zambia's Mailo solar plant";
  assert.equal(projectKey({ name: 'Mailo 3' }, 'Zambia', sourceA), 'zambia:mailo:3');
  assert.equal(projectKey({ name: 'Mailo solar plant', phase: 'third' }, 'Zambia', sourceB), 'zambia:mailo:3');
  assert.equal(projectKey({ name: 'Kafue Gorge' }, 'Zambia', sourceA), null, 'A name the source does not use gives no key');
  assert.equal(milestoneOf('FINANCING', sourceA), 'FINANCIAL_CLOSE');
  assert.equal(milestoneOf('PROJECT', 'Mailo 3 was commissioned on Friday.'), 'COMMISSIONED');
  const keyed = { ...solarbytes, projectKey: 'zambia:mailo:3', milestone: 'FINANCIAL_CLOSE' };
  assert.equal(sameDeal(keyed, { ...esg, project_key: 'zambia:mailo:3', milestone: 'FINANCIAL_CLOSE' }), true);
  assert.equal(sameDeal({ ...keyed, milestone: 'COMMISSIONED', headline: 'Mailo 3 commissioned' }, { ...esg, project_key: 'zambia:mailo:3', milestone: 'FINANCIAL_CLOSE' }), false,
    'Commissioning the same project is a new milestone, not a duplicate');
});

test('a real Zambian deal still publishes, with its project and stage (ZDA, a8593cca)', () => {
  const story = { title: 'ZDA inks $113m solar deals', excerpt: '',
    text: 'The Zambia Development Agency (ZDA) has signed investment protection and promotion agreements for two solar power projects worth a combined US$113 million in Western and Southern provinces. The agreements with Lunzua Power Company subsidiaries cover the 20-megawatt Imwiko Solar Project in Mwandi and the 150MW Mukuni Solar PV Project.' };
  const deal = readDeal(reading({ dealType: 'INVESTMENT', amountText: 'US$113 million', locations: ['Zambia'], countries: ['Zambia'], technologies: ['solar'],
    parties: ['Zambia Development Agency', 'Lunzua Power Company'], headline: 'ZDA inks $113m solar deals',
    summary: 'The Zambia Development Agency signed agreements for two solar power projects worth US$113 million.',
    evidence: 'The Zambia Development Agency (ZDA) has signed investment protection and promotion agreements for two solar power projects worth a combined US$113 million in Western and Southern provinces.' }), story);
  assert.equal(deal.publish, true); assert.equal(deal.outcome, 'PUBLISH');
  assert.deepEqual(deal.parties, ['Zambia Development Agency', 'Lunzua Power Company']);
  assert.deepEqual(deal.technologies, ['solar']);
  assert.ok(deal.evidence?.startsWith('the zambia development agency'));
});

test('no quoted sentence, or one the source does not contain, holds the card for a person', () => {
  const story = { title: 'SunCo raises $12 million for Zambian mini-grids', excerpt: '', text: 'SunCo raised $12 million for mini-grids in Zambia.' };
  assert.equal(readDeal(reading({ dealType: 'FINANCING', locations: ['Zambia'], countries: ['Zambia'] }), story).outcome, 'HOLD');
  assert.equal(readDeal(reading({ dealType: 'FINANCING', locations: ['Zambia'], countries: ['Zambia'], evidence: 'SunCo raised $40 million for mini-grids in Zambia from Norfund.' }), story).outcome, 'HOLD');
  const verdict = transactionEvidence({ dealType: 'FINANCING', evidence: 'SunCo raised $12 million for mini-grids in Zambia', locations: ['Zambia'], primarilyEnergy: true,
    summary: '', headline: '', source: story.text, sourceTitle: story.title });
  assert.equal(verdict.outcome, 'PUBLISH');
});

function memory() {
  const tables = { market_items: [], market_company_names: [], market_companies: [], market_deal_companies: [], market_sources: [] };
  const from = (name) => {
    let filters = [], op = 'select', payload = null, single = false;
    const chain = {
      select() { return chain; }, eq(k, v) { filters.push(r => r[k] === v); return chain; }, in(k, v) { filters.push(r => v.includes(r[k])); return chain; },
      gte(k, v) { filters.push(r => (r[k] ?? '') >= v); return chain; }, lt(k, v) { filters.push(r => r[k] < v); return chain; },
      order() { return chain; }, limit() { return chain; }, single() { single = true; return chain; }, maybeSingle() { single = true; return chain; },
      insert(p) { op = 'insert'; payload = Array.isArray(p) ? p : [p]; return chain; },
      update(p) { op = 'update'; payload = p; return chain; },
      upsert(p) { op = 'upsert'; payload = Array.isArray(p) ? p : [p]; return chain; },
      then(resolve) {
        const list = tables[name];
        if (op === 'insert') {
          for (const p of payload) {
            if (name === 'market_companies' && list.some(r => r.slug === p.slug)) return resolve({ data: null, error: { message: 'duplicate slug' } });
            if (name === 'market_company_names' && list.some(r => r.name_key === p.name_key)) return resolve({ data: null, error: { message: 'duplicate key' } });
          }
          const rows = payload.map(p => ({ id: name + list.length, ...p })); list.push(...rows);
          return resolve({ data: single ? rows[0] : rows, error: null });
        }
        if (op === 'upsert') { for (const p of payload) if (!list.some(r => r.deal_id === p.deal_id && r.company_id === p.company_id)) list.push(p); return resolve({ data: null, error: null }); }
        let hits = list.filter(r => filters.every(f => f(r)));
        if (op === 'update') { hits.forEach(r => Object.assign(r, payload)); return resolve({ data: null, error: null }); }
        if (name === 'market_company_names') hits = hits.map(n => ({ ...n, market_companies: tables.market_companies.find(c => c.id === n.company_id) ?? null }));
        return resolve({ data: single ? hits[0] ?? null : hits, error: null });
      },
    };
    return chain;
  };
  return { tables, from, rpc: async () => ({ data: null, error: null }) };
}

test('publishing links a deal to known companies at once and proposes new names privately (company links stopped after 17 Dec)', async () => {
  const db = memory();
  db.tables.market_companies.push({ id: 'afdb', slug: 'african-development-bank', name: 'African Development Bank', status: 'PUBLISHED' },
    { id: 'chimpili', slug: 'chimpili', name: 'Chimpili', status: 'NOT_A_COMPANY' });
  db.tables.market_company_names.push({ name_key: 'afdb', company_id: 'afdb', written_as: 'AfDB' }, { name_key: 'chimpili', company_id: 'chimpili', written_as: 'Chimpili' });
  const result = await linkDealCompanies(db, 'deal-1', ['African Development Bank Group', 'Solarcentury Africa', 'Kenyan SMEs', 'Chimpili']);
  assert.deepEqual(result, { linked: 2, proposed: 1 });
  const proposed = db.tables.market_companies.find(c => c.name === 'Solarcentury Africa');
  assert.equal(proposed.status, 'PROPOSED', 'A new name stays private until a person publishes it');
  assert.deepEqual(db.tables.market_deal_companies.map(l => [l.company_id, l.matched_by]).sort(), [['afdb', 'KNOWN_NAME'], [proposed.id, 'SAME_NAME']]);
  await linkDealCompanies(db, 'deal-1', ['African Development Bank Group', 'Solarcentury Africa']);
  assert.equal(db.tables.market_deal_companies.length, 2, 'Running again changes nothing');
  assert.equal(db.tables.market_companies.filter(c => c.name === 'Solarcentury Africa').length, 1);
});

test('reviewing a story publishes it with its evidence, project and stage, and links its companies', async () => {
  const db = memory();
  db.tables.market_items.push({ id: 'n1', status: 'NEW', attempts: 0, url: 'https://news.example.com/mailo', source_id: 'esi-africa',
    source_title: 'Solarcentury Africa Closes Financing for 59 MWp Zambia Solar Phase', source_excerpt: '', publisher: 'ESG News', published_at: '2026-12-22' });
  const text = 'Solarcentury Africa has closed financing for Mailo 3, a 59 MWp phase that doubles its merchant solar plant in Zambia. Standard Bank South Africa provided the loan facility, with part of it syndicated to Dutch development bank FMO.';
  const answer = reading({ dealType: 'FINANCING', headline: 'Solarcentury Africa closes financing for 59 MWp Mailo 3 in Zambia',
    summary: 'Solarcentury Africa has closed financing for Mailo 3, a 59 MWp phase of its solar plant in Zambia.', locations: ['Zambia'], countries: ['Zambia'],
    technologies: ['solar'], parties: ['Solarcentury Africa', 'Standard Bank South Africa', 'FMO'], project: { name: 'Mailo', phase: '3' },
    evidence: 'Solarcentury Africa has closed financing for Mailo 3, a 59 MWp phase that doubles its merchant solar plant in Zambia.' });
  const adapter = { provider: 't', complete: async () => ({ content: answer, model: 'm', provider: 't' }) };
  const result = await reviewMarketItems(db, { adapter, env: {}, readSource: async () => ({ url: 'https://esgnews.example.com/mailo-3', title: '', text }) });
  assert.equal(result.published, 1);
  const card = db.tables.market_items[0];
  assert.equal(card.status, 'PUBLISHED'); assert.equal(card.project_key, 'zambia:mailo:3'); assert.equal(card.milestone, 'FINANCIAL_CLOSE');
  assert.ok(card.evidence_quote.includes('mailo 3'));
  assert.equal(db.tables.market_deal_companies.length, 3, 'All three parties are linked (as private proposals until reviewed)');
  assert.ok(db.tables.market_companies.every(c => c.status === 'PROPOSED'));
});

test('audit: the Mailo 3 page lists the other report and the project’s other stage, linked, and escapes what it shows', async () => {
  const { renderDealPage } = await import('../server/src/routes/marketDealPage.ts');
  const html = renderDealPage({ id: '22b6a6e6-db6e-45de-b779-908d196777b9', headline: 'Mailo 3 solar reaches financial close', deal_type: 'FINANCING',
    countries: ['Zambia'], technologies: ['solar'], parties: ['Solarcentury Africa'], source_url: 'https://esgnews.example/mailo', publisher: 'ESG News',
    published_at: '2026-12-22T08:00:00Z', project_key: 'zambia:mailo:3', milestone: 'FINANCIAL_CLOSE',
    also_reported: [{ publisher: 'Solarbytes <b>', url: 'https://solarbytes.example/mailo', published_at: '2026-12-18T08:00:00Z' }, { publisher: 'Bad link', url: 'javascript:alert(1)' }],
    project_stages: [{ id: '11111111-2222-4333-8444-555555555555', headline: 'Mailo 3 solar commissioned', milestone: 'COMMISSIONED', published_at: '2027-06-01T08:00:00Z' }] });
  assert.match(html, /<dt>Stage<\/dt><dd>Financial close<\/dd>/);
  assert.match(html, /<h2>Also reported by<\/h2>/);
  assert.match(html, /href="https:\/\/solarbytes\.example\/mailo" rel="noopener noreferrer nofollow"/);
  assert.match(html, /Solarbytes &lt;b&gt;/);
  assert.doesNotMatch(html, /javascript:/, 'An unsafe link is left out');
  assert.match(html, /<a href="\/market\/deal\/11111111-2222-4333-8444-555555555555">Commissioned<\/a>: Mailo 3 solar commissioned/);
});
