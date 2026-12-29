type Known = { id: string; name: string; email?: string | null; phone?: string | null };

/** The email address or phone number a message came from, without the system's own prefix. */
export const contactAddress = (externalId: string) => externalId.replace(/^email:/i, '').replace(/^wa:\+?/i, '+');
const digits = (value: string) => value.replace(/\D/g, '');

/**
 * The one saved customer who already has this exact email address or phone number. A person still confirms it,
 * and a shared address (two customers with the same one) suggests nobody.
 */
export function customerForContact<T extends Known>(externalId: string, customers: readonly T[]): T | undefined {
  const address = contactAddress(externalId).trim().toLowerCase();
  const matches = customers.filter(customer => address.includes('@')
    ? customer.email?.trim().toLowerCase() === address
    : digits(address).length >= 9 && digits(customer.phone ?? '').slice(-9) === digits(address).slice(-9));
  return matches.length === 1 ? matches[0] : undefined;
}
