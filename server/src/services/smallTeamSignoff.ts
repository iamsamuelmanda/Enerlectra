/** small_team_signoff policy: which independent sign-offs owners and managers may give themselves. */
const AREAS = ['commissioning', 'stock_count'];
export function isValidSmallTeamSignoffPolicy(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return typeof (value as { commissioning?: unknown }).commissioning === 'boolean'
    && entries.every(([key, flag]) => AREAS.includes(key) && typeof flag === 'boolean');
}
