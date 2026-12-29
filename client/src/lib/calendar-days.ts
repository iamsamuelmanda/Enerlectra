const two = (value: number) => String(value).padStart(2, '0');
export const dayKey = (date: Date) => date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate());
export const dayFrom = (key: string) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
/** The value a date-and-time field takes, in this person's own time. */
export const localInput = (value: string | Date) => { const date = new Date(value); return dayKey(date) + 'T' + two(date.getHours()) + ':' + two(date.getMinutes()); };
/** Moving the start of a visit moves its end too, so it keeps its length and never ends before it starts. */
export function endAfterMove(oldStart: string, newStart: string, end: string): string {
  const [from, to, until] = [oldStart, newStart, end].map(Date.parse);
  return [from, to, until].some(Number.isNaN) || until <= from ? end : localInput(new Date(until + to - from));
}
/** Six Monday-first weeks at most, always covering the whole month. */
export function monthDays(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7, length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return Array.from({ length: Math.ceil((lead + length) / 7) * 7 }, (_, index) => new Date(first.getFullYear(), first.getMonth(), 1 - lead + index));
}
/** Whether something touches this day. An event that ends at midnight doesn't spill into the next day. */
export function onDay(item: { start: string; end: string; allDay: boolean }, key: string): boolean {
  if (item.allDay) return item.start <= key && key <= item.end;
  const start = dayKey(new Date(item.start)), end = dayKey(new Date(Math.max(Date.parse(item.start), Date.parse(item.end) - 1)));
  return start <= key && key <= end;
}
/** 2026-12-29 as people write it: 29 Dec 2026. */
export const plainDay = (key: string) => /^\d{4}-\d{2}-\d{2}/.test(key) ? dayFrom(key.slice(0, 10)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : key;
/** 5 Jan 2027, 14:30 */
export const plainTime = (value: string | number | Date) => new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const plainMoney = (value: number) => value.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
