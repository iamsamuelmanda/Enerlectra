/** "Monday 4 January, 09:00 to 11:00", on the business's own clock, as Ellie says it. */
const zone = 'Africa/Lusaka';
export function formatVisitTime(start: string, end?: string | null) {
  const clock = (at: string) => new Date(at).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
  if (!Number.isFinite(Date.parse(start))) return '';
  return new Date(start).toLocaleDateString('en-GB', { timeZone: zone, weekday: 'long', day: 'numeric', month: 'long' }).replace(',', '') + ', ' + clock(start) + (end ? ' to ' + clock(end) : '');
}
