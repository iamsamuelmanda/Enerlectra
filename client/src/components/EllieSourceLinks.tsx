import { Link } from 'react-router-dom';

export type EllieSource = {
  id: string;
  kind: 'SITUATION' | 'WORK' | 'MONITORING' | 'customer' | 'site' | 'asset' | 'payment' | 'alert' | 'activity' | 'record';
  title: string;
  status: string;
  updatedAt: string | null;
  nextStep?: string | null;
  detail?: string;
  occurredAt?: string;
  href?: string;
};

const labels = {
  SITUATION: 'Situation', WORK: 'Work item', MONITORING: 'Monitoring alert',
  record: 'Record', customer: 'Customer', site: 'Site', asset: 'Asset', payment: 'Payment check', alert: 'Monitoring alert', activity: 'Recent activity',
} as const;
const paths = {
  SITUATION: '/workspace/situation/', WORK: '/workspace/work/', MONITORING: '/workspace/capabilities/MONITORING?recordId=',
  customer: '/workspace/customers/', site: '/workspace/capabilities/SITE_MANAGEMENT?siteId=',
  asset: '/workspace/capabilities/SITE_MANAGEMENT?assetId=', payment: '/workspace/capabilities/PAYMENT_RECONCILIATION?recordId=',
  alert: '/workspace/capabilities/MONITORING?recordId=',
} as const;
const nativeRecordPath = /^\/workspace\/(?:messages\?contact|capabilities\/[A-Z_]+\?(?:recordId|quoteId|invoiceId|accountId|orderProduct|purchaseOrderId|partsVisit))=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:&(?:deliver|remind)=1)?$/i;
function sourcePath(source: EllieSource) {
  if (source.kind === 'activity' || source.kind === 'record') return nativeRecordPath.test(source.href ?? '') ? source.href : undefined;
  return Object.prototype.hasOwnProperty.call(paths, source.kind) ? paths[source.kind] + encodeURIComponent(source.id) : undefined;
}

export default function EllieSourceLinks({ sources = [], unavailable = false, heading = 'Related records' }: {
  sources?: EllieSource[]; unavailable?: boolean; heading?: string;
}) {
  if (!sources.length && !unavailable) return null;
  return <div className="ellie-source-links">
    {sources.length > 0 && <>
      <span className="home-overline">{heading}</span>
      <ul>
        {sources.map(source => {
          const date = source.occurredAt || source.updatedAt;
          const timestamp = date ? new Date(date) : null;
          const path = sourcePath(source);
          const title = source.title || labels[source.kind];
          return <li key={source.kind + ':' + source.id}>
            {path ? <Link to={path}>{title}</Link> : <strong>{title}</strong>}
            <span>{source.kind !== 'record' && labels[source.kind]}{source.status && <>{source.kind !== 'record' && ' · '}{source.status.replaceAll('_', ' ').toLowerCase()}</>}
              {timestamp && !Number.isNaN(timestamp.getTime()) && <> · {source.occurredAt ? '' : 'Updated '}<time dateTime={timestamp.toISOString()}>{timestamp.toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</time></>}
            </span>
            {source.detail && <span>{source.detail}</span>}
            {(source.kind === 'MONITORING' || source.kind === 'alert') && source.nextStep && <span>Current next step: {source.nextStep}</span>}
          </li>;
        })}
      </ul>
    </>}
    {unavailable && <small>Some related records aren’t available to open.</small>}
  </div>;
}
