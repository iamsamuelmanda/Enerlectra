import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Camera,
  Check,
  ClipboardList,
  Headphones,
  LayoutGrid,
  Mail,
  MapPin,
  MessageCircle,
  Package,
  ShieldAlert,
  Store,
  SunMedium,
  UserCheck,
  Users,
  Wallet,
  Wrench,
  Zap,
} from 'lucide-react';
import EllieFlowmark from '@/components/EllieFlowmark';
import { BUSINESS_MODELS, type BusinessModelKey } from '@/lib/business-models';
import { firstWorkJobs, type FirstWorkJob } from '@/lib/first-work-intent';
import {
  defaultCapabilitiesForModels,
  firstJobsForBusinessModels,
  getOperatingModelBlueprint,
  roleBlueprintForKey,
  rolesForBusinessModels,
  type TeamStructure,
  type WorkspaceRoleKey,
} from '@/lib/operating-model-blueprints';
import { WORK_AREA_META } from '@/lib/work-area-taxonomy';
import './workspace-setup.css';

/** The words people see for each work area, one name per area. */
export const WORK_AREA_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(WORK_AREA_META).map(([key, meta]) => [key, meta.title]),
);

const MODEL_ICONS: Record<BusinessModelKey, typeof SunMedium> = {
  SOLAR_INSTALLER: SunMedium,
  PAYGO_PROVIDER: Wallet,
  DISTRIBUTOR: Store,
  MINI_GRID: Zap,
  OPERATIONS_AND_MAINTENANCE: Wrench,
  ENERGY_AS_A_SERVICE: Building2,
};

const JOB_ICONS: Record<string, typeof Users> = {
  CUSTOMER_MANAGEMENT: Users,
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

export const SETUP_STEPS = 5;

export type WorkspaceSetupSaveInput = {
  models: BusinessModelKey[];
  workAreas: string[];
  teamStructure?: TeamStructure;
  primaryRoleFocus?: WorkspaceRoleKey;
  plannedRoles?: WorkspaceRoleKey[];
  setupCompleted?: boolean;
};

/** The progress line shared by every setup step, including naming the business. */
export function SetupProgress({ step }: { step: number }) {
  return (
    <div className="setup-progress">
      <p>Step {step} of {SETUP_STEPS} · First 5 Minutes</p>
      <div className="setup-progress-bar" aria-hidden="true">
        <span style={{ width: `${Math.min(100, Math.max(0, (step / SETUP_STEPS) * 100))}%` }} />
      </div>
    </div>
  );
}

type SetupStepNumber = 2 | 3 | 4 | 5;

type Props = {
  businessName: string;
  offeredWorkAreas: readonly string[];
  initialModels?: BusinessModelKey[];
  initialWorkAreas?: string[];
  initialTeamStructure?: TeamStructure;
  initialStep?: SetupStepNumber;
  onStep: (step: SetupStepNumber) => void;
  onSaveSetup: (input: WorkspaceSetupSaveInput) => Promise<void>;
  onConnectTools: (section?: 'connections' | 'import') => void;
  /** Resolves with a message when the job can't start for this person. */
  onStartJob: (job: FirstWorkJob, input: WorkspaceSetupSaveInput) => Promise<string | void>;
  onFinish: (input: WorkspaceSetupSaveInput) => Promise<void>;
};

export default function WorkspaceSetup({
  businessName,
  offeredWorkAreas,
  initialModels = [],
  initialWorkAreas = [],
  initialTeamStructure = 'SOLO',
  initialStep = 2,
  onStep,
  onSaveSetup,
  onConnectTools,
  onStartJob,
  onFinish,
}: Props) {
  const [step, setStep] = useState<SetupStepNumber>(initialStep);
  const [models, setModels] = useState<BusinessModelKey[]>(initialModels);
  const [customAreas, setCustomAreas] = useState<string[] | null>(
    initialWorkAreas.length ? initialWorkAreas : null,
  );
  const [teamStructure, setTeamStructure] = useState<TeamStructure>(initialTeamStructure);
  const [plannedRoles, setPlannedRoles] = useState<WorkspaceRoleKey[]>(
    initialTeamStructure === 'TEAM' ? ['OPERATOR', 'TECHNICIAN'] : [],
  );
  const [primaryRoleFocus, setPrimaryRoleFocus] = useState<WorkspaceRoleKey>('OWNER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const recommendedAreas = useMemo(
    () => defaultCapabilitiesForModels(models, offeredWorkAreas),
    [models, offeredWorkAreas],
  );
  const selectedAreas = customAreas ?? recommendedAreas;

  const modelRoles = useMemo(
    () => rolesForBusinessModels(models, teamStructure),
    [models, teamStructure],
  );
  const soloOwnerRole = useMemo(
    () => roleBlueprintForKey('OWNER', models, 'SOLO')!,
    [models],
  );
  const teamOwnerRole = useMemo(
    () => roleBlueprintForKey('OWNER', models, 'TEAM')!,
    [models],
  );
  const ownerRole = teamStructure === 'SOLO' ? soloOwnerRole : teamOwnerRole;
  const teamRoles = modelRoles.filter(r => r.role !== 'OWNER');

  const tailoredJobs = useMemo(() => {
    const keys = firstJobsForBusinessModels(models, selectedAreas);
    return keys.filter((key): key is FirstWorkJob => Object.prototype.hasOwnProperty.call(firstWorkJobs, key));
  }, [models, selectedAreas]);

  const primaryBlueprint = models.length === 1 ? getOperatingModelBlueprint(models[0]) : undefined;

  const go = (next: SetupStepNumber) => {
    setError('');
    setStep(next);
    onStep(next);
  };

  const toggleModel = (key: BusinessModelKey) => {
    setModels(list => {
      const next = list.includes(key) ? list.filter(item => item !== key) : [...list, key];
      setCustomAreas(defaultCapabilitiesForModels(next, offeredWorkAreas));
      return next;
    });
  };

  const toggleWorkArea = (areaKey: string) => {
    setCustomAreas(current => {
      const base = current ?? recommendedAreas;
      return base.includes(areaKey) ? base.filter(item => item !== areaKey) : [...base, areaKey];
    });
  };

  const togglePlannedRole = (roleKey: WorkspaceRoleKey) => {
    setPlannedRoles(current =>
      current.includes(roleKey) ? current.filter(item => item !== roleKey) : [...current, roleKey],
    );
  };

  const currentPayload = (setupCompleted = false): WorkspaceSetupSaveInput => ({
    models,
    workAreas: selectedAreas,
    teamStructure,
    primaryRoleFocus,
    plannedRoles: teamStructure === 'TEAM' ? plannedRoles : [],
    setupCompleted,
  });

  const saveStep2 = async () => {
    if (models.length === 0 || selectedAreas.length === 0) {
      go(3);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSaveSetup({ models, workAreas: selectedAreas });
      go(3);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'We couldn’t save that operating setup. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const saveStep3 = async () => {
    setBusy(true);
    setError('');
    try {
      await onSaveSetup(currentPayload(false));
      go(4);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'We couldn’t save your role and team setup. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const startJob = async (job: FirstWorkJob) => {
    setBusy(true);
    setError('');
    try {
      const blocked = await onStartJob(job, currentPayload(true));
      if (blocked) {
        setError(blocked);
        setBusy(false);
      }
    } catch {
      setError('We couldn’t open that yet. Check your connection and try again.');
      setBusy(false);
    }
  };

  const finishWorkspaceSetup = async () => {
    setBusy(true);
    setError('');
    try {
      await onFinish(currentPayload(true));
    } catch {
      setError('We couldn’t finish setup. Check your connection and try again.');
      setBusy(false);
    }
  };

  const selectedModelLabels = BUSINESS_MODELS.filter(m => models.includes(m.key)).map(m => m.label);

  return (
    <main className="workspace-setup cp-workspace">
      <header className="setup-head">
        <span className="setup-brand">
          <img src="/enerlectra-mark.svg" alt="" /> Enerlectra
        </span>
        <SetupProgress step={step} />
      </header>

      <section className="setup-body" aria-labelledby="setup-heading">
        {step === 2 && (
          <>
            <div className="setup-ellie-callout">
              <EllieFlowmark className="setup-ellie-mark" compact />
              <p>
                <strong>Ellie:</strong> Tell me how <b>{businessName}</b> operates. I will shape your workspace around that model and switch off tools you don’t need yet.
              </p>
            </div>
            <h1 id="setup-heading">How does {businessName} operate?</h1>
            <p className="setup-lead">
              Choose the model that fits best (pick more than one if you run combined lines). Every choice immediately adjusts your workspace tools.
            </p>
            <div className="setup-options setup-options-models">
              {BUSINESS_MODELS.map(model => {
                const Icon = MODEL_ICONS[model.key];
                const on = models.includes(model.key);
                return (
                  <button
                    key={model.key}
                    type="button"
                    className="setup-option"
                    aria-pressed={on}
                    disabled={busy}
                    onClick={() => toggleModel(model.key)}
                  >
                    <Icon size={20} aria-hidden="true" />
                    <span>
                      <b>{model.label}</b>
                      <small>{model.description}</small>
                    </span>
                    <span className="setup-check" aria-hidden="true">
                      {on && <Check size={14} />}
                    </span>
                  </button>
                );
              })}
            </div>

            {models.length > 0 && (
              <div className="setup-effect-box" aria-live="polite">
                <div className="setup-effect-head">
                  <strong>Work areas shaped for your business ({selectedAreas.length} on)</strong>
                  <span>Tap any area to add or remove before saving.</span>
                </div>
                <div className="setup-area-grid">
                  {offeredWorkAreas.map(areaKey => {
                    const active = selectedAreas.includes(areaKey);
                    const meta = WORK_AREA_META[areaKey as keyof typeof WORK_AREA_META];
                    return (
                      <button
                        key={areaKey}
                        type="button"
                        aria-pressed={active}
                        disabled={busy}
                        className={`setup-area-toggle ${active ? 'is-on' : 'is-off'}`}
                        onClick={() => toggleWorkArea(areaKey)}
                      >
                        <span className="setup-area-check" aria-hidden="true">
                          {active && <Check size={12} />}
                        </span>
                        <span>{meta?.title ?? WORK_AREA_NAMES[areaKey] ?? areaKey}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {step === 3 && (
          <>
            <div className="setup-ellie-callout">
              <EllieFlowmark className="setup-ellie-mark" compact />
              <p>
                <strong>Ellie:</strong> Roles depend on how your business is structured. In many energy businesses the owner also handles operations—tell me who is involved so permissions and daily views fit your team.
              </p>
            </div>
            <h1 id="setup-heading">How do you run daily work?</h1>
            <p className="setup-lead">
              Choose whether you work solo or with staff. Role names below are tailored to {selectedModelLabels.length ? selectedModelLabels.join(' & ') : 'your business'}.
            </p>

            <div className="setup-options">
              <button
                type="button"
                className="setup-option"
                aria-pressed={teamStructure === 'SOLO'}
                disabled={busy}
                onClick={() => {
                  setTeamStructure('SOLO');
                  setPrimaryRoleFocus('OWNER');
                }}
              >
                <UserCheck size={20} aria-hidden="true" />
                <span>
                  <b>Just me right now — {soloOwnerRole.soloLabel ?? 'Solo owner-operator'}</b>
                  <small>{soloOwnerRole.soloSummary ?? soloOwnerRole.summary}</small>
                </span>
                <span className="setup-check" aria-hidden="true">
                  {teamStructure === 'SOLO' && <Check size={14} />}
                </span>
              </button>

              <button
                type="button"
                className="setup-option"
                aria-pressed={teamStructure === 'TEAM'}
                disabled={busy}
                onClick={() => setTeamStructure('TEAM')}
              >
                <Users size={20} aria-hidden="true" />
                <span>
                  <b>I work with a team — {teamOwnerRole.label}</b>
                  <small>{teamOwnerRole.summary}</small>
                </span>
                <span className="setup-check" aria-hidden="true">
                  {teamStructure === 'TEAM' && <Check size={14} />}
                </span>
              </button>
            </div>

            {teamStructure === 'TEAM' && (
              <div className="setup-effect-box">
                <div className="setup-effect-head">
                  <strong>Which roles exist in {businessName}?</strong>
                  <span>Ellie uses this to highlight responsibilities and help you invite the right access later in Settings › Team.</span>
                </div>
                <div className="setup-options">
                  {teamRoles.map(roleDef => {
                    const selected = plannedRoles.includes(roleDef.role);
                    return (
                      <button
                        key={roleDef.role}
                        type="button"
                        className="setup-option"
                        aria-pressed={selected}
                        disabled={busy}
                        onClick={() => togglePlannedRole(roleDef.role)}
                      >
                        <Users size={18} aria-hidden="true" />
                        <span>
                          <b>{roleDef.label}</b>
                          <small>{roleDef.summary}</small>
                        </span>
                        <span className="setup-check" aria-hidden="true">
                          {selected && <Check size={14} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}

        {step === 4 && (
          <>
            <div className="setup-ellie-callout">
              <EllieFlowmark className="setup-ellie-mark" compact />
              <p>
                <strong>Ellie:</strong> No spreadsheets needed. You can bring customer names straight from a handwritten notebook photo, a voice note, your phone contacts, or connect tools below.
              </p>
            </div>
            <h1 id="setup-heading">Bring information and tools in</h1>
            <p className="setup-lead">
              Optional — connect what you already use now, or skip and continue straight to your workspace.
            </p>
            <div className="setup-options">
              <button
                type="button"
                className="setup-option"
                disabled={busy}
                onClick={() => void startJob('CUSTOMER_MANAGEMENT')}
              >
                <Camera size={20} aria-hidden="true" />
                <span>
                  <b>Notebook photo, voice note, phone contacts or sheet</b>
                  <small>Fastest way to bring customers in from paper records or mobile</small>
                </span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="setup-option"
                disabled={busy}
                onClick={() => onConnectTools('connections')}
              >
                <MessageCircle size={20} aria-hidden="true" />
                <span>
                  <b>WhatsApp Business</b>
                  <small>Read and reply to customer messages right in Enerlectra</small>
                </span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="setup-option"
                disabled={busy}
                onClick={() => onConnectTools('connections')}
              >
                <Mail size={20} aria-hidden="true" />
                <span>
                  <b>Google (Gmail, Sheets & Calendar)</b>
                  <small>Bring supplier emails, existing sheets or visit schedules in</small>
                </span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="setup-option"
                disabled={busy}
                onClick={() => onConnectTools('connections')}
              >
                <LayoutGrid size={20} aria-hidden="true" />
                <span>
                  <b>See all connectable apps</b>
                  <small>Browse every integration available in Settings › Tools</small>
                </span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </>
        )}

        {step === 5 && (
          <>
            <div className="setup-ellie-callout">
              <EllieFlowmark className="setup-ellie-mark" compact />
              <div>
                <p>
                  <strong>Ellie knows your workspace setup:</strong>
                </p>
                <ul className="setup-ellie-summary-list">
                  <li>
                    <span>Business model:</span>{' '}
                    <b>{selectedModelLabels.length ? selectedModelLabels.join(' + ') : 'Custom workspace'}</b>
                  </li>
                  <li>
                    <span>Team shape:</span>{' '}
                    <b>
                      {teamStructure === 'SOLO'
                        ? ownerRole.soloLabel ?? 'Solo owner-operator'
                        : `${ownerRole.label}${plannedRoles.length ? ` + ${plannedRoles.length} planned team role${plannedRoles.length === 1 ? '' : 's'}` : ''}`}
                    </b>
                  </li>
                  <li>
                    <span>Work areas enabled:</span>{' '}
                    <b>{selectedAreas.length} active</b> ({selectedAreas.slice(0, 4).map(k => WORK_AREA_NAMES[k] ?? k).join(', ')}
                    {selectedAreas.length > 4 ? ` + ${selectedAreas.length - 4} more` : ''})
                  </li>
                  {primaryBlueprint && (
                    <li>
                      <span>Daily focus:</span> {primaryBlueprint.ellieGuidance}
                    </li>
                  )}
                </ul>
              </div>
            </div>

            <h1 id="setup-heading">Start your first real job</h1>
            <p className="setup-lead">
              Your workspace starts empty by design—pick one first job tailored to {selectedModelLabels[0] ?? 'your business'}, or jump straight to Home.
            </p>
            <div className="setup-options">
              {tailoredJobs.map(job => {
                const Icon = JOB_ICONS[job] ?? ClipboardList;
                const def = firstWorkJobs[job];
                return (
                  <button
                    key={job}
                    type="button"
                    className="setup-option"
                    disabled={busy}
                    onClick={() => void startJob(job)}
                  >
                    <Icon size={20} aria-hidden="true" />
                    <span>
                      <b>{def.label}</b>
                      <small>{def.description}</small>
                    </span>
                    <ArrowRight size={16} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </>
        )}

        {error && (
          <p className="setup-error" role="alert">
            {error}
          </p>
        )}
      </section>

      <footer className="setup-foot">
        {step > 2 && (
          <button
            type="button"
            className="setup-back"
            disabled={busy}
            onClick={() => go(step === 5 ? 4 : step === 4 ? 3 : 2)}
          >
            Back
          </button>
        )}
        {step === 2 && (
          <>
            <button type="button" className="setup-skip" disabled={busy} onClick={() => go(3)}>
              Skip
            </button>
            <button
              type="button"
              className="setup-next"
              disabled={busy || models.length === 0 || selectedAreas.length === 0}
              onClick={() => void saveStep2()}
            >
              {busy ? 'Shaping workspace…' : 'Apply & continue'}
            </button>
          </>
        )}
        {step === 3 && (
          <button type="button" className="setup-next" disabled={busy} onClick={() => void saveStep3()}>
            {busy ? 'Saving role setup…' : 'Continue'}
          </button>
        )}
        {step === 4 && (
          <>
            <button type="button" className="setup-skip" disabled={busy} onClick={() => go(5)}>
              Skip for now
            </button>
            <button type="button" className="setup-next" disabled={busy} onClick={() => go(5)}>
              Continue
            </button>
          </>
        )}
        {step === 5 && (
          <button
            type="button"
            className="setup-next"
            disabled={busy}
            onClick={() => void finishWorkspaceSetup()}
          >
            {busy ? 'Opening Home…' : 'Open my workspace Home'}
          </button>
        )}
      </footer>
    </main>
  );
}
