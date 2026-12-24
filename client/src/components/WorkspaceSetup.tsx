import { useState } from 'react';
import { ArrowRight, Building2, Check, Headphones, LayoutGrid, Mail, MapPin, MessageCircle, Store, SunMedium, Users, Wallet, Wrench, Zap } from 'lucide-react';
import { BUSINESS_MODELS, recommendedWorkAreas, type BusinessModelKey } from '@/lib/business-models';
import { firstWorkJobs, type FirstWorkJob } from '@/lib/first-work-intent';
import './workspace-setup.css';

/** The words people see for each work area, one name per area. */
export const WORK_AREA_NAMES: Readonly<Record<string, string>> = {
  CUSTOMER_MANAGEMENT: 'Customers', SITE_MANAGEMENT: 'Sites', INSTALLATION: 'Installations', COMMISSIONING: 'Commissioning',
  WARRANTY: 'Warranty', MAINTENANCE: 'Maintenance', FIELD_SERVICE: 'Site visits', PAYMENT_RECONCILIATION: 'Payment reconciliation',
  COLLECTIONS: 'Payment follow-ups', CUSTOMER_SUPPORT: 'Customer support', REMOTE_SERVICE: 'Remote service', MONITORING: 'Monitoring',
  CONTRACT_MANAGEMENT: 'Contracts', PORTFOLIO_REPORTING: 'Reports', STOCK: 'Stock', PAYGO: 'Pay-as-you-go accounts', SALES: 'Quotes and invoices',
};

const MODEL_ICONS: Record<BusinessModelKey, typeof SunMedium> = {
  SOLAR_INSTALLER: SunMedium, PAYGO_PROVIDER: Wallet, DISTRIBUTOR: Store, MINI_GRID: Zap, OPERATIONS_AND_MAINTENANCE: Wrench, ENERGY_AS_A_SERVICE: Building2,
};
const JOBS: readonly [FirstWorkJob, typeof Users][] = [['CUSTOMER_MANAGEMENT', Users], ['CUSTOMER_SUPPORT', Headphones], ['FIELD_SERVICE', MapPin]];

export const SETUP_STEPS = 4;

/** The progress line shared by every setup step, including naming the business. */
export function SetupProgress({ step }: { step: number }) {
  return <div className="setup-progress">
    <p>Step {step} of {SETUP_STEPS}</p>
    <div className="setup-progress-bar" aria-hidden="true"><span style={{ width: `${(step / SETUP_STEPS) * 100}%` }}/></div>
  </div>;
}

type Props = {
  businessName: string;
  offeredWorkAreas: readonly string[];
  initialStep?: 2 | 3 | 4;
  onStep: (step: 2 | 3 | 4) => void;
  onChooseModels: (models: BusinessModelKey[], workAreas: string[]) => Promise<void>;
  onConnectTools: () => void;
  /** Resolves with a message when the job can't start for this person. */
  onStartJob: (job: FirstWorkJob) => Promise<string | void>;
  onFinish: () => void;
};

export default function WorkspaceSetup({ businessName, offeredWorkAreas, initialStep = 2, onStep, onChooseModels, onConnectTools, onStartJob, onFinish }: Props) {
  const [step, setStep] = useState<2 | 3 | 4>(initialStep);
  const [models, setModels] = useState<BusinessModelKey[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const areas = recommendedWorkAreas(models, offeredWorkAreas);
  const go = (next: 2 | 3 | 4) => { setError(''); setStep(next); onStep(next); };
  const toggle = (key: BusinessModelKey) => setModels(list => list.includes(key) ? list.filter(item => item !== key) : [...list, key]);

  const saveModels = async () => {
    if (models.length === 0) { go(3); return; }
    setBusy(true); setError('');
    try { await onChooseModels(models, areas); go(3); }
    catch { setError('We couldn’t save that. Check your connection and try again.'); }
    finally { setBusy(false); }
  };
  const startJob = async (job: FirstWorkJob) => {
    setBusy(true); setError('');
    try { const blocked = await onStartJob(job); if (blocked) { setError(blocked); setBusy(false); } }
    catch { setError('We couldn’t open that yet. Check your connection and try again.'); setBusy(false); }
  };

  return <main className="workspace-setup cp-workspace">
    <header className="setup-head">
      <span className="setup-brand"><img src="/enerlectra-mark.svg" alt=""/> Enerlectra</span>
      <SetupProgress step={step}/>
    </header>

    <section className="setup-body" aria-labelledby="setup-heading">
      {step === 2 && <>
        <h1 id="setup-heading">What does {businessName} do?</h1>
        <p className="setup-lead">Choose all that apply. Only the work areas that fit are switched on, and you can add more later.</p>
        <div className="setup-options">
          {BUSINESS_MODELS.map(model => {
            const Icon = MODEL_ICONS[model.key];
            const on = models.includes(model.key);
            return <button key={model.key} type="button" className="setup-option" aria-pressed={on} disabled={busy} onClick={() => toggle(model.key)}>
              <Icon size={20} aria-hidden="true"/>
              <span><b>{model.label}</b><small>{model.description}</small></span>
              <span className="setup-check" aria-hidden="true">{on && <Check size={14}/>}</span>
            </button>;
          })}
        </div>
        {areas.length > 0 && <p className="setup-note" aria-live="polite">Switches on: {areas.map(key => WORK_AREA_NAMES[key] ?? key).join(', ')}.</p>}
      </>}

      {step === 3 && <>
        <h1 id="setup-heading">Connect the tools you already use</h1>
        <p className="setup-lead">Bring your customer chats and files in. You can do this now or any time from Settings.</p>
        <div className="setup-options">
          <button type="button" className="setup-option" onClick={onConnectTools}><MessageCircle size={20} aria-hidden="true"/><span><b>WhatsApp Business</b><small>Read and reply to customers here</small></span><ArrowRight size={16} aria-hidden="true"/></button>
          <button type="button" className="setup-option" onClick={onConnectTools}><Mail size={20} aria-hidden="true"/><span><b>Google</b><small>Gmail, Sheets and Calendar</small></span><ArrowRight size={16} aria-hidden="true"/></button>
          <button type="button" className="setup-option" onClick={onConnectTools}><LayoutGrid size={20} aria-hidden="true"/><span><b>Something else</b><small>See every tool you can connect</small></span><ArrowRight size={16} aria-hidden="true"/></button>
        </div>
      </>}

      {step === 4 && <>
        <h1 id="setup-heading">Start with one job</h1>
        <p className="setup-lead">One real piece of work is enough to see Enerlectra working. The rest of your workspace grows as you add more.</p>
        <div className="setup-options">
          {JOBS.map(([job, Icon]) => <button key={job} type="button" className="setup-option" disabled={busy} onClick={() => void startJob(job)}>
            <Icon size={20} aria-hidden="true"/><span><b>{firstWorkJobs[job].label}</b><small>{firstWorkJobs[job].description}</small></span><ArrowRight size={16} aria-hidden="true"/>
          </button>)}
        </div>
      </>}
      {error && <p className="setup-error" role="alert">{error}</p>}
    </section>

    <footer className="setup-foot">
      {step > 2 && <button type="button" className="setup-back" disabled={busy} onClick={() => go(step === 4 ? 3 : 2)}>Back</button>}
      {step === 2 && <>
        <button type="button" className="setup-skip" disabled={busy} onClick={() => go(3)}>Skip</button>
        <button type="button" className="setup-next" disabled={busy || models.length === 0} onClick={() => void saveModels()}>{busy ? 'Saving…' : 'Continue'}</button>
      </>}
      {step === 3 && <button type="button" className="setup-next" onClick={() => go(4)}>Continue</button>}
      {step === 4 && <button type="button" className="setup-next setup-next-quiet" disabled={busy} onClick={onFinish}>Go to my workspace</button>}
    </footer>
  </main>;
}
