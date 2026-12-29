/** Saved notices were worded for the system. People see what happened, how much and when. */
const day = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export function overdueNotice(title: unknown, body: unknown): { title: string; body: string } {
  const saved = typeof body === 'string' ? body.match(/^Outstanding when this reminder was created: ([\d.]+) ([A-Z]{3})\. Payment was due on (\d{4}-\d{2}-\d{2})/) : null;
  return {
    title: typeof title === 'string' && title.startsWith('Payment obligation is ') ? 'A customer payment is ' + title.slice(22) : typeof title === 'string' ? title : 'A customer payment is overdue',
    body: saved ? saved[2] + ' ' + Number(saved[1]).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' was still owed when this reminder was sent. It was due on ' + day(saved[3]) + '.'
      : 'Open it to see what is still owed.',
  };
}

export function equipmentAlertNotice(title: unknown): { title: string; body: string } {
  const saved = typeof title === 'string' ? title.match(/^(CRITICAL|HIGH|MEDIUM|LOW|INFO) alert: (.+)$/s) : null;
  const urgent = saved && (saved[1] === 'CRITICAL' || saved[1] === 'HIGH');
  return { title: saved ? saved[2] : typeof title === 'string' ? title : 'Equipment alert',
    body: (urgent ? 'Urgent equipment alert. ' : 'Equipment alert. ') + 'Open it to see what happened and what to do next.' };
}
