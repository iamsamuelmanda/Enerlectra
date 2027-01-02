import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * A repair touches three records that are kept apart: the visit, the stock it used and the fault it
 * fixed. These readers say what is still open between them. They never change a record: the person
 * finishes each handoff in Stock or Monitoring.
 */
type Material = { description: string; quantity: number; reference: string | null; typed: string | null };
type Product = { id: string; name: string; sku: string; tracks_serials: boolean };
type VisitRow = { id: string; title: string | null; asset_id: string | null; site_id: string | null; updated_at: string;
  completion_report_id: string | null; latest_completion_report_id: string | null };

export type VisitPart = { productId: string; productName: string; tracksSerials: boolean; quantity: number; serialNumber: string | null };
export type VisitParts = { visitId: string; title: string; finishedAt: string; assetId: string | null; siteId: string | null;
  supportCaseId: string | null; warrantyClaimId: string | null; parts: VisitPart[] };

const RECENT_DAYS = 30;
const CHUNK = 100;
type Reply<T> = { data: T[] | null; error: unknown };

/** Long id lists are split so one busy business cannot build a request the database refuses. */
export async function readIn<T>(ids: readonly string[], read: (part: string[]) => PromiseLike<unknown>): Promise<T[]> {
  const rows: T[] = [];
  const unique = [...new Set(ids)];
  for (let start = 0; start < unique.length; start += CHUNK) {
    const { data, error } = await read(unique.slice(start, start + CHUNK)) as Reply<T>;
    if (error) throw error;
    rows.push(...(data ?? []));
  }
  return rows;
}

const clean = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
function materialsOf(body: unknown): Material[] {
  const report = body as { materialsDisposition?: unknown; materials?: unknown } | null;
  if (report?.materialsDisposition !== 'RECORDED' || !Array.isArray(report.materials)) return [];
  return report.materials.flatMap((item: any) => clean(item?.description) && Number(item?.quantity) > 0
    ? [{ description: clean(item.description), quantity: Number(item.quantity), reference: clean(item.reference) || null, typed: typeof item.reference === 'string' ? item.reference.trim() || null : null }] : []);
}

/** Only a part this business keeps in stock counts. Something bought on the way is left alone. */
function productFor(material: Material, products: Product[], unitProduct: Map<string, string>): Product | undefined {
  const bySerial = material.reference ? unitProduct.get(material.reference) : undefined;
  return products.find(product => product.id === bySerial)
    ?? products.find(product => material.description === clean(product.name) || material.description === clean(product.sku)
      || (material.reference !== null && material.reference === clean(product.sku)));
}

/** Finished visits whose report names stock parts that nobody has taken out of stock yet. */
export async function visitPartsStillInStock(db: SupabaseClient, organizationId: string, options: { visitId?: string; now?: Date } = {}): Promise<VisitParts[]> {
  const since = new Date((options.now ?? new Date()).getTime() - RECENT_DAYS * 86_400_000).toISOString();
  let query = db.from('field_service_orders').select('id,title,asset_id,site_id,updated_at,completion_report_id,latest_completion_report_id')
    .eq('organization_id', organizationId).eq('status', 'COMPLETED');
  query = options.visitId ? query.eq('id', options.visitId) : query.gte('updated_at', since);
  const visits = await query.order('updated_at', { ascending: false }).order('id').limit(CHUNK);
  if (visits.error) throw visits.error;
  const rows = (visits.data ?? []) as VisitRow[];
  const reportOf = (visit: VisitRow) => visit.latest_completion_report_id ?? visit.completion_report_id;
  const reportIds = rows.map(reportOf).filter((id): id is string => Boolean(id));
  if (!reportIds.length) return [];
  const reports = await readIn<{ id: string; body: unknown }>(reportIds, part => db.from('field_service_completion_reports')
    .select('id,body').eq('organization_id', organizationId).in('id', part));
  const materials = new Map(reports.map(report => [report.id, materialsOf(report.body)]));
  const used = rows.filter(visit => (materials.get(reportOf(visit) ?? '') ?? []).length);
  if (!used.length) return [];

  const links = await readIn<{ field_service_order_id: string; source_capability: string; source_record_id: string }>(used.map(visit => visit.id),
    part => db.from('service_case_field_visits').select('field_service_order_id,source_capability,source_record_id')
      .eq('organization_id', organizationId).in('field_service_order_id', part));
  const catalogue = await db.from('stock_products').select('id,name,sku,tracks_serials').eq('organization_id', organizationId).order('id').limit(1000);
  if (catalogue.error) throw catalogue.error;
  const products = (catalogue.data ?? []) as Product[];
  const typed = used.flatMap(visit => (materials.get(reportOf(visit)!) ?? []).flatMap(item => item.typed ? [item.typed, item.typed.toUpperCase()] : []));
  const units = await readIn<{ product_id: string; serial_number: string }>(typed, part => db.from('stock_units')
    .select('product_id,serial_number').eq('organization_id', organizationId).in('serial_number', part));
  const unitProduct = new Map(units.map(unit => [clean(unit.serial_number), unit.product_id]));

  const wanted = used.map(visit => {
    const mine = links.filter(link => link.field_service_order_id === visit.id);
    const source = (capability: string) => mine.find(link => link.source_capability === capability)?.source_record_id ?? null;
    const parts = new Map<string, VisitPart & { serials: string[] }>();
    for (const material of materials.get(reportOf(visit)!) ?? []) {
      const product = productFor(material, products, unitProduct);
      if (!product) continue;
      const known = parts.get(product.id);
      const serials = [...(known?.serials ?? []), ...(product.tracks_serials && material.reference && material.reference !== clean(product.sku) ? [material.reference] : [])];
      parts.set(product.id, { productId: product.id, productName: product.name, tracksSerials: product.tracks_serials,
        quantity: (known?.quantity ?? 0) + material.quantity, serialNumber: null, serials });
    }
    return { visit, parts, supportCaseId: source('CUSTOMER_SUPPORT'), warrantyClaimId: source('WARRANTY') };
  }).filter(item => item.parts.size);
  if (!wanted.length) return [];

  const issued = await readIn<{ product_id: string; quantity: number; reference_id: string | null; serial_numbers: string[] | null }>(
    wanted.flatMap(item => [...item.parts.keys()]), part => db.from('stock_movements').select('product_id,quantity,reference_id,serial_numbers')
      .eq('organization_id', organizationId).eq('movement_type', 'ISSUE').in('product_id', part)
      .order('created_at', { ascending: false }).limit(1000));
  return wanted.flatMap(({ visit, parts, supportCaseId, warrantyClaimId }) => {
    const references = new Set([visit.id, supportCaseId, warrantyClaimId].filter(Boolean));
    const left = [...parts.values()].flatMap(({ serials, ...part }) => {
      const taken = issued.filter(move => move.product_id === part.productId
        && ((move.reference_id && references.has(move.reference_id)) || (move.serial_numbers ?? []).some(serial => serials.includes(clean(serial)))));
      const quantity = Number((part.quantity - taken.reduce((sum, move) => sum + Number(move.quantity), 0)).toFixed(3));
      if (quantity <= 0) return [];
      const out = new Set(taken.flatMap(move => move.serial_numbers ?? []).map(clean));
      const serial = serials.find(value => !out.has(value));
      const saved = units.find(unit => clean(unit.serial_number) === serial)?.serial_number;
      return [{ ...part, quantity, serialNumber: saved ?? serial?.toUpperCase() ?? null }];
    });
    return left.length ? [{ visitId: visit.id, title: visit.title?.trim() || 'Site visit', finishedAt: visit.updated_at,
      assetId: visit.asset_id, siteId: visit.site_id, supportCaseId, warrantyClaimId, parts: left }] : [];
  });
}

export type FinishedRepair = { source: 'CUSTOMER_SUPPORT' | 'WARRANTY'; recordId: string; outcome: string | null; visitId: string | null };

type LinkedAlert = { id: string; caseId?: unknown; warrantyClaimId?: unknown };
/** The faults whose linked case or claim is finished, so all that is left is to say what fixed them. */
export async function finishedRepairs(db: SupabaseClient, organizationId: string, alerts: ReadonlyArray<LinkedAlert>): Promise<Map<string, FinishedRepair>> {
  return (await linkedRepairs(db, organizationId, alerts)).finished;
}

/** A case closed after a visit that failed is not a repair. Those faults are kept apart, so nobody is told they are fixed. */
export async function linkedRepairs(db: SupabaseClient, organizationId: string, alerts: ReadonlyArray<LinkedAlert>): Promise<{ finished: Map<string, FinishedRepair>; visitFailed: Set<string> }> {
  const found = new Map<string, FinishedRepair>(), visitFailed = new Set<string>();
  const sources = [['CUSTOMER_SUPPORT', 'customer_support_cases', 'caseId'], ['WARRANTY', 'warranty_claims', 'warrantyClaimId']] as const;
  for (const [source, table, key] of sources) {
    const linked = alerts.filter(alert => typeof alert[key] === 'string' && !found.has(alert.id));
    if (!linked.length) continue;
    const records = await readIn<{ id: string; status: string; outcome: string | null; latestServiceVisit?: { status?: string; outcome?: string; visitId?: string } | null }>(
      linked.map(alert => String(alert[key])), part => db.from(table).select('id,status,outcome,latestServiceVisit:details->latestServiceVisit')
        .eq('organization_id', organizationId).in('id', part).in('status', ['RESOLVED', 'CLOSED']));
    for (const alert of linked) {
      const record = records.find(row => row.id === alert[key]);
      if (!record) continue;
      if (record.latestServiceVisit?.status === 'FAILED') { visitFailed.add(alert.id); continue; }
      visitFailed.delete(alert.id);
      const visit = record.latestServiceVisit?.status === 'COMPLETED' ? record.latestServiceVisit : null;
      found.set(alert.id, { source, recordId: record.id, outcome: visit?.outcome?.trim() || record.outcome?.trim() || null, visitId: visit?.visitId ?? null });
    }
  }
  return { finished: found, visitFailed };
}
