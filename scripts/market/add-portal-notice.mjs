#!/usr/bin/env node
// Adds one official ZPPA e-GP tender page for Ellie to read and verify (a tender that has dropped off the
// portal's "Latest Tenders" list, or one a person found). Nothing is listed until the next read verifies
// it on the notice page itself; nothing is sent to anyone.
//
//   node --import tsx scripts/market/add-portal-notice.mjs https://eprocure.zppa.org.zm/epps/cft/prepareViewCfTWS.do?resourceId=33463076
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. Migration 285 must be applied, and the
// "ZPPA e-GP latest tenders" source switched on.
import process from 'node:process';
import { createClient } from '@supabase/supabase-js';
import { ZPPA_HOST, supabasePortalStore, zppaNoticeUrl } from '../../server/src/services/marketPortalNotices.ts';

const url = zppaNoticeUrl(process.argv[2] ?? '');
if (!url) { console.error('Give the address of one ZPPA e-GP tender page (…/epps/cft/prepareViewCfTWS.do?resourceId=N).'); process.exit(2); }
for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])
  if (!process.env[name]?.trim()) { console.error(`Missing ${name}.`); process.exit(2); }
const store = supabasePortalStore(createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }));
const source = (await store.portalSources()).find(s => s.buyer_domain === ZPPA_HOST);
if (!source) { console.error('The ZPPA e-GP source is not switched on.'); process.exit(1); }
console.log(await store.addPortalLead(source.id, url, 'ZPPA e-GP tender (added by a person)') ? `Added ${url}; Ellie reads it on her next run.` : 'Already known.');
