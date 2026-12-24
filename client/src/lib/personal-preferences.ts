export type PersonalPreferences = { timeZone: string; hourCycle: 'h12' | 'h23' };
export function defaultPersonalPreferences(): PersonalPreferences {
  return { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', hourCycle: 'h23' };
}
export function readPersonalPreferences(metadata: unknown): PersonalPreferences {
  const fallback = defaultPersonalPreferences();
  const raw = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>).enerlectra_preferences : null;
  if (!raw || typeof raw !== 'object') return fallback;
  const value = raw as Record<string, unknown>;
  let timeZone = fallback.timeZone;
  if (typeof value.timeZone === 'string') {
    try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }); timeZone = value.timeZone; } catch { /* use local zone */ }
  }
  return { timeZone, hourCycle: value.hourCycle === 'h12' ? 'h12' : 'h23' };
}
export function formatUserDateTime(value: string | Date | null | undefined, preferences: PersonalPreferences): string {
  if (!value) return 'Not available';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not available';
  try {
    return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: preferences.timeZone, hourCycle: preferences.hourCycle }).format(date);
  } catch {
    return date.toLocaleString();
  }
}
