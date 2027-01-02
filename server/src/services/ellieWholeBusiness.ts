import type { SupabaseClient } from '@supabase/supabase-js';
import { readIn, visitPartsStillInStock } from './repairHandoffs.js';
import { heldQuantities, roundStock, soldQuantities } from './soldGoods.js';
import { customersLike, whichCustomer, type FormReply, type Person } from './ellieFormRequests.js';
import { amount, customerMoney, customersNamed, day, rows, say } from './ellieMoneyAnswers.js';
import { listNativeResponsibilities } from './nativeResponsibilities.js';
import { discoverWorkspaceCapabilityRegistry } from './workspaceCapabilityDiscovery.js';
import { fieldVisitAssigneeScope } from './fieldVisitAccess.js';
import { areaReply } from './ellieWorkAreas.js';
import { whoseItems } from './commerceResponsibilities.js';
import { whatIsKnown } from './ellieKnownPatterns.js';
import { canSeeTools, connectedTools, downLine, fixLine, isDown, usesOf, type ConnectedTool } from './ellieTools.js';
import { areaQuestion, stepOf, type StepArea, type StepRow } from './workAreaSteps.js';
import { businessQuestion } from './ellieBusinessAnswers.js';

/**
 * One business, not separate work areas. "What is happening with Mary?" follows her from quote to invoice, stock, installation,
 * warranty, fault, visit and payment, and says what is holding the job up. "What do we have turned on?" lists the real work
 * areas and tools. Both are read from the records; an area that could not be read is named, never passed over in silence.
 */
type Caller = Parameters<typeof listNativeResponsibilities>[1];
/** A problem with nobody going to it. She offers to book the visit, and the next message can simply be the day, time and name. */
const unvisited = (next: ReadonlyArray<{ text: string }>, tenant: Caller) => tenant.operatingContext.capabilities.includes('FIELD_SERVICE') && ['work.execute', 'work.assign', 'site.read', 'customer.read'].every(permission => tenant.permissions.includes(permission))
  && next.some(row => /has no visit booked|Book another\./.test(row.text));
export type WholeRequest = { job: 'SET_UP' } | { job: 'STORY'; about: string } | { job: 'DONE'; about: string; asked: 'REPAIR' | 'ALL' | 'INSTALL' } | { job: 'COVER'; about: string } | { job: 'APPROVE' } | { job: 'AREA'; area: string } | { job: 'FAULTS_AND_DEBTS' } | { job: 'BEST'; who: string };

export function wholeRequest(message: string): WholeRequest | null {
  const clean = message.trim().replace(/[’]/g, '\'').replace(/\s+/g, ' ').replace(/[?!.\s]+$/, '')
    .replace(/^(?:(?:hi|hello|hey)\s+)?(?:ellie[,:]?\s+)?(?:please\s+)?(?:(?:can|could|will) you\s+)?(?:please\s+)?/i, '').replace(/,? please$/i, '');
  if (clean.length > 200) return null;
  // "Mary told me it is fixed. Is everything done for her?" The first sentence names the person; what they said is not proof.
  const told = /^(.{2,80}?) (?:just )?(?:told (?:me|us)|says?|said|called|confirmed|messaged|texted|wrote)\b.{0,120}?[.!,;] *(?:so |and )?(.{5,120}?) (?:for|with|at) (?:her|him|them)(?: now| yet)?$/i.exec(clean);
  if (told && /^\p{Lu}/u.test(told[1])) { const about = told[1].trim(), job = wholeRequest(told[2] + ' for ' + about) ?? wholeRequest(told[2] + ' with ' + about); if (job?.job === 'DONE') return job; }
  if (/^(?:which|what) customers? (?:have|has|with) (?:an? |any )?(?:open )?(?:problems?|issues?|faults?|complaints?|cases?)(?: open)? (?:and|but|who|that)(?: also| still)* owe(?: us| me)?(?: money)?$/i.test(clean) || /^(?:which|what) customers? (?:who |that )?owe(?: us| me)?(?: money)? (?:and|but|who|that)(?: also| still)* have (?:an? |any )?(?:open )?(?:problems?|issues?|faults?|complaints?|cases?)$/i.test(clean)
    || /^who (?:has|have) (?:an? |any )?(?:open )?(?:problems?|issues?|faults?) and(?: also| still)* owes?(?: us| me)?(?: money)?$/i.test(clean)) return { job: 'FAULTS_AND_DEBTS' };
  const best = /^(?:who(?:'s| is)|which (?:one )?is) (?:the |our |my )?(?:best|worst|laziest|fastest|most reliable) (technician|installer|worker|salesperson|employee|team member|person)$/i.exec(clean);
  if (best) return { job: 'BEST', who: best[1].toLowerCase() };
  const things = '(?:work areas?|tools?|apps?|areas|connections)(?: and (?:work areas?|tools?|apps?))?';
  if (new RegExp('^(?:(?:tell|show) me )?(?:what|which|how many) ' + things + ' (?:do (?:we|i) have(?: (?:on|turned on|enabled|connected|set up))?|(?:do|can) you (?:know(?: about)?|see|work with)|are (?:on|turned on|enabled|connected|set up|working)(?: and (?:on|working|connected|enabled|active))?|have we (?:connected|turned on|enabled))(?: here| now)?$', 'i').test(clean)
    || /^(?:how is|what is|what's) (?:our|my|the|this) (?:business|workspace) set up(?: here)?$/i.test(clean) || new RegExp('^(?:list|show(?: me)?) (?:all )?(?:the |our |my )?' + things + '$', 'i').test(clean)) return { job: 'SET_UP' };
  const named = businessQuestion(message) ? null : areaQuestion(clean);
  if (named) return { job: 'AREA', area: named };
  // "Is it fixed?" and "can I close it?" are where a wrong yes does the most harm, so the records answer them.
  const thing = '(?:inverter|battery|batteries|panels?|system|solar system|equipment|unit|power|fault|problem|issue|pump|meter|controller)';
  const fixed = new RegExp("^(?:is|are|has|have) (?:the )?(.{2,80}?)(?:'s|s') " + thing + " (?:been )?(?:fixed|working|repaired|sorted|resolved|ok|okay|back on)(?: again| now| yet| properly)*$", 'i').exec(clean)
    ?? new RegExp('^(?:is|has) the (?:' + thing + '|repair) (?:at|for) (.{2,80}?) (?:been )?(?:fixed|working|repaired|sorted|resolved|finished|done|complete)(?: again| now| yet)*$', 'i').exec(clean)
    ?? /^(?:can|should|may) (?:i|we) close (?:the |this )?(?:case|claim|alert|job|fault|ticket)s? (?:for|at|with) (.{2,80})$/i.exec(clean) ?? /^close (?:the |this )?(?:case|claim|alert|fault|ticket)s? (?:for|at|with) (.{2,80})$/i.exec(clean);
  if (fixed) return { job: 'DONE', about: fixed[1].trim(), asked: 'REPAIR' };
  const fitted = /^(?:is|has) the (?:installation|install|commissioning|safety check|safety checks) (?:for|at|of|with) (.{2,80}?) (?:been )?(?:done|finished|complete|completed|signed off|passed|safe)(?: now| yet)?$/i.exec(clean)
    ?? /^is the (?:system|installation|equipment|inverter|wiring|unit) (?:for|at) (.{2,80}?) safe(?: to (?:use|switch on|turn on|hand over))?(?: now| yet)?$/i.exec(clean) ?? /^is (.{2,80}?)(?:'s|s') (?:system|installation|equipment|inverter|wiring|unit) (?:installed|commissioned|signed off|safe(?: to (?:use|switch on|turn on))?)(?: now| yet)?$/i.exec(clean);
  if (fitted) return { job: 'DONE', about: fitted[1].trim(), asked: 'INSTALL' };
  const covered = new RegExp("^(?:is|are) (?:the )?(.{2,80}?)(?:'s|s') " + thing + ' (?:still )?(?:under|in|covered by) (?:the )?(?:warranty|guarantee)(?: still| now)?$', 'i').exec(clean)
    ?? new RegExp('^(?:is|are) the ' + thing + ' (?:at|for) (.{2,80}?) (?:still )?(?:under|in|covered by) (?:the )?(?:warranty|guarantee)(?: still| now)?$', 'i').exec(clean)
    ?? /^(?:is|are) (.{2,80}?) (?:still )?(?:under|in|covered by) (?:the )?(?:warranty|guarantee)(?: still| now)?$/i.exec(clean) ?? /^when does (?:the )?(?:warranty|guarantee|cover) (?:for|of|on|at) (.{2,80}?) (?:end|expire|run out|finish)$/i.exec(clean)
    ?? /^when does (.{2,80}?)(?:'s|s') (?:warranty|guarantee|cover) (?:end|expire|run out|finish)$/i.exec(clean) ?? /^does (.{2,80}?) (?:still )?have (?:a |any )?(?:warranty|guarantee)(?: left| still)?$/i.exec(clean);
  if (covered) return { job: 'COVER', about: covered[1].trim() };
  const all = /^(?:is|are) (?:everything|the (?:whole )?(?:job|work|visit)|all the work) (?:for|at|with) (.{2,80}?) (?:done|finished|complete|completed|sorted)(?: now| yet)?$/i.exec(clean)
    ?? /^(?:is|are) (?:everything|the (?:whole )?(?:job|work)|all the work) (?:done|finished|complete|completed|sorted) (?:for|at|with) (.{2,80})$/i.exec(clean) ?? /^are we (?:done|finished) with (.{2,80})$/i.exec(clean);
  if (all) return { job: 'DONE', about: all[1].trim(), asked: 'ALL' };
  if (/^(?:approve|authori[sz]e|sign off)(?: on)? (?:it|this|that|all|everything|(?:my|the|this|that|all|our) .{2,80})$/i.test(clean)) return { job: 'APPROVE' };
  const story = /^(?:what's|what is|whats) (?:happening|going on|the (?:latest|status|situation|story|update|progress|history))(?: now)? (?:with|for|on|at|about|of) (.{2,80})$/i.exec(clean)
    ?? /^(?:where are we|how (?:are|is) (?:we|it|things) (?:doing|going)|how far are we) (?:with|for|on) (.{2,80})$/i.exec(clean)
    ?? /^(?:tell me (?:everything )?about|(?:give|get) me (?:an? )?(?:full |quick )?(?:update|summary|overview|everything) (?:on|about|for)|(?:update|brief) me on|catch me up on|what do we know about|show me everything (?:about|on|for)) (.{2,80})$/i.exec(clean);
  const about = story?.[1].trim().replace(/^(?:customer|client)\s+/i, '');
  return about && !/^(?:him|her|them|it|us|me|you|this|that|the (?:business|company|weather)|our|my)\b/i.test(about) ? { job: 'STORY', about } : null;
}

const DONE = new Set(['ABORTED', 'ACCEPTED', 'ARCHIVED', 'CANCELLED', 'CLOSED', 'COMPLETED', 'DISMISSED', 'EXPIRED', 'FAILED', 'IGNORED', 'INACTIVE', 'INSTALLED', 'REJECTED', 'RESOLVED', 'TERMINATED']);
/** An accepted quote or commissioning result is settled. An accepted visit has only been agreed to by the technician. */
const finished = (row: { status: string }) => DONE.has(row.status) && !(row.status === 'ACCEPTED' && 'scheduled_start' in row);
const plain = (status: string) => status.toLowerCase().replaceAll('_', ' ');
const area = (name: string, query: Record<string, string>) => '/workspace/capabilities/' + name + '?' + new URLSearchParams(query);
type Next = { text: string; label: string; to: string };
/** unproven: closed after a visit that did not finish, with no repair recorded since. */
type Repair = { open: string[]; finished: string[]; refused: string[]; unproven: string[] };
/** Fitting and its safety checks: what still stands in the way, and what was signed off. */
type Fitting = { any: boolean; left: string[]; signedOff: string[] };
type Cover = { unit: string; until: string | null; ended: string | null };
export type CustomerStory = { customer: string; stands: Array<{ area: string; text: string }>; next: Next[]; repair: Repair; fitting: Fitting; cover: Cover[] | null; underWay: boolean; notChecked: string[] };
type Job = { id: string; title: string | null; status: string; customer_id?: string | null; site_id: string | null; asset_id?: string | null; due_at?: string | null; updated_at: string };

/** Everything linked to one customer, in every area that is on and this person may open. */
export async function customerStory(db: SupabaseClient, tenant: Caller, customer: { id: string; name: string }, now = new Date()): Promise<CustomerStory> {
  const org = tenant.organizationId, today = new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);
  const on = (key: string, ...needed: string[]) => tenant.operatingContext.capabilities.includes(key) && needed.every(permission => tenant.permissions.includes(permission));
  const may = (permission: string) => tenant.permissions.includes(permission);
  const visitScope = fieldVisitAssigneeScope(tenant);
  const stands: CustomerStory['stands'] = [], next: Next[] = [], notChecked: string[] = [];
  const read = async <T>(label: string, wanted: boolean, work: () => Promise<T>): Promise<T | null> => {
    if (!wanted) return null;
    try { return await work(); } catch { if (!notChecked.includes(label)) notChecked.push(label); return null; }
  };
  const sites = await read('Sites', may('site.read') || may('asset.read'), () => rows<{ id: string; name: string }>(db.from('sites').select('id,name').eq('organization_id', org).eq('customer_id', customer.id).limit(1000))) ?? [];
  const siteIds = sites.map(row => row.id);
  const merge = <T extends { id: string }>(lists: T[][]) => [...new Map(lists.flat().map(row => [row.id, row])).values()];
  type Asset = { id: string; asset_type: string | null; manufacturer: string | null; model: string | null; serial_number: string | null; status: string; replaced?: string | null };
  const ASSET = 'id,asset_type,manufacturer,model,serial_number,status,replaced:metadata->>replacedByAssetId';
  const assets = await read('Equipment', may('asset.read'), async () => merge<Asset>([
    await rows(db.from('assets').select(ASSET).eq('organization_id', org).eq('customer_id', customer.id).limit(1000)),
    await readIn(siteIds, part => db.from('assets').select(ASSET).eq('organization_id', org).in('site_id', part).limit(1000))])) ?? [];
  const assetIds = assets.map(row => row.id);
  const unit = (id: string | null | undefined) => { const found = assets.find(row => row.id === id); return found ? [found.manufacturer, found.model ?? found.asset_type].filter(Boolean).join(' ') + (found.serial_number ? ' (' + found.serial_number + ')' : '') : ''; };
  // Work is saved against the customer, the site or the unit, depending on where it began. All three are the same customer's work.
  const jobs = async (table: string, links: Array<'customer' | 'site' | 'asset'>, extra = '') => merge<Job & Record<string, any>>([
    links.includes('customer') ? await rows(db.from(table).select('id,title,status,site_id,due_at,updated_at' + (links.includes('asset') ? ',asset_id' : '') + extra).eq('organization_id', org).eq('customer_id', customer.id).limit(1000)) : [],
    links.includes('site') ? await readIn(siteIds, part => db.from(table).select('id,title,status,site_id,due_at,updated_at' + (links.includes('asset') ? ',asset_id' : '') + extra).eq('organization_id', org).in('site_id', part).limit(1000)) : [],
    links.includes('asset') ? await readIn(assetIds, part => db.from(table).select('id,title,status,site_id,due_at,updated_at,asset_id' + extra).eq('organization_id', org).in('asset_id', part).limit(1000)) : [],
  ]).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const SALES = on('SALES', 'sales.read');
  type Quote = { id: string; quote_number: string; status: string; total: number; currency: string; valid_until: string | null; updated_at: string };
  type Invoice = { id: string; invoice_number: string; quote_id: string | null; currency: string; created_at: string };
  const [quotes, money, refunds, invoices, installs, runs, cover, claims, alerts, cases, visits, plans, accounts, contacts, inspections, remote, contracts, followUps, checksOfPayment, work] = await Promise.all([
    read('Quotes and invoices', SALES, () => rows<Quote>(db.from('quotes').select('id,quote_number,status,total,currency,valid_until,updated_at').eq('organization_id', org).eq('customer_id', customer.id).order('updated_at', { ascending: false }).limit(1000))),
    read('Quotes and invoices', SALES, () => customerMoney(db, tenant, customer.id)),
    read('Quotes and invoices', SALES, () => rows<{ invoice_id: string; refund_due: number }>(db.from('credit_notes').select('invoice_id,refund_due').eq('organization_id', org).eq('customer_id', customer.id).eq('refund_status', 'DUE').limit(1000))),
    read('Quotes and invoices', SALES, () => rows<Invoice>(db.from('invoices').select('id,invoice_number,quote_id,currency,created_at').eq('organization_id', org).eq('customer_id', customer.id).eq('status', 'ISSUED').limit(1000))),
    read('Installations', on('INSTALLATION', 'site.read'), () => jobs('installation_orders', ['customer', 'site'])),
    read('Commissioning', on('COMMISSIONING', 'site.read'), () => jobs('commissioning_runs', ['site'], ',installation_order_id')),
    read('Warranty', on('WARRANTY', 'asset.read'), () => readIn<{ asset_id: string; ends_on: string | null; status: string }>(assetIds, part => db.from('asset_warranty_coverages').select('asset_id,ends_on,status').eq('organization_id', org).in('asset_id', part).limit(1000))),
    read('Warranty', on('WARRANTY', 'customer.read'), () => jobs('warranty_claims', ['customer', 'site', 'asset'])),
    read('Monitoring', on('MONITORING', 'situation.read'), () => jobs('monitoring_alerts', ['site', 'asset'], ',created_at,source_cleared_at')),
    read('Customer support', on('CUSTOMER_SUPPORT', 'customer.read'), () => jobs('customer_support_cases', ['customer', 'site', 'asset'], ',created_at,from_alert:details->>monitoringAlertId')),
    // A technician hears only about the visits given to them, as everywhere else.
    read('Service & repair jobs', on('FIELD_SERVICE', 'site.read'), async () => (await jobs('field_service_orders', ['customer', 'site', 'asset'], ',assigned_to,scheduled_start,scheduled_end')).filter(row => !visitScope || row.assigned_to === visitScope)),
    read('Maintenance', on('MAINTENANCE', 'site.read'), () => jobs('maintenance_plans', ['site', 'asset'])),
    read('Pay-as-you-go accounts', on('PAYGO', 'paygo.read'), () => rows<{ id: string; account_number: string; status: string; paid_until: string | null }>(db.from('paygo_accounts').select('id,account_number,status,paid_until').eq('organization_id', org).eq('customer_id', customer.id).limit(1000))),
    read('Messages', may('communication.read'), () => rows<{ id: string; channel: string }>(db.from('communication_contacts').select('id,channel').eq('organization_id', org).eq('customer_id', customer.id).limit(1000))),
    read('Sites and equipment', on('SITE_MANAGEMENT', 'site.read'), () => jobs('site_inspections', ['site'])),
    read('Remote service', on('REMOTE_SERVICE', 'site.read'), () => jobs('remote_service_sessions', ['site', 'asset'])),
    read('Contracts', on('CONTRACT_MANAGEMENT', 'customer.read'), () => jobs('contracts', ['customer', 'site'], ',effective_to,obligations')),
    read('Customers', on('CUSTOMER_MANAGEMENT', 'customer.read'), () => rows<Job & Record<string, any>>(db.from('customer_relationship_operations').select('id,title,status,due_at,updated_at').eq('organization_id', org).eq('customer_id', customer.id).limit(1000))),
    read('Payment reconciliation', on('PAYMENT_RECONCILIATION', 'payments.manage'), () => rows<Job & Record<string, any>>(db.from('payment_reconciliation_cases').select('id,title,status,due_at,updated_at,service_delivery_status,collection_obligation_id,collection_allocation_id').eq('organization_id', org).eq('customer_id', customer.id).limit(1000))),
    read('Jobs', may('work.read') && !visitScope, () => jobs('work_items', ['customer', 'site', 'asset'])),
  ]);
  const terms = contracts?.length ? await read('Contracts', true, () => readIn<{ contract_id: string; title: string; amount_due: number; currency: string; due_at: string }>(contracts.filter(row => row.status === 'ACTIVE').map(row => row.id), part => db.from('contract_payment_terms').select('contract_id,title,amount_due,currency,due_at').eq('organization_id', org).in('contract_id', part).eq('status', 'AGREED').is('collection_obligation_id', null).limit(1000))) : null;
  const stand = (name: string, texts: string[]) => { if (texts.length) stands.push({ area: name, text: texts.slice(0, 3).join('; ') + (texts.length > 3 ? '; and ' + (texts.length - 3) + ' more' : '') }); };
  const openFirst = <T extends { status: string }>(list: T[] | null) => [...(list ?? [])].sort((a, b) => Number(finished(a)) - Number(finished(b)));
  const jobText = (row: Job) => (row.title?.trim() || 'Untitled') + ', ' + plain(row.status);
  const open = (list: Array<Job & Record<string, any>> | null) => (list ?? []).filter(row => !finished(row));

  stand('Quotes', openFirst(quotes).map(row => row.quote_number + ' for ' + amount(Number(row.total), row.currency) + ', ' + plain(row.status)));
  if (money) stand('Invoices', money.owed.length ? money.owed.map(row => row.name + ', ' + amount(row.value, row.currency) + ' still owed' + (row.disputed ? ', disputed' : row.due.slice(0, 10) < today ? ', overdue since ' + day(row.due) : ', due ' + day(row.due))) : invoices?.length ? [invoices.length === 1 ? invoices[0].invoice_number + ' is paid' : 'All ' + invoices.length + ' are paid'] : []);

  // Sold, but still waiting: this is where sales, stock and suppliers meet.
  const goods = invoices?.length ? await read('Stock', on('STOCK', 'stock.read') && SALES, async () => {
    const number = new Map(invoices.map(row => [row.id, row]));
    const lines = (await readIn<{ document_id: string; product_id: string | null; description: string; quantity: number; quantity_delivered: number | null; quantity_credited: number | null }>([...number.keys()], part => db.from('sales_document_lines')
      .select('document_id,product_id,description,quantity,quantity_delivered,quantity_credited').eq('organization_id', org).eq('document_kind', 'INVOICE').in('document_id', part).limit(1000)))
      .map(row => ({ ...row, left: roundStock(Number(row.quantity) - Number(row.quantity_delivered ?? 0) - Number(row.quantity_credited ?? 0)) })).filter((row): row is typeof row & { product_id: string } => Boolean(row.product_id) && row.left > 0);
    const products = [...new Set(lines.map(row => row.product_id))], [held, sold] = await Promise.all([heldQuantities(db, org, products), products.length ? soldQuantities(db, tenant) : new Map<string, number>()]);
    const bought = await readIn<{ purchase_order_id: string; product_id: string; quantity_ordered: number; quantity_received: number | null }>(products, part => db.from('purchase_order_lines').select('purchase_order_id,product_id,quantity_ordered,quantity_received').eq('organization_id', org).in('product_id', part).limit(1000));
    const orders = may('purchasing.read') ? await readIn<{ id: string; po_number: string; status: string; expected_on: string | null }>(bought.filter(row => Number(row.quantity_ordered) > Number(row.quantity_received ?? 0)).map(row => row.purchase_order_id), part => db.from('purchase_orders').select('id,po_number,status,expected_on').eq('organization_id', org).in('status', ['DRAFT', 'ORDERED', 'PARTLY_RECEIVED']).in('id', part)) : [];
    return lines.map(line => ({ ...line, invoice: number.get(line.document_id)!, held: held.get(line.product_id) ?? 0, sold: sold.get(line.product_id) ?? 0, order: orders.find(order => bought.some(row => row.purchase_order_id === order.id && row.product_id === line.product_id)) }));
  }) : null;
  stand('Goods to hand over', (goods ?? []).map(row => row.left + ' × ' + row.description + ' on ' + row.invoice.invoice_number + ', ' + row.held + ' in stock' + (row.sold > row.held && row.sold > row.left ? ' for ' + row.sold + ' sold' : '') + (row.order ? ', ' + row.order.po_number + (row.order.status === 'DRAFT' ? ' not sent yet' : row.order.expected_on ? row.order.expected_on < today ? ' is late' : ' expected ' + day(row.order.expected_on) : ' on order') : '')));
  stand('Installation', openFirst(installs).map(jobText));
  stand('Commissioning', openFirst(runs).map(jobText));
  const active = (cover ?? []).filter(row => row.status === 'ACTIVE' && (!row.ends_on || row.ends_on >= today));
  // A unit that was swapped out hands its cover to the one in use.
  const until = (id: string | null | undefined) => active.filter(row => row.asset_id === id && !assets.find(unit => unit.id === id)?.replaced).map(row => row.ends_on ?? '9999').sort().at(-1);
  const lapsed = (id: string | null | undefined) => (cover ?? []).filter(row => row.asset_id === id && row.ends_on && row.ends_on < today).map(row => row.ends_on!).sort().at(-1) ?? null;
  const long = (value: string) => new Date(value + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  stand('Equipment', [...assets].sort((a, b) => Number(Boolean(a.replaced)) - Number(Boolean(b.replaced))).map(row => unit(row.id) + ', ' + (row.replaced ? 'swapped out' : plain(row.status)) + (until(row.id) ? until(row.id) === '9999' ? ', under warranty' : ', under warranty until ' + long(until(row.id)!) : '')));
  stand('Warranty claims', openFirst(claims).map(jobText));
  stand('Alerts', openFirst(alerts).map(jobText));
  stand('Support', openFirst(cases).map(jobText));
  stand('Visits', openFirst(visits).map(row => jobText(row) + (row.scheduled_start ? ', ' + day(row.scheduled_start) : '')));
  stand('Jobs', openFirst(work).map(jobText));
  stand('Maintenance', openFirst(plans).map(row => jobText(row) + (row.due_at ? ', ' + (row.due_at.slice(0, 10) < today ? 'was due ' : 'due ') + day(row.due_at) : '')));
  stand('PAYGo', (accounts ?? []).map(row => row.account_number + ', ' + (row.status === 'ACTIVE' ? row.paid_until && Date.parse(row.paid_until) > now.getTime() ? 'paid until ' + day(row.paid_until) : 'out of credit' : plain(row.status))));

  const others: Array<[StepArea, string, string, Array<Job & Record<string, any>> | null]> = [['SITE_MANAGEMENT', 'Inspections', 'inspection', inspections], ['REMOTE_SERVICE', 'Remote service', 'remote session', remote], ['CONTRACT_MANAGEMENT', 'Contracts', 'contract', contracts], ['CUSTOMER_MANAGEMENT', 'Follow-ups', 'follow-up', followUps]];
  for (const [, name,, list] of others) stand(name, openFirst(list).map(jobText));

  // A waiting customer comes first, then what stops the work, then the money.
  const last = contacts?.length ? (await read('Messages', true, () => readIn<{ contact_id: string; channel: string; direction: string; occurred_at: string }>(contacts.map(row => row.id), part => db.from('communication_messages').select('contact_id,channel,direction,occurred_at').eq('organization_id', org).in('contact_id', part).order('occurred_at', { ascending: false }).limit(50))) ?? []).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0] : undefined;
  if (last) stand('Messages', [(last.direction === 'INBOUND' ? 'They wrote last, ' : 'We wrote last, ') + day(last.occurred_at)]);
  if (last?.direction === 'INBOUND') next.push({ text: 'They wrote on ' + day(last.occurred_at) + ' and nobody has replied.', label: 'Reply', to: '/workspace/messages?contact=' + last.contact_id + (may('communication.send') && ['WHATSAPP', 'SMS'].includes(last.channel) ? '&reply=1' : '') });
  const linked = await read('Service & repair jobs', on('FIELD_SERVICE', 'site.read') && Boolean(cases?.length || claims?.length), () => readIn<{ source_record_id: string; field_service_order_id: string }>([...(cases ?? []), ...(claims ?? [])].map(row => row.id), part => db.from('service_case_field_visits').select('source_record_id,field_service_order_id').eq('organization_id', org).in('source_record_id', part).limit(1000)));
  for (const [kind, name, list] of [['CUSTOMER_SUPPORT', 'case', open(cases)], ['WARRANTY', 'claim', open(claims)]] as const) for (const row of list) {
    if (!linked || !visits) break;
    if (row.status === 'WAITING_CUSTOMER') { next.push({ text: '“' + row.title + '” is waiting for the customer to answer. Follow up if it has been long.', label: 'Open the case', to: area(kind, { recordId: row.id }) }); continue; }
    if (visitScope && !visits.some(visit => linked.some(link => link.source_record_id === row.id && link.field_service_order_id === visit.id))) { next.push({ text: '“' + row.title + '” is open. I can only see visits given to you, so ask whoever sends technicians whether one is booked.', label: 'Open the ' + name, to: area(kind, { recordId: row.id }) }); continue; }
    const mine = visits.filter(visit => linked.some(link => link.source_record_id === row.id && link.field_service_order_id === visit.id));
    if (mine.some(visit => !finished(visit))) continue;
    const latest = mine[0]?.status, done = latest === 'COMPLETED', ends = until(row.asset_id);
    next.push({ text: done ? 'The visit for “' + row.title + '” is finished. Check it is fixed, then close the ' + name + '.'
      : latest ? 'The last visit for “' + row.title + '” ' + (latest === 'FAILED' ? 'did not finish' : 'was cancelled') + '. Book another.'
      : '“' + row.title + '” ' + (kind === 'WARRANTY' ? row.status === 'APPROVED' ? 'was approved, but the repair has not started and ' : row.status === 'IN_REPAIR' ? 'is being repaired and ' : 'has not been decided and ' : '') + 'has no visit booked.' + (kind === 'CUSTOMER_SUPPORT' && ends ? ' ' + (unit(row.asset_id) || 'The equipment') + ' is still under warranty, so the supplier may cover it.' : '') + (kind === 'WARRANTY' && !ends && lapsed(row.asset_id) ? ' The recorded warranty ended on ' + long(lapsed(row.asset_id)!) + ', so agree who pays before sending anyone.' : ''), label: 'Open the ' + name, to: area(kind, { recordId: row.id }) });
  }
  // A job raised without a case has only its visit to speak for it, so a visit that failed must not take it out of sight.
  const workVisits = await read('Service & repair jobs', on('FIELD_SERVICE', 'site.read') && open(work).length > 0, () => readIn<{ work_item_id: string; field_service_order_id: string }>(open(work).map(row => row.id), part => db.from('work_item_field_visits').select('work_item_id,field_service_order_id').eq('organization_id', org).in('work_item_id', part).limit(1000)));
  if (workVisits && visits) for (const row of open(work)) {
    const mine = visits.filter(visit => workVisits.some(link => link.work_item_id === row.id && link.field_service_order_id === visit.id));
    if (mine.length && mine.every(visit => ['FAILED', 'CANCELLED'].includes(visit.status))) next.push({ text: 'The last visit for “' + (row.title ?? 'Job') + '” ' + (mine[0].status === 'FAILED' ? 'did not finish' : 'was cancelled') + '. Book another.', label: 'Open the job', to: '/workspace/work/' + row.id });
  }
  const month = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const visitsFor = (row: Job) => linked && visits ? visits.filter(visit => linked.some(link => link.source_record_id === row.id && link.field_service_order_id === visit.id)) : [];
  const closed = (list: Array<Job & Record<string, any>> | null) => (list ?? []).filter(row => ['RESOLVED', 'CLOSED'].includes(row.status));
  const unproven = new Set([...closed(cases), ...closed(claims)].filter(row => { const mine = visitsFor(row); return mine[0]?.status === 'FAILED' && !mine.some(visit => visit.status === 'COMPLETED'); }).map(row => row.id));
  const refused = (claims ?? []).filter(row => row.status === 'REJECTED' && ![...(cases ?? []), ...(visits ?? [])].some(item => (item.asset_id ? item.asset_id === row.asset_id : item.site_id === row.site_id) && (!finished(item) || ['RESOLVED', 'CLOSED', 'COMPLETED'].includes(item.status) && item.updated_at > row.updated_at)));
  for (const row of refused) if (row.updated_at >= month) next.push({ text: 'The warranty claim “' + row.title + '” was refused and no repair is recorded since. Tell the customer, or agree a paid repair.', label: 'Open the claim', to: area('WARRANTY', { recordId: row.id }) });
  // A booked visit is not a visit that happened. Say so when it was never sent, nobody arrived or no report came back.
  for (const row of open(visits)) {
    const start = row.scheduled_start as string | null, late = start && Date.parse(row.scheduled_end ?? start) < now.getTime(), at = start ? ' for ' + day(start) : '';
    const to = area('FIELD_SERVICE', { recordId: row.id, ...(may('work.assign') ? { manageVisit: '1' } : {}) });
    if (row.status === 'OPEN') next.push({ text: '“' + row.title + '” is booked' + at + ' but ' + (late ? 'was never sent to a technician. Choose a new time and send it.' : 'has not been sent to the technician.'), label: late ? 'Rebook the visit' : 'Send the visit', to });
    else if (late && ['DISPATCHED', 'ACCEPTED', 'EN_ROUTE'].includes(row.status)) next.push({ text: '“' + row.title + '” was booked' + at + ' and nobody has recorded arriving. Call the technician, then move the visit or tell the customer.', label: 'Open the visit', to });
    else if (late && Date.parse(row.scheduled_end ?? start) < now.getTime() - 86_400_000) next.push({ text: '“' + row.title + '” started but has no finished report' + (start ? ', and it was booked' + at : '') + '.', label: 'Open the visit', to });
  }
  const same = (list: Array<Job & Record<string, any>>, row: Job) => list.find(item => item.asset_id ? item.asset_id === row.asset_id : item.site_id && !row.asset_id && item.site_id === row.site_id);
  // A second alert on a unit whose open case came from a different one may be a new fault. It is not assumed to be covered.
  for (const row of open(alerts)) {
    const kase = same(open(cases), row);
    if (row.status === 'OPEN' && kase?.from_alert && kase.from_alert !== row.id && !open(cases).some(item => item.from_alert === row.id)) next.push({ text: '“' + row.title + '” is also open' + (unit(row.asset_id) ? ' on ' + unit(row.asset_id) : '') + '. “' + kase.title + '” came from a different alert, so check whether this is the same fault or needs its own case.', label: 'Open the alert', to: '/workspace/capabilities/MONITORING?record=' + row.id });
  }
  const unsettled = new Set<string>();
  for (const row of open(alerts)) if (!same(open(cases), row) && !same(open(claims), row) && !same(open(visits), row)) {
    const shaky = same([...closed(cases), ...closed(claims)].filter(item => unproven.has(item.id) && item.updated_at >= (row.created_at ?? '9')), row), kind = cases?.some(item => item.id === shaky?.id) ? 'CUSTOMER_SUPPORT' : 'WARRANTY';
    if (shaky) { unsettled.add(shaky.id); next.push({ text: '“' + row.title + '” is still open. “' + shaky.title + '” was closed although its last visit did not finish. Reopen it and send someone again.', label: kind === 'WARRANTY' ? 'Open the claim' : 'Open the case', to: area(kind, { recordId: shaky.id }) }); continue; }
    const repaired = same([...(cases ?? []), ...(claims ?? []), ...(visits ?? []).filter(item => item.status === 'COMPLETED')].filter(item => finished(item) && item.updated_at >= (row.created_at ?? '9')), row);
    next.push({ text: '“' + row.title + '” is ' + (repaired ? 'still open although the repair was recorded as finished. Check the equipment is working, then close the alert.' : (row.status === 'INVESTIGATING' ? 'being looked into' : row.status === 'ESCALATED' ? 'passed up because it could not be solved' : row.status === 'ACKNOWLEDGED' ? 'seen' : 'open') + (unit(row.asset_id) ? ' on ' + unit(row.asset_id) : '') + (row.status === 'OPEN' ? ' and nobody is working on it.' : ', with no case or visit for it yet.') + (row.source_cleared_at ? ' The equipment has since reported that it cleared.' : '') + (until(row.asset_id) ? ' The unit is still under warranty.' : '')), label: 'Open the alert', to: area('MONITORING', { recordId: row.id }) });
  }
  for (const [kind, name, list] of [['CUSTOMER_SUPPORT', 'case', cases], ['WARRANTY', 'claim', claims]] as const) for (const row of list ?? [])
    if (row.status === 'RESOLVED' && unproven.has(row.id) && !unsettled.has(row.id)) next.push({ text: '“' + row.title + '” was marked as solved, but its last visit did not finish. Ask the customer if it works, then close it or reopen it.', label: 'Open the ' + name, to: area(kind, { recordId: row.id }) });
  // A repair the warranty no longer covers is somebody's bill. Closing the case is how a person says it was free.
  if (invoices && quotes && cover && may('sales.write')) for (const row of cases ?? []) {
    if (row.status !== 'RESOLVED' || !row.asset_id || !visitsFor(row).some(visit => visit.status === 'COMPLETED') || !lapsed(row.asset_id)) continue;
    const swapped = assets.find(item => item.id === row.asset_id)?.replaced;
    if (until(row.asset_id) || swapped && until(swapped) || claims?.some(claim => claim.asset_id === row.asset_id && claim.status !== 'REJECTED' && claim.updated_at >= row.created_at)) continue;
    if (invoices.some(invoice => invoice.created_at >= row.created_at) || quotes.some(quote => ['DRAFT', 'SENT', 'ACCEPTED'].includes(quote.status) && quote.updated_at >= row.created_at)) continue;
    next.push({ text: 'The repair for “' + row.title + '” was out of warranty and I can find no invoice for it. Bill it, or close the case if it was free.', label: 'Open the case', to: area('CUSTOMER_SUPPORT', { recordId: row.id }) });
  }
  const parts = visits?.some(row => row.status === 'COMPLETED') ? await read('Stock', on('STOCK', 'stock.read'), () => visitPartsStillInStock(db, org, { now })) : null;
  for (const row of parts ?? []) if (visits!.some(visit => visit.id === row.visitId)) next.push({ text: row.parts.map(part => part.quantity + ' × ' + part.productName).join(', ') + ' used on the visit has not been taken out of stock.', label: 'Record the parts', to: area('STOCK', { partsVisit: row.visitId }) });
  for (const [name, label, list] of [['INSTALLATION', 'installation', open(installs)], ['MAINTENANCE', 'maintenance', open(plans)]] as const) for (const row of list)
    { const step = stepOf(name, row as StepRow, now); if (['LATE', 'STOPPED', 'DO'].includes(step.move)) next.push({ text: '“' + (row.title ?? 'The ' + label) + '”: ' + step.text, label: 'Open the ' + label, to: area(name, { recordId: row.id }) }); }
  for (const row of goods ?? []) if (row.held < row.left) {
    if (!row.order) next.push({ text: row.invoice.invoice_number + ' needs ' + row.left + ' × ' + row.description + ', with ' + row.held + ' in stock' + (may('purchasing.read') ? ' and none on order.' : '.'), label: 'Order ' + row.description, to: area('STOCK', { orderProduct: row.product_id }) });
    else if (row.order.status === 'DRAFT' || row.order.expected_on && row.order.expected_on < today) next.push({ text: row.invoice.invoice_number + ' is waiting for ' + row.description + '. ' + row.order.po_number + (row.order.status === 'DRAFT' ? ' has not been sent to the supplier.' : ' is late, so chase the supplier.'), label: 'Open ' + row.order.po_number, to: area('STOCK', { purchaseOrderId: row.order.id }) });
  }
  // Goods on the shelf that are already sold: everything on that invoice must be there before it is called ready.
  if (may('sales.write')) for (const invoice of invoices ?? []) {
    const waiting = (goods ?? []).filter(row => row.document_id === invoice.id);
    const shared = waiting.filter(row => row.sold > row.held);
    // The same unit on the shelf cannot be promised to two customers.
    if (waiting.length && waiting.every(row => row.held >= row.left) && shared.length) next.push({ text: invoice.invoice_number + ' needs ' + shared.map(row => row.left + ' × ' + row.description + '. ' + row.held + (row.held === 1 ? ' is' : ' are') + ' in stock, but ' + row.sold + ' are sold across all customers').join('; ') + '. Decide who gets it first' + (shared.every(row => row.order) ? '; more is on order.' : ', and order more.'), label: 'Open ' + invoice.invoice_number, to: area('SALES', { invoiceId: invoice.id }) });
    else if (waiting.length && waiting.every(row => row.held >= row.left)) next.push({ text: waiting.map(row => row.left + ' × ' + row.description).join(', ') + ' for ' + invoice.invoice_number + (waiting.length === 1 && waiting[0].left === 1 ? ' is' : ' are') + ' in stock and ready to hand over.', label: 'Hand over goods', to: area('SALES', { invoiceId: invoice.id, deliver: '1' }) });
  }
  if (invoices && may('sales.write')) for (const row of quotes ?? []) if (row.status === 'ACCEPTED' && !invoices.some(invoice => invoice.quote_id === row.id)) next.push({ text: row.quote_number + ' was accepted but has no invoice yet.', label: 'Open ' + row.quote_number, to: area('SALES', { quoteId: row.id }) });
  if (runs) for (const row of installs ?? []) if (row.status === 'INSTALLED' && !runs.some(run => run.installation_order_id === row.id || run.site_id === row.site_id))
    next.push({ text: '“' + (row.title ?? 'The installation') + '” is finished but not commissioned, so its warranty and servicing have not started.', label: 'Start commissioning', to: area('COMMISSIONING', { start: '1', ...(row.site_id ? { siteId: row.site_id } : {}), title: (row.title ?? 'Installation') + ' check' }) });
  const checks: Readonly<Record<string, string>> = { OPEN: 'has not been started.', IN_PROGRESS: 'is not finished.', FAILED: 'did not pass. Do not treat the system as safe until it is fixed and tested again.', REQUIRES_RETEST: 'must be tested again after a failed safety check.', PASSED: 'passed, but nobody has signed it off.' };
  const unsigned = (runs ?? []).filter(row => checks[row.status]);
  for (const row of [...unsigned].sort((a, b) => Number(['FAILED', 'REQUIRES_RETEST'].includes(b.status)) - Number(['FAILED', 'REQUIRES_RETEST'].includes(a.status)))) {
    const step = { text: '“' + (row.title ?? 'The safety check') + '” ' + checks[row.status], label: 'Open the safety checks', to: area('COMMISSIONING', { recordId: row.id }) };
    if (['FAILED', 'REQUIRES_RETEST'].includes(row.status)) next.unshift(step); else next.push(step);
  }
  for (const row of refunds ?? []) { const invoice = invoices?.find(item => item.id === row.invoice_id); next.push({ text: 'We owe them a refund of ' + amount(Number(row.refund_due), invoice?.currency ?? 'ZMW') + (invoice ? ' on ' + invoice.invoice_number : '') + '. Pay it back, then record the reference.', label: 'Open the refund', to: area('SALES', { invoiceId: row.invoice_id }) }); }
  for (const row of quotes ?? []) if (row.status === 'SENT') next.push({ text: row.quote_number + ' is waiting for their answer' + (row.valid_until ? row.valid_until < today ? ' and has expired.' : ', valid until ' + day(row.valid_until) + '.' : '.'), label: 'Open ' + row.quote_number, to: area('SALES', { quoteId: row.id }) });
  for (const [key,, label, list] of others) for (const row of open(list)) { const step = stepOf(key, row as StepRow, now); if (['LATE', 'STOPPED', 'DO'].includes(step.move)) next.push({ text: '“' + (row.title ?? 'The ' + label) + '”: ' + step.text, label: 'Open the ' + label, to: area(key, { recordId: row.id }) }); }
  for (const row of terms ?? []) if (row.due_at < now.toISOString()) next.push({ text: '“' + row.title + '”, ' + amount(Number(row.amount_due), row.currency) + ', was due ' + day(row.due_at) + ' under their contract and has not been billed.', label: 'Bill it', to: area('CONTRACT_MANAGEMENT', { recordId: row.contract_id }) });
  // A noted payment nobody has matched is said below with its amount. These are the checks that went wrong or stopped half way.
  for (const row of checksOfPayment ?? []) if (row.status !== 'OPEN' || row.service_delivery_status === 'FAILED') { const step = stepOf('PAYMENT_RECONCILIATION', row as StepRow, now); if (['LATE', 'STOPPED', 'DO'].includes(step.move)) next.push({ text: '“' + (row.title ?? 'Payment') + '”: ' + step.text, label: 'Check the payment', to: area('PAYMENT_RECONCILIATION', { recordId: row.id }) }); }
  for (const row of accounts ?? []) if (row.status === 'AWAITING_DEPOSIT') next.push({ text: 'PAYGo account ' + row.account_number + ' is waiting for its deposit.', label: 'Open ' + row.account_number, to: area('PAYGO', { accountId: row.id }) });
  for (const row of accounts ?? []) if (row.status === 'ACTIVE' && !(row.paid_until && Date.parse(row.paid_until) > now.getTime())) next.push({ text: 'PAYGo account ' + row.account_number + ' is out of credit.', label: 'Open ' + row.account_number, to: area('PAYGO', { accountId: row.id }) });
  if (money?.noted.length && may('payments.manage')) next.push({ text: amount(money.noted[0].amount, money.noted[0].currency) + (money.noted[0].reference ? ' (' + money.noted[0].reference + ')' : '') + ' is noted but not taken off what they owe. Match it before asking for more.', label: 'Check the payment', to: '/workspace/capabilities/PAYMENT_RECONCILIATION' });
  else for (const row of (money?.owed ?? []).filter(row => !row.disputed && row.due.slice(0, 10) < today).slice(0, 1)) {
    const unhappy = open(cases).length + open(claims).length > 0;
    next.push({ text: row.name + ' is overdue, ' + amount(row.value, row.currency) + '.' + (unhappy ? ' They also have an open problem, so speak to them about both.' : ''), ...(on('COLLECTIONS', 'payments.manage', 'communication.send')
      ? { label: 'Open the reminder', to: area('COLLECTIONS', { recordId: row.obligationId, remind: '1' }) } : row.invoiceId ? { label: 'Open ' + row.name, to: area('SALES', { invoiceId: row.invoiceId }) } : { label: 'Open the customer', to: '/workspace/customers/' + customer.id }) });
  }
  const repairs = [['Alert', alerts], ['Case', cases], ['Warranty claim', claims], ['Visit', visits]] as const;
  const repair = { open: repairs.flatMap(([name, list]) => open(list).map(row => name + ': ' + jobText(row))),
    unproven: [...closed(cases), ...closed(claims)].filter(row => unproven.has(row.id) && ![...closed(cases), ...closed(claims), ...(visits ?? []).filter(visit => visit.status === 'COMPLETED')].some(item => !unproven.has(item.id) && item.updated_at > row.updated_at && (item.asset_id ? item.asset_id === row.asset_id : item.site_id === row.site_id))).map(row => row.title ?? 'The case'),
    finished: repairs.flatMap(([name, list]) => (list ?? []).filter(row => ['RESOLVED', 'CLOSED', 'COMPLETED'].includes(row.status) && !unproven.has(row.id)).map(row => name + ': ' + jobText(row) + ' ' + day(row.updated_at))), refused: refused.map(row => row.title ?? 'Warranty claim') };
  const name = (row: Job, other: string) => '“' + (row.title?.trim() || other) + '”';
  const fitting: Fitting = { any: Boolean(installs?.length || runs?.length), left: [...open(installs).map(row => name(row, 'The installation') + ' is still ' + plain(row.status) + '.'),
    ...(installs ?? []).filter(row => row.status === 'INSTALLED' && runs && !runs.some(run => run.installation_order_id === row.id || run.site_id === row.site_id)).map(row => name(row, 'The installation') + ' is fitted, but its safety checks have not been started.'),
    ...unsigned.map(row => name(row, 'The safety check') + ' ' + checks[row.status])], signedOff: (runs ?? []).filter(row => row.status === 'ACCEPTED').map(row => name(row, 'The safety check') + ' signed off on ' + day(row.updated_at)) };
  const units: Cover[] | null = cover ? assets.filter(row => !row.replaced).map(row => ({ unit: unit(row.id), until: until(row.id) ? until(row.id) === '9999' ? 'with no end date saved' : 'until ' + long(until(row.id)!) : null, ended: lapsed(row.id) ? long(lapsed(row.id)!) : null })) : null;
  return { customer: customer.name, stands, next, repair, fitting, cover: units, underWay: Boolean(repair.open.length || open(installs).length || open(runs).length || open(work).length || others.some(([key,,, list]) => key !== 'CONTRACT_MANAGEMENT' && open(list).length) || terms?.some(row => row.due_at < now.toISOString()) || goods?.length || money?.owed.length), notChecked };
}

/** The work areas that are on and the tools that are connected, as they are now. */
export async function workspaceSetUp(db: SupabaseClient, tenant: Caller) {
  const areas = discoverWorkspaceCapabilityRegistry(tenant.operatingContext.capabilities, [], tenant.permissions).nativeCapabilities.filter(item => item.enabled)
    .map(item => ({ key: item.key, name: item.label, canOpen: item.authorized }));
  const tools = canSeeTools(tenant) ? await connectedTools(db, tenant) : null;
  return { areas, tools };
}

/** The first few steps, always saying how many more there are. */
const listed = (next: CustomerStory['next']) => next.slice(0, 6).map((item, index) => (index + 1) + '. ' + item.text).join('\n') + (next.length > 6 ? '\nAnd ' + (next.length - 6) + ' more on their records.' : '');
const only = (summary: string, rationale = ''): FormReply => ({ inference: say(summary, rationale), openTools: [] });
/** Null when the words are not about a customer, so Ellie's usual answer can take the question. */
export async function wholeReply(db: SupabaseClient, tenant: Caller, request: WholeRequest, now = new Date()): Promise<FormReply | null> {
  try {
    if (request.job === 'SET_UP') {
      const [{ areas, tools }, waiting] = await Promise.all([workspaceSetUp(db, tenant), listNativeResponsibilities(db, tenant).catch(() => null)]);
      const count = (key: string) => { const found = (waiting?.items ?? []).filter(item => item.capability === key).length; const more = waiting?.more.some(item => item.key === key); return more ? found ? 'at least ' + found + ' waiting for you' : 'some waiting for you' : found ? found + ' waiting for you' : ''; };
      const ready = tools?.filter(tool => tool.state === 'WORKING') ?? [], down = tools?.filter(isDown) ?? [], stuck = tools?.filter(tool => tool.state === 'NOT_FINISHED') ?? [];
      const tool = (row: ConnectedTool) => '- ' + row.name + (row.testOnly ? ' (test money only)' : '') + (row.worksWith.length ? ': works with ' + row.worksWith.join(', ') : '');
      return only(areas.length + (areas.length === 1 ? ' work area is' : ' work areas are') + ' on' + (tools ? ' and ' + ready.length + (ready.length === 1 ? ' tool is' : ' tools are') + ' connected and working.' : '.'), [
        'Work areas\n' + areas.map(row => '- ' + row.name + (!row.canOpen ? ': your role can’t open this' : count(row.key) ? ': ' + count(row.key) : '')).join('\n'),
        ready.length ? 'Tools\n' + ready.map(tool).join('\n') : '', down.length ? 'Not working\n' + down.map(row => '- ' + downLine(row) + ' ' + fixLine(tenant, row)).join('\n') : '', stuck.length ? 'Not finished connecting\n' + stuck.map(row => '- ' + row.name + ': finish it in Settings').join('\n') : '',
        'Ask me what is happening with any customer and I’ll follow them through all of these.'].filter(Boolean).join('\n\n'));
    }
    if (request.job === 'APPROVE') return only('I can’t approve anything.', 'An approval is decided by a person, and not by the one who asked for it. Open Settings, then Approvals, to see what is waiting.');
    if (request.job === 'AREA') return await areaReply(db, tenant, request.area, now, person => customerStory(db, tenant, person, now));
    if (request.job === 'FAULTS_AND_DEBTS') return await faultsAndDebts(db, tenant, now);
    if (request.job === 'BEST') return only('I can’t say. Nobody’s work is scored here, and I won’t guess about a person.', 'I can show you which visits are late, failed or still waiting for a report. Ask me what is happening with service and repair jobs.');
    const customer = await subject(db, tenant, request.about);
    // A full name nobody has saved is said plainly. Other words are not a customer, and get her usual answer.
    if (!customer) return may(tenant, 'customer.read') && (['DONE', 'COVER'].includes(request.job) || /^\p{Lu}[\p{L}'-]+(?: \p{Lu}[\p{L}'-]+)+$/u.test(request.about)) ? only('I didn’t find “' + request.about + '”.', 'Check the spelling, or give me an invoice, site or serial number.') : null;
    if ('many' in customer) return whichCustomer(request.about, customer.many);
    const [story, known] = await Promise.all([customerStory(db, tenant, customer, now), request.job === 'STORY' ? whatIsKnown(db, tenant, [customer], now) : []]);
    if (request.job === 'COVER') return coverReply(story, customer.id);
    if (request.job === 'DONE') return doneReply(story, request.asked, customer.id);
    return { inference: say(story.customer + ': ' + (story.next.length ? story.next.length + (story.next.length === 1 ? ' thing needs' : ' things need') + ' doing.' : story.notChecked.length ? 'nothing is waiting in the areas I could check.' : story.underWay ? 'work is open, with nothing late on their records.' : story.stands.length ? 'nothing is waiting.' : 'only their name is saved so far.'), [
      story.next.length ? 'What to do next\n' + listed(story.next) : '',
      story.stands.length ? 'Where things stand\n' + story.stands.map(row => '- ' + row.area + ': ' + row.text).join('\n') : '',
      known.length ? 'Worth knowing\n' + known.map(text => '- ' + text).join('\n') : '',
      story.notChecked.length ? 'I couldn’t check ' + story.notChecked.join(', ') + ' just now, so there may be more.' : '',
      unvisited(story.next, tenant) ? 'I can get that visit booked. Tell me the day, the time and who should go.' : ''].filter(Boolean).join('\n\n')),
      ...(unvisited(story.next, tenant) ? { visitAsk: { about: story.customer } } : {}),
      openTools: [...story.next.slice(0, 3).map(({ label, to }) => ({ label, to })), { label: 'Open the customer', to: '/workspace/customers/' + customer.id }] };
  } catch { return only('I couldn’t check the records just now.', 'Nothing has changed. Ask me again in a moment.'); }
}

/** The customers who are waiting on us while they also owe us. */
async function faultsAndDebts(db: SupabaseClient, tenant: Caller, now: Date): Promise<FormReply> {
  const org = tenant.organizationId, on = (key: string, ...needed: string[]) => tenant.operatingContext.capabilities.includes(key) && needed.every(permission => may(tenant, permission));
  if (!may(tenant, 'customer.read') || !on('SALES', 'sales.read') && !on('COLLECTIONS', 'payments.manage')) return only('I can’t compare the two for you.', 'Your role needs both customers and payments for that.');
  const SCAN = 1000, CHUNK = 1000;
  // A list drawn from part of the records is never given as if it were all of them.
  const whole = <T>(found: T[]) => { if (found.length >= SCAN) throw new Error('ELLIE_ANSWER_TOO_LARGE'); return found; };
  type Problem = { title: string; status: string; customer_id?: string | null; site_id: string | null; asset_id: string | null };
  const sources = ([['CUSTOMER_SUPPORT', 'customer.read', 'customer_support_cases', true], ['WARRANTY', 'customer.read', 'warranty_claims', true], ['MONITORING', 'situation.read', 'monitoring_alerts', false]] as const).filter(([key, permission]) => on(key, permission));
  if (!sources.length) return only('There are no problems to compare here yet.', 'Customer support, Warranty and Monitoring are off, or your role doesn’t include them.');
  const [debts, ...found] = await Promise.all([
    rows<{ customer_id: string | null; amount_due: number; amount_allocated: number; currency: string; due_at: string }>(db.from('collection_obligations').select('customer_id,amount_due,amount_allocated,currency,due_at').eq('organization_id', org).in('status', ['OPEN', 'PARTIALLY_PAID', 'DISPUTED']).limit(SCAN)).then(whole),
    ...sources.map(([, , table, named]) => rows<Problem>(db.from(table).select('title,status,site_id,asset_id' + (named ? ',customer_id' : '')).eq('organization_id', org).not('status', 'in', '(' + [...DONE].join(',') + ')').limit(SCAN)).then(whole)),
  ]);
  const problems = found.flat().filter(row => !finished(row));
  const unnamed = problems.filter(row => !row.customer_id);
  const assets = new Map((await readIn<{ id: string; customer_id: string | null; site_id: string | null }>(unnamed.flatMap(row => row.asset_id ? [row.asset_id] : []), part => db.from('assets').select('id,customer_id,site_id').eq('organization_id', org).in('id', part).limit(CHUNK))).map(row => [row.id, row]));
  const siteOf = (row: Problem) => row.site_id ?? assets.get(row.asset_id ?? '')?.site_id ?? '';
  const sites = new Map((await readIn<{ id: string; customer_id: string | null }>(unnamed.map(siteOf).filter(Boolean), part => db.from('sites').select('id,customer_id').eq('organization_id', org).in('id', part).limit(CHUNK))).map(row => [row.id, row.customer_id]));
  const wrong = new Map<string, string[]>();
  for (const row of problems) { const owner = row.customer_id ?? assets.get(row.asset_id ?? '')?.customer_id ?? sites.get(siteOf(row)); if (owner) wrong.set(owner, [...(wrong.get(owner) ?? []), row.title]); }
  const owing = new Map<string, { sums: Map<string, number>; late: boolean }>();
  for (const row of debts) {
    const left = Number(row.amount_due) - Number(row.amount_allocated);
    if (!row.customer_id || left <= 0 || !wrong.has(row.customer_id)) continue;
    const entry = owing.get(row.customer_id) ?? { sums: new Map<string, number>(), late: false };
    entry.sums.set(row.currency, (entry.sums.get(row.currency) ?? 0) + left); entry.late ||= Date.parse(row.due_at) < now.getTime(); owing.set(row.customer_id, entry);
  }
  const looked = 'I looked at ' + sources.map(([key]) => ({ CUSTOMER_SUPPORT: 'support cases', WARRANTY: 'warranty claims', MONITORING: 'equipment alerts' })[key]).join(', ') + '.';
  if (!owing.size) return only('No customer has both an open problem and money owed.', looked);
  const people = await readIn<{ id: string; name: string }>([...owing.keys()], part => db.from('customers').select('id,name').eq('organization_id', org).in('id', part).limit(CHUNK));
  const both = people.map(row => ({ ...row, ...owing.get(row.id)!, wrong: wrong.get(row.id)! })).sort((a, b) => Number(b.late) - Number(a.late) || b.wrong.length - a.wrong.length || a.name.localeCompare(b.name));
  return { inference: say(both.length + (both.length === 1 ? ' customer has' : ' customers have') + ' an open problem and also ' + (both.length === 1 ? 'owes' : 'owe') + ' you money.', both.slice(0, 6).map((row, index) => (index + 1) + '. ' + row.name + ': owes ' + [...row.sums].map(([currency, value]) => amount(Math.round(value * 100) / 100, currency)).join(' and ') + (row.late ? ', overdue' : '') + '. Waiting on “' + row.wrong[0] + '”' + (row.wrong.length > 1 ? ' and ' + (row.wrong.length - 1) + ' more' : '') + '.').join('\n')
    + (both.length > 6 ? '\n\nThere are ' + (both.length - 6) + ' more.' : '') + '\n\nSpeak to them about both together. ' + looked), openTools: both.slice(0, 3).map(row => ({ label: 'Open ' + row.name, to: '/workspace/customers/' + row.id })) };
}

const may = (tenant: Caller, permission: string) => tenant.permissions.includes(permission);
/** Never a yes on someone's word alone: what is open, what is recorded as finished, and what that record does not prove. */
function doneReply(story: CustomerStory, asked: 'REPAIR' | 'ALL' | 'INSTALL', customerId: string): FormReply {
  const missing = story.notChecked.length ? 'I couldn’t check ' + story.notChecked.join(', ') + ' just now.' : '';
  const tools = [...story.next.slice(0, 3).map(({ label, to }) => ({ label, to })), { label: 'Open the customer', to: '/workspace/customers/' + customerId }];
  const steps = story.next.length ? 'What to do next\n' + listed(story.next) : '';
  const reply = (summary: string, ...parts: string[]): FormReply => ({ inference: say(summary, parts.filter(Boolean).join('\n\n')), openTools: tools });
  if (asked === 'INSTALL') {
    const faults = story.repair.open.length ? 'Still open\n' + story.repair.open.map(row => '- ' + row).join('\n') : '';
    if (story.fitting.left.length) return reply('Not yet.', story.fitting.left.map(row => '- ' + row).join('\n'), faults, missing);
    if (missing) return reply('I can’t say yet.', missing);
    if (!story.fitting.signedOff.length) return reply(story.fitting.any ? 'It is recorded as fitted, but I have no signed-off safety check.' : 'I have no installation or safety check recorded for ' + story.customer + '.', faults);
    return reply(faults ? 'The safety checks were signed off, but a problem has been reported since or is still open.' : 'The records say it was tested and signed off.', story.fitting.signedOff.map(row => '- ' + row).join('\n'), faults, 'This is what people recorded on the day. I can’t see the equipment now.');
  }
  if (story.repair.open.length) return reply('Not yet. ' + story.customer + ' still has ' + story.repair.open.length + ' open ' + (story.repair.open.length === 1 ? 'record.' : 'records.'), 'Still open\n' + story.repair.open.map(row => '- ' + row).join('\n'), steps, missing);
  if (missing) return reply('I can’t say yet.', missing, steps);
  if (asked === 'ALL' && (story.next.length || story.underWay)) return reply('Not everything. ' + story.customer + ' still has work or money outstanding.', steps, 'Where things stand\n' + story.stands.map(row => '- ' + row.area + ': ' + row.text).join('\n'));
  if (asked === 'ALL') return reply(story.stands.length ? 'Nothing is outstanding on their records.' : 'Only their name is saved so far.', story.stands.length ? 'Where things stand\n' + story.stands.map(row => '- ' + row.area + ': ' + row.text).join('\n') : '');
  if (story.repair.unproven.length) return reply('I can’t say it is fixed.', 'Closed, but the last visit did not finish and no repair is recorded since\n' + story.repair.unproven.slice(0, 4).map(row => '- ' + row).join('\n'), steps);
  if (story.repair.refused.length) return reply('No repair is recorded.', 'The warranty claim was refused: ' + story.repair.refused.join(', ') + '. Nobody has recorded fixing it since.', steps);
  if (!story.repair.finished.length) return reply('I have no fault or repair recorded for ' + story.customer + '.', steps);
  return reply('The records say it is finished.', 'Recorded as finished\n' + story.repair.finished.slice(0, 4).map(row => '- ' + row).join('\n'), 'This is what people recorded. I have not seen a reading from the equipment itself, so confirm with the customer if you are unsure.', steps);
}

/** Cover is what was saved for each unit in use. Nothing saved is not the same as no warranty, so she says which it is. */
function coverReply(story: CustomerStory, customerId: string): FormReply {
  const openTools = [{ label: 'Open the customer', to: '/workspace/customers/' + customerId }];
  const answer = (summary: string, rationale = ''): FormReply => ({ inference: say(summary, rationale), openTools });
  if (story.notChecked.some(name => ['Warranty', 'Equipment', 'Sites'].includes(name))) return answer('I couldn’t check the warranty records just now.', 'Nothing has changed. Ask me again in a moment.');
  if (!story.cover) return answer('I can’t see warranty records here.', 'Warranty is off for this business, or your role doesn’t include equipment.');
  if (!story.cover.length) return answer('I have no equipment recorded for ' + story.customer + '.', 'Without the equipment I can’t tell whether it is covered.');
  const text = (row: Cover) => row.until ? 'under warranty ' + row.until : row.ended ? 'warranty ended on ' + row.ended : 'no warranty saved';
  const [first] = story.cover, covered = story.cover.filter(row => row.until).length;
  const summary = story.cover.length === 1 ? first.until ? 'Yes, ' + first.until + '.' : first.ended ? 'No. It ended on ' + first.ended + '.' : 'No warranty is saved for this equipment.'
    : covered === story.cover.length ? 'Yes, all ' + covered + ' units are.' : covered ? covered + ' of ' + story.cover.length + ' units are.' : 'No current warranty is saved.';
  return answer(summary, story.cover.slice(0, 8).map(row => '- ' + row.unit + ': ' + text(row)).join('\n') + (story.cover.some(row => !row.until && !row.ended) ? '\n\nIf you have the warranty card, add it in Warranty.' : ''));
}

/** A customer by name, or through their invoice, quote, site or a serial number. */
export async function subject(db: SupabaseClient, tenant: Caller, about: string): Promise<{ id: string; name: string } | { many: Person[] } | null> {
  const org = tenant.organizationId, may = (permission: string) => tenant.permissions.includes(permission);
  if (!may('customer.read')) return null;
  const owner = async (id: string | null | undefined) => id ? (await rows<{ id: string; name: string }>(db.from('customers').select('id,name').eq('organization_id', org).eq('id', id).limit(1)))[0] ?? null : null;
  const document = /^(?:(?:invoice|quote) )?((inv|q)-\d{1,10})$/i.exec(about);
  if (document) {
    if (!may('sales.read')) return null;
    const invoice = document[2].toLowerCase() === 'inv';
    const [found] = await rows<{ customer_id: string | null }>(db.from(invoice ? 'invoices' : 'quotes').select('customer_id').eq('organization_id', org).eq(invoice ? 'invoice_number' : 'quote_number', document[1].toUpperCase()).limit(1));
    return owner(found?.customer_id);
  }
  const people = await customersLike(db, tenant, about);
  if (people.length) return people.length === 1 ? people[0] : { many: people };
  const text = about.replace(/^(?:the )?(?:serial(?: number)?|unit|site|equipment)\s+/i, '').replace(/[%_\\]/g, '').trim();
  if (!text) return null;
  if (may('asset.read')) {
    const [asset, second] = await rows<{ customer_id: string | null; site_id: string | null }>(db.from('assets').select('customer_id,site_id').eq('organization_id', org).ilike('serial_number', text).limit(2));
    if (asset && !second) return await owner(asset.customer_id) ?? (asset.site_id ? owner((await rows<{ customer_id: string | null }>(db.from('sites').select('customer_id').eq('organization_id', org).eq('id', asset.site_id).limit(1)))[0]?.customer_id) : null);
  }
  const places = may('site.read') ? await rows<{ customer_id: string | null }>(db.from('sites').select('customer_id').eq('organization_id', org).ilike('name', text).limit(2)) : [];
  return places.length === 1 ? owner(places[0].customer_id) : null;
}

const WHOLE_RULE = 'This is the whole business as it is now, read from its own records for this question. workAreas and tools are the only ones turned on: never offer or describe one that is not listed as if it were in use. ' +
  'If a tool with a problem could hold part of the answer, say what may be missing. A working tool with nothing new is not a fault. Offer only what whatYouDoWithIt says. ' +
  'waitingNow is what Home shows this person. customerRecord follows one customer through every work area; use it to connect a problem in one area with its effect in another, and give its next steps in that order. ' +
  'If something is NOT_CHECKED, listed in notChecked or simply absent, say you do not have it. Never fill a gap with a likely answer.';
/** What Ellie knows before she answers anything in her own words. */
export async function loadWholeBusiness(db: SupabaseClient, tenant: Caller, question: string, previous = '', now = new Date()) {
  const unchecked = { status: 'NOT_CHECKED' as const };
  const [setUp, waiting, record] = await Promise.all([
    workspaceSetUp(db, tenant).catch(() => null),
    listNativeResponsibilities(db, tenant).then(async ({ items, more }) => ({ items: (await whoseItems(db, tenant, items)).map(item => ({ workArea: item.capabilityLabel, title: item.title, nextStep: item.nextStep, dueAt: item.dueAt ?? null })), moreIn: more.map(item => item.label) })).catch(() => unchecked),
    !tenant.permissions.includes('customer.read') ? null : customersNamed(db, tenant, question, previous).then(async found => found.length === 1
      ? await customerStory(db, tenant, found[0], now).then(story => ({ ...story, next: story.next.map(item => item.text) })) : null).catch(() => unchecked),
  ]);
  return { rule: WHOLE_RULE, workAreas: setUp ? setUp.areas.map(item => item.canOpen ? item.name : item.name + ' (this person cannot open it)') : unchecked, tools: !setUp ? unchecked : setUp.tools?.filter(tool => tool.state !== 'OFF').map(tool => ({ name: tool.name, working: tool.state === 'WORKING', testOnly: tool.testOnly, worksWith: tool.worksWith, whatYouDoWithIt: usesOf(tenant, tool),
    ...(isDown(tool) ? { problem: downLine(tool, now) } : tool.state === 'NOT_FINISHED' ? { problem: 'It was never finished connecting.' } : {}) })) ?? 'This person cannot see connected tools.', waitingNow: waiting, ...(record ? { customerRecord: record } : {}) };
}
