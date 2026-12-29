import { ArrowRight, Camera, ClipboardList, Headphones, MapPin, Package, ShieldAlert, Wallet, Wrench } from 'lucide-react';
import { Link } from 'react-router-dom';
import { firstWorkHref, firstWorkJobs, mayStartFirstWork, type FirstWorkJob } from '@/lib/first-work-intent';
import type { WorkspaceCapabilityRegistryEntry } from '@/lib/operational-api';
import ConnectTool from './ConnectTool';
import './first-work.css';

const JOB_ICONS: Record<FirstWorkJob, typeof Camera> = {
  CUSTOMER_MANAGEMENT: Camera,
  CUSTOMER_SUPPORT: Headphones,
  FIELD_SERVICE: MapPin,
  SITE_MANAGEMENT: MapPin,
  SALES: ClipboardList,
  STOCK: Package,
  PAYGO: Wallet,
  MONITORING: ShieldAlert,
  CONTRACT_MANAGEMENT: ClipboardList,
  MAINTENANCE: Wrench,
  WARRANTY: ShieldAlert,
};

type Props = {
  job: FirstWorkJob;
  capabilityStatus: 'LOADING' | 'AVAILABLE' | 'UNAVAILABLE';
  permissionStatus: 'loading' | 'ready' | 'error';
  permissions: string[];
  capabilities: WorkspaceCapabilityRegistryEntry[];
  canManage: boolean;
  activating: boolean;
  activationError: string;
  onActivate: (job: FirstWorkJob) => void;
  onDismiss: () => void;
  onPause: () => void;
  onRetry: () => void;
};

export default function FirstWorkGuide({ job, capabilityStatus, permissionStatus, permissions, capabilities, canManage, activating, activationError, onActivate, onDismiss, onPause, onRetry }: Props) {
  const definition = firstWorkJobs[job];
  const capability = capabilities.find(item => item.kind === 'NATIVE' && item.key === job);
  const ready = capabilityStatus === 'AVAILABLE' && permissionStatus === 'ready';
  const failed = capabilityStatus === 'UNAVAILABLE' || permissionStatus === 'error';
  const canDoJob = capability?.authorized && mayStartFirstWork(job, permissions);
  const actionable = ready && canDoJob && !!capability?.enabled && capability.readiness !== 'NOT_AVAILABLE';
  const nativeWorkReady = capability?.readiness !== 'NOT_AVAILABLE';
  const showConnections = ready && canManage && canDoJob && job === 'CUSTOMER_SUPPORT';
  const messageSource = capabilities.some(item => item.kind === 'CONNECTED' && item.authorized && item.enabled &&
    item.readiness === 'AVAILABLE' && item.resourceKeys?.some(resource => ['gmail_messages', 'whatsapp_messages'].includes(resource)));
  const Icon = JOB_ICONS[job] ?? ClipboardList;

  return <section className="first-work-guide" aria-labelledby="first-work-heading">
    <p className="first-work-kicker"><Icon size={17} aria-hidden="true" /> Your first job</p>
    <h2 id="first-work-heading">{definition.label}</h2>
    {failed ? <p role="alert">We couldn’t check this work area. <button type="button" className="first-work-text" onClick={onRetry}>Try again</button></p>
      : !ready ? <p role="status">Checking what’s available in your workspace…</p>
      : actionable ? <>
        <p>{definition.startHint}</p>
        <Link className="button button-dark" to={firstWorkHref(job)}>{job === 'CUSTOMER_MANAGEMENT' ? 'Bring customers in' : 'Open ' + definition.workArea} <ArrowRight size={16} aria-hidden="true" /></Link>
      </> : canManage && canDoJob && nativeWorkReady && !capability?.enabled ? <>
        <p>This turns on {definition.workArea} for this workspace. It doesn’t invite anyone, connect a tool or change access.</p>
        <button type="button" className="button button-dark" disabled={activating} onClick={() => onActivate(job)}>{activating ? 'Getting your workspace ready…' : 'Turn on and start'} <ArrowRight size={16} aria-hidden="true" /></button>
      </> : <p>{!canDoJob ? 'Your role can’t start this job here. A workspace administrator can check your access.' : 'This work area isn’t available to start yet. You can continue with other areas on Home.'}</p>}
    {activationError && <p role="alert">{activationError}</p>}
    {showConnections && <div className="first-work-secondary">
      {messageSource && permissions.includes('communication.read')
        ? <Link to="/workspace/messages">Open Messages</Link>
        : <ConnectTool label="Connect WhatsApp or Gmail (optional)" className="first-work-text" />}
      <button type="button" className="first-work-text" onClick={onDismiss}>Hide</button>
    </div>}
    <button type="button" className="first-work-text" disabled={activating} onClick={onPause}>Back</button>
    {!showConnections && <button type="button" className="first-work-text" onClick={onDismiss}>Hide</button>}
  </section>;
}
