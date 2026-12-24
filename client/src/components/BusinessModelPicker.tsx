import { ArrowRight, Check, Plus } from 'lucide-react';
import { BUSINESS_MODELS, recommendedWorkAreas, type BusinessModelKey } from '@/lib/business-models';
import './business-model.css';

type Props = {
  selected: BusinessModelKey[];
  onChange: (next: BusinessModelKey[]) => void;
  /** Work areas the workspace offers, as [key, label]. */
  workAreas: readonly (readonly [string, string])[];
  /** Work areas already switched on. */
  enabled: readonly string[];
  busy: boolean;
  onTurnOn: (keys: string[]) => void;
};

export default function BusinessModelPicker({ selected, onChange, workAreas, enabled, busy, onTurnOn }: Props) {
  const offered = workAreas.map(([key]) => key);
  const recommended = recommendedWorkAreas(selected, offered);
  const missing = recommended.filter(key => !enabled.includes(key));
  const label = (key: string) => workAreas.find(([item]) => item === key)?.[1] ?? key;
  const toggle = (key: BusinessModelKey) => onChange(selected.includes(key) ? selected.filter(item => item !== key) : [...selected, key]);

  return <section className="business-models" aria-labelledby="business-models-heading">
    <h2 id="business-models-heading">What kind of energy business do you run?</h2>
    <p className="muted">Choose all that apply. We’ll suggest the work areas to turn on. You can change them any time in Settings › Work areas.</p>
    <div className="business-model-list">
      {BUSINESS_MODELS.map(model => {
        const on = selected.includes(model.key);
        return <button type="button" key={model.key} className={on ? 'capability enabled' : 'capability'} aria-pressed={on} disabled={busy} onClick={() => toggle(model.key)}>
          <span>{on ? <Check size={14}/> : <Plus size={14}/>}</span>
          <span className="capability-copy"><b>{model.label}</b><small>{model.description}</small></span>
        </button>;
      })}
    </div>
    {recommended.length > 0 && <div className="business-model-plan" aria-live="polite">
      <h3>Work areas for this business</h3>
      <ul>
        {recommended.map(key => <li key={key}><span>{label(key)}</span><small>{enabled.includes(key) ? 'Already on' : 'Will be turned on'}</small></li>)}
      </ul>
      {missing.length > 0
        ? <>
          <button type="button" className="button button-dark" disabled={busy} onClick={() => onTurnOn(missing)}>
            {busy ? 'Turning on…' : `Turn on ${missing.length} work ${missing.length === 1 ? 'area' : 'areas'}`} <ArrowRight size={16} aria-hidden="true"/>
          </button>
          <p className="muted">This saves your business type too. It doesn’t switch anything off, invite anyone or connect a tool.</p>
        </>
        : <p className="muted">All of these are already on.</p>}
    </div>}
  </section>;
}
