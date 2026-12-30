type Named = { id: string; name: string };
type Equipment = { id: string; asset_type?: string | null; manufacturer?: string | null; model?: string | null; serial_number?: string | null };

// Shown elsewhere on the same record, or only meaningful to the system.
const hidden = new Set(['id', 'title', 'status', 'evidence', 'obligations', 'recurrence', 'created_at', 'updated_at', 'resolved_at']);
const isId = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const words = (key: string) => { const text = key.replaceAll('_', ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };

function readable(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value !== 'string' || !value.trim() || isId(value)) return '';
  if (/^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))) return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))) return new Date(value + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return /^[A-Z][A-Z_]{4,}$/.test(value) ? words(value) : value;
}

/** What a saved record says, in names and plain words. Ids and stored data structures are never printed. */
export function recordDetailRows(row: Record<string, unknown>, known: { customers: Named[]; sites: Named[]; assets: Equipment[]; people: { id: string; name: string }[]; ownerLabel: string; dueLabel: string; dateOnly?: boolean }): [string, string][] {
  const rows: [string, string][] = [];
  const add = (label: string, value: string) => { if (value) rows.push([label, value]); };
  const named = (label: string, id: unknown, name: string | undefined) => { if (typeof id === 'string' && id) add(label, name || 'Name unavailable'); };
  const equipment = known.assets.find(item => item.id === row.asset_id);
  named('Customer', row.customer_id, known.customers.find(item => item.id === row.customer_id)?.name);
  named('Site', row.site_id, known.sites.find(item => item.id === row.site_id)?.name);
  named('Equipment', row.asset_id, equipment && [equipment.asset_type, equipment.manufacturer, equipment.model, equipment.serial_number].filter(Boolean).join(' · '));
  named(known.ownerLabel, row.owner_id, known.people.find(item => item.id === row.owner_id)?.name);
  if (typeof row.due_at === 'string') add(known.dueLabel, known.dateOnly && Number.isFinite(Date.parse(row.due_at)) ? new Date(row.due_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : readable(row.due_at));
  const details = row.details && typeof row.details === 'object' && !Array.isArray(row.details) ? row.details as Record<string, unknown> : {};
  add('Notes', readable(details.description));
  for (const [key, value] of Object.entries(row)) {
    if (hidden.has(key) || key === 'due_at' || key.endsWith('_id') || key === 'created_by' || key === 'assigned_to') continue;
    add(words(key), readable(value));
  }
  return rows;
}

export default function RecordDetails(props: { row: Record<string, unknown> } & Parameters<typeof recordDetailRows>[1]) {
  const rows = recordDetailRows(props.row, props);
  return rows.length ? <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : <p className="muted">No other details saved yet.</p>;
}
