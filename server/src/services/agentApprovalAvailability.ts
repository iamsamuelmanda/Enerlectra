type Approval = {
  status: string;
  requested_by_actor_id: string | null;
  expires_at: string | null;
  agent_run_id: string;
  agent_step_id: string | null;
  action_id: string | null;
  consequence_class: string;
};
type Run = { agent_key: string; status: string; requested_by_actor_id: string | null };
type Step = { agent_run_id: string; status: string };
type Action = { status: string; requested_by_actor_id: string | null; consequence_class: string };

// Read-only projection for the signed-in actor. The decision RPC remains authoritative.
export function canApproveEllieRequest(
  actorId: string, approval: Approval, run?: Run, step?: Step, action?: Action, now = Date.now(),
): boolean {
  if (!actorId || approval.status !== 'PENDING'
    || approval.requested_by_actor_id === actorId
    || (approval.expires_at !== null && !(Date.parse(approval.expires_at) > now))
    || run?.agent_key !== 'ellie' || run.status !== 'WAITING_APPROVAL'
    || run.requested_by_actor_id === actorId) return false;
  if (approval.agent_step_id && (step?.status !== 'WAITING_APPROVAL' || step.agent_run_id !== approval.agent_run_id)) return false;
  if (approval.action_id && (action?.status !== 'PROPOSED' || action.requested_by_actor_id === actorId
    || action.consequence_class !== approval.consequence_class)) return false;
  return true;
}
