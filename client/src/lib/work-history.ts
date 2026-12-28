const EVENT_SENTENCES: Record<string, string> = {
  WORK_ITEM_CREATED: 'Work created',
  WORK_ITEM_ASSIGNED: 'Work assigned',
  WORK_ITEM_UNASSIGNED: 'Assignment removed',
  WORK_ITEM_STARTED: 'Work started',
  WORK_ITEM_COMPLETED: 'Work completed',
  WORK_ITEM_CANCELLED: 'Work cancelled',
  WORK_ITEM_EVIDENCE_RECORDED: 'Proof added',
};

/** 'RECONCILE_PAYMENT' → 'Reconcile payment' */
export function plainWords(value: string) {
  const words = value.replaceAll('_', ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One line of a work item's history, with the person's own reason when there is one. */
export function workHistorySentence(entry: { event_type: string; reason?: string | null }): string {
  const sentence = EVENT_SENTENCES[entry.event_type] ?? plainWords(entry.event_type.replace(/^WORK_ITEM_/, ''));
  const reason = entry.reason?.trim();
  return reason ? `${sentence}: ${reason}` : sentence;
}

/** Work made from an alert was saved with the alert's internal number in its description; people do not need it. */
export function workDescription(description?: string | null): string {
  const text = description?.replace(/ [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '').trim();
  return text || 'No additional description was recorded.';
}
