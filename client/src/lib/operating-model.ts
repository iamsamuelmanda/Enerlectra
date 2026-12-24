export type OperatingActivity = {
  id: string;
  name: string;
  services: string;
  accountableTeam: string;
  deliveryPartners: string;
  handoffs: string;
  revenueModel: string;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function legacyNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(/(?:\\n|\r?\n|,)/).map(item => item.trim()).filter(Boolean);
  return [];
}

/** Reads the structured operating model while migrating existing list-only profiles safely. */
export function normalizeOperatingActivities(value: unknown, legacyBusinessActivities: unknown = []): OperatingActivity[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item))
      .map((item, index) => ({
        id: text(item.id).trim() || `activity-${index + 1}`,
        name: text(item.name),
        services: text(item.services),
        accountableTeam: text(item.accountable_team ?? item.accountableTeam),
        deliveryPartners: text(item.delivery_partners ?? item.deliveryPartners),
        handoffs: text(item.handoffs),
        revenueModel: text(item.revenue_model ?? item.revenueModel),
      }));
  }

  return legacyNames(legacyBusinessActivities).map((name, index) => ({
    id: `legacy-activity-${index + 1}`,
    name,
    services: '',
    accountableTeam: '',
    deliveryPartners: '',
    handoffs: '',
    revenueModel: '',
  }));
}

/** Trims values and drops completely blank rows before persistence. */
export function serializeOperatingActivities(rows: OperatingActivity[]): OperatingActivity[] {
  return rows.map(row => ({
    id: row.id.trim(),
    name: row.name.trim(),
    services: row.services.trim(),
    accountableTeam: row.accountableTeam.trim(),
    deliveryPartners: row.deliveryPartners.trim(),
    handoffs: row.handoffs.trim(),
    revenueModel: row.revenueModel.trim(),
  })).filter(row => Object.entries(row).some(([key, value]) => key !== 'id' && value.length > 0));
}

/** Maintains the legacy business_activities projection for existing runtime consumers. */
export function legacyBusinessActivityNames(rows: OperatingActivity[]): string[] {
  return serializeOperatingActivities(rows).map(row => row.name).filter(Boolean);
}
