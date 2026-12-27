import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowRight, Check, ChevronDown } from 'lucide-react';
import {
  BUSINESS_MODELS,
  recommendedWorkAreas,
  type BusinessModelKey,
} from '@/lib/business-models';
import {
  ALL_PREVIEW_BUSINESS_MODELS,
  previewBusinessModelSummary,
} from '@/lib/preview-presentation';
import OperatingModelEditor from '@/components/OperatingModelEditor';
import type { OperatingActivity } from '@/lib/operating-model';
import './business-model.css';

type Props = {
  organizationName: string;
  canManage: boolean;
  quickBusinessProfile?: boolean;
  workAreas: readonly (readonly [string, string])[];
  enabledCapabilities: readonly string[];
  savedBusinessModels: readonly BusinessModelKey[];
  businessModels: BusinessModelKey[];
  onBusinessModelsChange: (next: BusinessModelKey[]) => void;
  operatingModelDescription: string;
  onOperatingModelDescriptionChange: (value: string) => void;
  profileName: string;
  onProfileNameChange: (value: string) => void;
  operatingActivities: OperatingActivity[];
  onOperatingActivitiesChange: (next: OperatingActivity[]) => void;
  customerSegments: string;
  onCustomerSegmentsChange: (value: string) => void;
  serviceResponsibilities: string;
  onServiceResponsibilitiesChange: (value: string) => void;
  paymentModels: string;
  onPaymentModelsChange: (value: string) => void;
  textProfileDirty: boolean;
  profileDirty: boolean;
  saveBusy: boolean;
  onSaveProfile: (options?: { alignWorkAreas?: string[]; navigateHome?: boolean; suppressToast?: boolean }) => Promise<boolean>;
  onDiscardProfile: () => void;
  onManageWorkAreas: () => void;
};

export default function BusinessProfileConfigurator({
  organizationName,
  canManage,
  quickBusinessProfile = false,
  workAreas,
  enabledCapabilities,
  savedBusinessModels,
  businessModels,
  onBusinessModelsChange,
  operatingModelDescription,
  onOperatingModelDescriptionChange,
  profileName,
  onProfileNameChange,
  operatingActivities,
  onOperatingActivitiesChange,
  customerSegments,
  onCustomerSegmentsChange,
  serviceResponsibilities,
  onServiceResponsibilitiesChange,
  paymentModels,
  onPaymentModelsChange,
  profileDirty,
  saveBusy,
  onSaveProfile,
  onDiscardProfile,
  onManageWorkAreas,
}: Props) {
  const [alignWorkAreas, setAlignWorkAreas] = useState(true);
  const [applying, setApplying] = useState(false);
  const activeModels = businessModels;
  const busy = saveBusy || applying;
  const offeredKeys = workAreas.map(([key]) => key);
  const areaLabel = (key: string) => workAreas.find(([item]) => item === key)?.[1] ?? key;
  const recommended = recommendedWorkAreas(activeModels, offeredKeys);
  const missingRecommended = recommended.filter(key => !enabledCapabilities.includes(key));
  const modelsSorted = (list: readonly BusinessModelKey[]) => [...new Set(list)].sort().join(',');
  const modelsChanged = modelsSorted(activeModels) !== modelsSorted(savedBusinessModels);
  const hasChanges = canManage && (profileDirty || (missingRecommended.length > 0 && alignWorkAreas && modelsChanged));
  const canSelectModels = canManage;
  const toggleModel = (key: BusinessModelKey) => {
    if (!canManage || busy) return;
    onBusinessModelsChange(activeModels.includes(key) ? activeModels.filter(item => item !== key) : [...activeModels, key]);
  };
  const selectAllModels = () => { if (canManage && !busy) onBusinessModelsChange([...ALL_PREVIEW_BUSINESS_MODELS]); };
  const handleDiscard = () => { if (canManage && !busy) onDiscardProfile(); };
  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManage || busy || !hasChanges) return;
    setApplying(true);
    try {
      const alignKeys = alignWorkAreas && missingRecommended.length > 0 ? missingRecommended : undefined;
      await onSaveProfile({ alignWorkAreas: alignKeys, navigateHome: quickBusinessProfile });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update your business profile.');
    } finally {
      setApplying(false);
    }
  };
  const activeAreaList = enabledCapabilities;

  return (
    <form className="bp-studio" onSubmit={event => void handleSubmit(event)} aria-label="Business profile configuration">
      <div className="bp-identity-bar">
        <div className="bp-identity-copy">
          <h2>{quickBusinessProfile ? 'Set up how your business runs' : organizationName}</h2>
          <p>
            {activeModels.length
              ? previewBusinessModelSummary(activeModels)
              : 'Choose an operating model below to shape your workspace'}
            {' · '}
            {activeAreaList.length} work {activeAreaList.length === 1 ? 'area' : 'areas'}
          </p>
        </div>
        {canManage && !quickBusinessProfile && (
          <button
            type="button"
            className="button button-light bp-inline-btn"
            disabled={busy}
            onClick={onManageWorkAreas}
          >
            Manage work areas
          </button>
        )}
      </div>

      {/* Section 1: Operating model */}
      <section className="bp-section" aria-labelledby="bp-models-heading">
        <div className="bp-section-head">
          <div>
            <h3 id="bp-models-heading">Operating model</h3>
            <p>Choose all that fit your business. Enerlectra shapes active work areas, Home and Ellie around them.</p>
          </div>
          {canSelectModels && (
            <button
              type="button"
              className="bp-text-action"
              disabled={busy}
              onClick={selectAllModels}
            >
              Select all 6
            </button>
          )}
        </div>

        <div className="bp-card-grid bp-model-grid">
          {BUSINESS_MODELS.map(model => {
            const selected = activeModels.includes(model.key);
            return (
              <button
                key={model.key}
                type="button"
                aria-pressed={selected}
                disabled={busy || !canSelectModels}
                onClick={() => toggleModel(model.key)}
                className={`bp-choice-card${selected ? ' is-selected' : ''}`}
              >
                <span className="bp-check" aria-hidden="true">
                  {selected && <Check size={13} strokeWidth={2.5} />}
                </span>
                <span className="bp-choice-copy">
                  <strong>{model.label}</strong>
                  <small>{model.description}</small>
                </span>
              </button>
            );
          })}
        </div>

        {recommended.length > 0 && (
          <div className="bp-areas-summary" aria-live="polite">
            <p className="bp-areas-line">
              <strong>Work areas for this setup:</strong>{' '}
              {recommended.map(areaLabel).join(', ')}
            </p>
            {canManage && missingRecommended.length > 0 && (
              <label className="bp-checkbox-row">
                <input
                  type="checkbox"
                  checked={alignWorkAreas}
                  disabled={busy}
                  onChange={event => setAlignWorkAreas(event.target.checked)}
                />
                <span>
                  Also switch on {missingRecommended.length} recommended work {missingRecommended.length === 1 ? 'area' : 'areas'} (nothing already on is switched off)
                </span>
              </label>
            )}
          </div>
        )}
      </section>

      {/* Section 4: About your business */}
      <section className="bp-section" aria-labelledby="bp-about-heading">
        <div className="bp-section-head">
          <div>
            <h3 id="bp-about-heading">About your business</h3>
            <p>Help your team and Ellie understand what you do in your own words.</p>
          </div>
        </div>
        {canManage ? (
          <>
            <label className="field-wrap">
              <span className="field-label">Short description (optional)</span>
              <textarea
                className="field"
                rows={2}
                value={operatingModelDescription}
                disabled={busy}
                onChange={event => onOperatingModelDescriptionChange(event.target.value)}
                placeholder="For example: We install solar systems and look after them for local businesses."
              />
            </label>
            {!quickBusinessProfile && (
              <details className="bp-more-details">
                <summary>
                  <span>More business details (optional)</span>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <div className="bp-more-fields">
                  <label className="field-wrap">
                    <span className="field-label">Profile name</span>
                    <input
                      className="field"
                      value={profileName}
                      disabled={busy}
                      onChange={event => onProfileNameChange(event.target.value)}
                      placeholder="Operating profile"
                    />
                  </label>
                  <OperatingModelEditor
                    value={operatingActivities}
                    onChange={onOperatingActivitiesChange}
                  />
                  <label className="field-wrap">
                    <span className="field-label">Types of customers</span>
                    <textarea
                      className="field"
                      rows={2}
                      value={customerSegments}
                      disabled={busy}
                      onChange={event => onCustomerSegmentsChange(event.target.value)}
                      placeholder="Households, businesses, public institutions"
                    />
                  </label>
                  <label className="field-wrap">
                    <span className="field-label">Services you provide</span>
                    <textarea
                      className="field"
                      rows={2}
                      value={serviceResponsibilities}
                      disabled={busy}
                      onChange={event => onServiceResponsibilitiesChange(event.target.value)}
                      placeholder="Installation, maintenance"
                    />
                  </label>
                  <label className="field-wrap">
                    <span className="field-label">How customers pay</span>
                    <textarea
                      className="field"
                      rows={2}
                      value={paymentModels}
                      disabled={busy}
                      onChange={event => onPaymentModelsChange(event.target.value)}
                      placeholder="Upfront, by instalment, on a service contract"
                    />
                  </label>
                </div>
              </details>
            )}
          </>
        ) : (
          <div className="bp-readonly-about">
            <p>{operatingModelDescription.trim() || 'No description added yet.'}</p>
            <small>Ask an owner or manager if you need to edit business details.</small>
          </div>
        )}
      </section>

      {/* Unified action bar */}
      <div className="bp-action-bar">
        <span className="bp-action-status" aria-live="polite">
          {busy
            ? 'Applying changes…'
            : hasChanges
              ? 'Unsaved changes'
              : 'All changes saved'}
        </span>
        <div className="bp-action-buttons">
          {quickBusinessProfile ? (
            <Link className="button button-light bp-inline-btn" to="/workspace">
              Skip for now
            </Link>
          ) : hasChanges ? (
            <button
              type="button"
              className="button button-light bp-inline-btn"
              disabled={busy}
              onClick={handleDiscard}
            >
              Discard
            </button>
          ) : null}
          <button
            type="submit"
            className="button button-dark bp-inline-btn"
            disabled={busy || !hasChanges}
          >
            {busy
              ? 'Saving…'
              : quickBusinessProfile
                ? 'Save and return to Home'
                : 'Save business profile'}
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
    </form>
  );
}
