type SearchOperation = { key: string; kind: string; enabled: boolean; authorized: boolean };
type AliasCopy = { title: string; detail: string };

const paymentAliases = new Set(['payment', 'payments', 'check payments']);
const equipmentAliases = new Set(['equipment', 'gear', 'systems']);
const visitAliases = new Set(['book a visit', 'site visit', 'repair', 'repairs', 'service']);
const normalize = (query: string) => query.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\?$/, '').trim();

export const isEquipmentSearchAlias = (query: string) => equipmentAliases.has(normalize(query));

// These are navigation aliases, not record or provider matches. Use only
// exact everyday phrases and only operations this workspace already offers.
export function workspaceSearchOperationAliases(query: string, operations: readonly SearchOperation[]): Map<string, AliasCopy> {
  const word = normalize(query);
  const aliases = new Map<string, AliasCopy>();
  for (const operation of operations) {
    if (operation.kind !== 'NATIVE' || !operation.enabled || !operation.authorized) continue;
    if (paymentAliases.has(word) && operation.key === 'PAYMENT_RECONCILIATION') {
      aliases.set(operation.key, { title: 'Payment reconciliation', detail: 'Check and match recorded payments' });
    } else if (paymentAliases.has(word) && operation.key === 'COLLECTIONS') {
      aliases.set(operation.key, { title: 'Payment follow-ups', detail: 'Follow up on amounts still due' });
    } else if (equipmentAliases.has(word) && operation.key === 'SITE_MANAGEMENT') {
      aliases.set(operation.key, { title: 'Sites and equipment', detail: 'Find locations on the map and manage equipment' });
    } else if (visitAliases.has(word) && operation.key === 'FIELD_SERVICE') {
      aliases.set(operation.key, { title: 'Service & repair jobs', detail: 'Book repair callouts, dispatch technicians and log reports' });
    }
  }
  return aliases;
}
