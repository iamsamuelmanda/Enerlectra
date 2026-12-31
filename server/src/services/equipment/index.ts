import type { EquipmentAdapters } from './checker.js';
import { deyeAdapter } from './deye.js';
import { solarmanAdapter } from './solarman.js';
import { victronAdapter } from './victron.js';

/** Adding a maker is one adapter and one line here. Nothing after this line knows which maker it is. */
export const EQUIPMENT_ADAPTERS: EquipmentAdapters = Object.freeze({ [victronAdapter.providerKey]: victronAdapter, [deyeAdapter.providerKey]: deyeAdapter,
  [solarmanAdapter.providerKey]: solarmanAdapter });

/** Off until a real account has been proven. A preview workspace can use it first. */
export function equipmentConnectionsEnabled(organizationId?: string | null): boolean {
  if (process.env.EQUIPMENT_CONNECTIONS_ENABLED === 'true') return true;
  const preview = process.env.EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID?.trim();
  return Boolean(preview && organizationId && preview === organizationId);
}
export const equipmentCheckerEnabled = () => process.env.EQUIPMENT_CONNECTIONS_ENABLED === 'true' || Boolean(process.env.EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID?.trim());
