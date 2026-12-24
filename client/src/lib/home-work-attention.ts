import type { WorkCentreItem } from './operational-api';

const active = new Set(['OPEN', 'ASSIGNED', 'IN_PROGRESS']);
export const isActiveHomeWork = (item: WorkCentreItem) => active.has(item.status);

export function getHomeWorkAttention(items: readonly WorkCentreItem[], now = Date.now()) {
  return items.flatMap(item => {
    if (!isActiveHomeWork(item)) return [];
    const dueAt = item.due_at ? Date.parse(item.due_at) : Number.POSITIVE_INFINITY;
    const overdue = dueAt < now;
    const urgent = item.priority === 'URGENT';
    const high = item.priority === 'HIGH';
    const unassigned = item.assigned_actor_id === null;
    const reasons = [
      ...(urgent ? ['Urgent'] : high ? ['High priority'] : []),
      ...(overdue ? ['Overdue'] : []),
      ...(unassigned ? ['Needs an owner'] : []),
    ];
    return reasons.length ? [{
      item, reasons, dueAt: Number.isFinite(dueAt) ? dueAt : Number.POSITIVE_INFINITY,
      rank: urgent ? 0 : overdue ? 1 : high ? 2 : 3,
    }] : [];
  }).sort((a, b) => a.rank - b.rank || a.dueAt - b.dueAt);
}
