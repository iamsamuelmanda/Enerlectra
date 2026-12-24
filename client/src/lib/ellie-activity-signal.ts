export type SignalApproval = { status: string; canApprove?: boolean; expiresAt: string | null };
export type SignalSituation = { id: string; severity: string; status: string };
export type SignalNotification = {
  notification_type: string;
  notificationSource: string;
  deliveryStatus: string;
  readAt: string | null;
  active?: boolean;
};

export type EllieSignal =
  | { kind: 'checking' }
  | { kind: 'approval'; href: string }
  | { kind: 'urgent'; href: string }
  | { kind: 'verified'; href: string };

function isAvailableApproval(item: SignalApproval, now: number): boolean {
  return item.status === 'PENDING' && item.canApprove === true
    && (item.expiresAt === null || Date.parse(item.expiresAt) > now);
}

export function selectEllieSignal(input: {
  checking: boolean;
  approvals: readonly SignalApproval[];
  situations: readonly SignalSituation[];
  notifications: readonly SignalNotification[];
}, now = Date.now()): EllieSignal | null {
  if (input.checking) return { kind: 'checking' };
  const critical = input.situations.find(item => item.severity === 'CRITICAL'
    && ['OPEN', 'INVESTIGATING'].includes(item.status)
    && /^[0-9a-f-]{36}$/i.test(item.id));
  if (critical) return { kind: 'urgent', href: '/workspace/situation/' + encodeURIComponent(critical.id) };
  if (input.approvals.some(item => isAvailableApproval(item, now))) {
    return { kind: 'approval', href: '/workspace/settings/approvals' };
  }
  if (input.notifications.some(item => item.notification_type === 'VERIFIED_OPERATIONAL_OUTCOME'
    && item.notificationSource === 'verified_outcome' && item.deliveryStatus === 'AVAILABLE_IN_APP'
    && item.active !== false && item.readAt === null)) {
    return { kind: 'verified', href: '/workspace/notifications' };
  }
  return null;
}
