import type { SupabaseClient } from '@supabase/supabase-js';
import { fieldVisitAssigneeScope } from './fieldVisitAccess.js';
import { readIn } from './repairHandoffs.js';
import { heldQuantities } from './soldGoods.js';

/**
 * The road from a sale to working equipment: fit it, check it is safe, sign it off, keep it serviced.
 * Each stage belongs to the person it was given to. Until someone has it, everyone who can do it sees it.
 */
type Context = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
type Area = 'INSTALLATION' | 'COMMISSIONING' | 'MAINTENANCE';
export type ProjectItem = { id: string; shared: boolean; rank: 0 | 1; capability: Area; capabilityLabel: string; title: string; nextStep: string; updatedAt: string; dueAt: string | null; href: string };
type Row = { id: string; title: string | null; status: string; owner_id: string | null; updated_at: string; due_at: string | null };

const PER_KIND = 4, SCAN = 50, DAY = 86_400_000;
const labels: Record<Area, string> = { INSTALLATION: 'Installations', COMMISSIONING: 'Commissioning', MAINTENANCE: 'Maintenance' };
const checkStep: Readonly<Record<string, string>> = {
  OPEN: 'Start the safety checks.',
  IN_PROGRESS: 'Finish the safety checks and record the results.',
  FAILED: 'A safety check failed. Fix the problem, then test again.',
  REQUIRES_RETEST: 'Test again and record the result.',
};

export async function listProjectResponsibilities(db: SupabaseClient, context: Context, now = new Date()) {
  const org = context.organizationId, may = (permission: string) => context.permissions.includes(permission);
  const on = (area: string) => context.operatingContext.capabilities.includes(area);
  if (!may('site.read')) return [];
  // A technician only sees what was given to them, as with site visits.
  const limited = fieldVisitAssigneeScope(context) !== null;
  const mine = (row: { owner_id: string | null }) => row.owner_id === context.actorId || (row.owner_id === null && !limited);
  const rowsOf = async <T>(query: PromiseLike<unknown>): Promise<T[]> => {
    const { data, error } = await query as { data: T[] | null; error: unknown };
    if (error) throw error;
    return data ?? [];
  };
  const item = (area: Area, row: Row, nextStep: string, rank: 0 | 1, href?: string): ProjectItem => ({ id: row.id, shared: row.owner_id === null, rank, capability: area,
    capabilityLabel: labels[area], title: row.title?.trim() || labels[area], nextStep, updatedAt: row.updated_at, dueAt: row.due_at ?? null,
    href: href ?? '/workspace/capabilities/' + area + '?recordId=' + encodeURIComponent(row.id) });
  const late = (row: Row): 0 | 1 => row.due_at && Date.parse(row.due_at) < now.getTime() ? 0 : 1;

  async function installations() {
    const rows = (await rowsOf<Row & { steps?: unknown }>(db.from('installation_orders').select('id,title,status,owner_id,updated_at,due_at,steps:details->steps')
      .eq('organization_id', org).in('status', ['OPEN', 'PLANNED', 'SCHEDULED', 'IN_PROGRESS', 'ON_HOLD']).order('updated_at', { ascending: false }).order('id').limit(SCAN))).filter(mine).slice(0, PER_KIND);
    if (!rows.length) return [];
    const ids = rows.map(row => row.id);
    // Equipment sold on a quote and still to be fitted by this installation.
    const waiting = new Map<string, 'READY' | 'SHORT'>(), fitted = new Set<string>();
    if (on('STOCK') && may('stock.read') && may('sales.read')) {
      const [plans, done] = await Promise.all([
        rowsOf<{ installation_id: string; quote_id: string }>(db.from('native_quote_installation_handoffs').select('installation_id,quote_id').eq('organization_id', org).in('installation_id', ids)),
        rowsOf<{ installation_id: string }>(db.from('quote_installation_deliveries').select('installation_id').eq('organization_id', org).in('installation_id', ids)),
      ]);
      for (const row of done) fitted.add(row.installation_id);
      const open = plans.filter(plan => !fitted.has(plan.installation_id));
      const lines = (await readIn<{ document_id: string; product_id: string | null; quantity: number }>(open.map(plan => plan.quote_id), part => db.from('sales_document_lines')
        .select('document_id,product_id,quantity').eq('organization_id', org).eq('document_kind', 'QUOTE').in('document_id', part).limit(1000))).filter(line => line.product_id);
      const held = await heldQuantities(db, org, lines.map(line => line.product_id!));
      for (const plan of open) {
        const needed = new Map<string, number>();
        for (const line of lines.filter(entry => entry.document_id === plan.quote_id)) needed.set(line.product_id!, (needed.get(line.product_id!) ?? 0) + Number(line.quantity));
        if (needed.size) waiting.set(plan.installation_id, [...needed].every(([product, quantity]) => (held.get(product) ?? 0) >= quantity) ? 'READY' : 'SHORT');
      }
    }
    return rows.map(row => {
      const steps = Array.isArray(row.steps) ? row.steps as Array<{ status?: unknown }> : [];
      const step = row.status === 'ON_HOLD' ? 'This is on hold. Resume it when the problem is sorted out.'
        : waiting.get(row.id) === 'SHORT' ? 'Not all the equipment is in stock yet. Agree a date once it arrives.'
          : waiting.get(row.id) === 'READY' ? 'The equipment is in stock. Fit it and record the serial numbers.'
            : row.status === 'IN_PROGRESS' ? steps.length && steps.every(entry => entry?.status === 'COMPLETED') ? 'Every step is done. Record the handover.' : 'Finish the installation steps, then record the handover.'
              : fitted.has(row.id) ? 'The equipment is fitted. Finish the installation steps and record the handover.'
                : row.status === 'OPEN' ? 'Plan the installation and agree a date.' : 'Start the installation when the team is on site.';
      return item('INSTALLATION', row, step, waiting.get(row.id) === 'READY' ? 0 : late(row));
    });
  }

  // Handed over, but nobody has started the safety checks.
  async function unchecked() {
    const rows = (await rowsOf<Row & { site_id: string }>(db.from('installation_orders').select('id,title,status,owner_id,updated_at,due_at,site_id')
      .eq('organization_id', org).eq('status', 'INSTALLED').gte('updated_at', new Date(now.getTime() - 30 * DAY).toISOString()).order('updated_at', { ascending: false }).order('id').limit(SCAN))).filter(mine);
    if (!rows.length) return [];
    const checked = new Set((await rowsOf<{ installation_order_id: string }>(db.from('commissioning_runs').select('installation_order_id')
      .eq('organization_id', org).in('installation_order_id', rows.map(row => row.id)))).map(row => row.installation_order_id));
    return rows.filter(row => !checked.has(row.id)).slice(0, PER_KIND).map(row => item('INSTALLATION', { ...row, due_at: null }, 'Installed. Start the safety checks.', 1,
      '/workspace/capabilities/COMMISSIONING?start=1&siteId=' + encodeURIComponent(row.site_id) + '&installationOrderId=' + encodeURIComponent(row.id)));
  }

  async function checks() {
    const rows = (await rowsOf<Row>(db.from('commissioning_runs').select('id,title,status,owner_id,updated_at,due_at').eq('organization_id', org)
      .in('status', ['OPEN', 'IN_PROGRESS', 'FAILED', 'REQUIRES_RETEST', 'PASSED']).order('updated_at', { ascending: false }).order('id').limit(SCAN)));
    const passed = rows.filter(row => row.status === 'PASSED');
    // Only someone who may sign off is asked to, and not for checks they ran themselves when the business wants a second person.
    const signs = may('organization.manage') && passed.length ? passed : [];
    const own = signs.length ? new Set((await rowsOf<{ commissioning_run_id: string }>(db.from('commissioning_test_results').select('commissioning_run_id').eq('organization_id', org)
      .eq('performed_by', context.actorId).in('commissioning_run_id', signs.map(row => row.id)))).map(row => row.commissioning_run_id)) : new Set<string>();
    return [
      ...signs.slice(0, PER_KIND).map(row => item('COMMISSIONING', row, own.has(row.id)
        ? 'Every check passed. You ran them, so someone else signs off unless your Settings let you.' : 'Every check passed. Review the results and sign off.', 0)),
      ...rows.filter(row => row.status !== 'PASSED' && mine(row)).slice(0, PER_KIND).map(row => item('COMMISSIONING', row, checkStep[row.status], ['FAILED', 'REQUIRES_RETEST'].includes(row.status) ? 0 : late(row))),
    ];
  }

  // A service date that is close, or gone, and has no job yet.
  async function servicing() {
    const rows = (await rowsOf<Row & { due_at: string }>(db.from('maintenance_plans').select('id,title,status,owner_id,updated_at,due_at').eq('organization_id', org).eq('status', 'ACTIVE')
      .lte('due_at', new Date(now.getTime() + 3 * DAY).toISOString()).order('due_at').order('id').limit(SCAN))).filter(mine);
    if (!rows.length) return [];
    const booked = await rowsOf<{ maintenance_plan_id: string; scheduled_for: string }>(db.from('maintenance_work_occurrences').select('maintenance_plan_id,scheduled_for')
      .eq('organization_id', org).in('maintenance_plan_id', rows.map(row => row.id)).order('scheduled_for', { ascending: false }).limit(1000));
    const has = new Set(booked.map(row => row.maintenance_plan_id + Date.parse(row.scheduled_for)));
    return rows.filter(row => !has.has(row.id + Date.parse(row.due_at))).slice(0, PER_KIND)
      .map(row => item('MAINTENANCE', row, late(row) === 0 ? 'Servicing is overdue. Schedule the job.' : 'Servicing is due soon. Schedule the job.', late(row)));
  }

  const execute = may('work.execute');
  const found = await Promise.all([
    on('INSTALLATION') && execute ? installations() : [],
    on('INSTALLATION') && on('COMMISSIONING') && execute ? unchecked() : [],
    on('COMMISSIONING') && (execute || may('organization.manage')) ? checks() : [],
    on('MAINTENANCE') && execute && may('work.read') ? servicing() : [],
  ]);
  return (['INSTALLATION', 'COMMISSIONING', 'MAINTENANCE'] as const).map(area => ({ key: area as string, label: labels[area], href: '/workspace/capabilities/' + area,
    items: found.flat().filter(entry => entry.capability === area) })).filter(group => group.items.length);
}
