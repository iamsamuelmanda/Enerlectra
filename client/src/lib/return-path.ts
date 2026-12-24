// Configuration can be opened from an operational task. The task passes where it came from so the
// person returns there after saving. Only an operational workspace destination is accepted: never
// Settings (that would return the person to the administration environment) and never a path the
// browser's URL parser could resolve outside /workspace through dot segments or an encoded slash.
export function safeReturnPath(value: string | null | undefined): string {
  if (!value) return '';
  if (value === '/workspace') return value;
  if (!value.startsWith('/workspace/')) return '';
  if (value.includes('\\')) return '';
  if (/%(2e|2f|5c)/i.test(value)) return '';
  const segments = value.split(/[?#]/)[0].split('/').filter(Boolean);
  if (segments[0] !== 'workspace') return '';
  if (segments.includes('..') || segments.includes('.')) return '';
  // Settings is the administration environment wherever it appears in the path, including the hub
  // (/workspace/settings) and equivalent forms such as /workspace//settings.
  if (segments.includes('settings')) return '';
  return value;
}
