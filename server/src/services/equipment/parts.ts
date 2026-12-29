import type { SupabaseClient } from '@supabase/supabase-js';

export type PossiblePart = { name: string; reason: string; inStock: number | null; unit: string | null };
const key = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

/** Rank what is known; nothing here comes from a guess about what a fault code means. */
export function rankParts(input: {
  used: Array<{ visitId: string; description: string }>;
  stock: Array<{ name: string; unit: string; quantity: number }>;
  model: string | null;
}): PossiblePart[] {
  const visits = new Map<string, { name: string; visits: Set<string> }>();
  for (const item of input.used) {
    const name = item.description.trim();
    if (!name) continue;
    const entry = visits.get(key(name)) ?? { name, visits: new Set<string>() };
    entry.visits.add(item.visitId);
    visits.set(key(name), entry);
  }
  const held = new Map(input.stock.map(item => [key(item.name), item]));
  const before = [...visits.entries()].sort((a, b) => b[1].visits.size - a[1].visits.size || a[1].name.localeCompare(b[1].name)).map(([id, entry]): PossiblePart => {
    const stock = held.get(id), times = entry.visits.size;
    return { name: entry.name, reason: 'Used on ' + (times === 1 ? '1 earlier visit' : times + ' earlier visits') + ' to this model', inStock: stock ? stock.quantity : null, unit: stock?.unit ?? null };
  });
  const model = input.model ? key(input.model) : '';
  const forModel = model.length < 3 ? [] : input.stock.filter(item => key(item.name).includes(model) && !visits.has(key(item.name)))
    .map((item): PossiblePart => ({ name: item.name, reason: 'In your stock list for this model', inStock: item.quantity, unit: item.unit }));
  return [...before, ...forModel].slice(0, 5);
}

export async function possibleParts(db: SupabaseClient, input: { organizationId: string; assetId: string; manufacturer: string | null; model: string | null; canVisits: boolean; canStock: boolean }): Promise<PossiblePart[]> {
  const org = input.organizationId;
  // A suggestion must never stop the equipment record from opening.
  try {
    const used: Array<{ visitId: string; description: string }> = [];
    if (input.canVisits) {
      let units = [input.assetId];
      if (input.model && input.manufacturer) {
        const same = await db.from('assets').select('id').eq('organization_id', org).eq('manufacturer', input.manufacturer).eq('model', input.model).limit(100);
        if (same.error) throw same.error;
        units = [...new Set([input.assetId, ...(same.data ?? []).map((row: any) => row.id)])];
      }
      const visits = await db.from('field_service_orders').select('id,completion_report_id').eq('organization_id', org).in('asset_id', units)
        .eq('status', 'COMPLETED').not('completion_report_id', 'is', null).order('updated_at', { ascending: false }).limit(50);
      if (visits.error) throw visits.error;
      const reportIds = (visits.data ?? []).map((row: any) => row.completion_report_id);
      if (reportIds.length) {
        const reports = await db.from('field_service_completion_reports').select('field_service_order_id,body').eq('organization_id', org).in('id', reportIds);
        if (reports.error) throw reports.error;
        for (const report of reports.data ?? []) for (const item of Array.isArray((report as any).body?.materials) ? (report as any).body.materials : [])
          if (typeof item?.description === 'string') used.push({ visitId: (report as any).field_service_order_id, description: item.description.slice(0, 200) });
      }
    }
    let stock: Array<{ name: string; unit: string; quantity: number }> = [];
    if (input.canStock && (used.length || input.model)) {
      const products = await db.from('stock_products').select('name,unit,stock_levels(quantity)').eq('organization_id', org).eq('status', 'ACTIVE').limit(1000);
      if (products.error) throw products.error;
      stock = (products.data ?? []).map((row: any) => ({ name: row.name, unit: row.unit, quantity: (row.stock_levels ?? []).reduce((sum: number, level: any) => sum + Number(level.quantity || 0), 0) }));
    }
    return rankParts({ used, stock, model: input.model });
  } catch { return []; }
}
