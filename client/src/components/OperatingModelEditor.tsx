import { Plus, Trash2 } from 'lucide-react';
import type { OperatingActivity } from '@/lib/operating-model';

type Props = {
  value: OperatingActivity[];
  onChange: (next: OperatingActivity[]) => void;
  namesOnly?: boolean;
};

export default function OperatingModelEditor({ value, onChange, namesOnly = false }: Props) {
  const update = (id: string, field: keyof Omit<OperatingActivity, 'id'>, nextValue: string) => {
    onChange(value.map(activity => activity.id === id ? { ...activity, [field]: nextValue } : activity));
  };

  const add = () => onChange([...value, {
    id: crypto.randomUUID(),
    name: '',
    services: '',
    accountableTeam: '',
    deliveryPartners: '',
    handoffs: '',
    revenueModel: '',
  }]);

  return <section className="operating-activities">
    <div className="panel-head">
      <div>
        <h3>Lines of business (optional notes)</h3>
        <p className="muted">{namesOnly ? 'Add as many activities as you need. You don’t have to pick a business type.' : 'Optional notes, in your own words, about each line of business: what it delivers, who is responsible and how it is paid for. Your team and Ellie can read them. To switch work areas on, choose your kind of business above.'}</p>
      </div>
      <button className="button button-light" type="button" onClick={add}><Plus size={15}/> Add a line of business</button>
    </div>
    {value.length === 0 && <p className="empty-state">No notes yet. This is optional.</p>}
    {value.map((activity, index) => <fieldset className="panel operating-activity" key={activity.id}>
      <legend>Line of business {index + 1}</legend>
      <label className="field-wrap"><span className="field-label">Activity name</span><input className="field" value={activity.name} onChange={event => update(activity.id, 'name', event.target.value)} placeholder="e.g. Distribute equipment or run a mini-grid" maxLength={120}/></label>
      {!namesOnly && <>
      <label className="field-wrap"><span className="field-label">Products or services delivered</span><textarea className="field textarea" rows={2} value={activity.services} onChange={event => update(activity.id, 'services', event.target.value)} placeholder="What does this activity deliver?"/></label>
      <label className="field-wrap"><span className="field-label">Accountable team or role</span><input className="field" value={activity.accountableTeam} onChange={event => update(activity.id, 'accountableTeam', event.target.value)} placeholder="e.g. Installation team or Operations manager"/></label>
      <label className="field-wrap"><span className="field-label">External partners</span><textarea className="field textarea" rows={2} value={activity.deliveryPartners} onChange={event => update(activity.id, 'deliveryPartners', event.target.value)} placeholder="Suppliers, subcontractors or delivery partners"/></label>
      <label className="field-wrap"><span className="field-label">Handoffs and dependencies</span><textarea className="field textarea" rows={2} value={activity.handoffs} onChange={event => update(activity.id, 'handoffs', event.target.value)} placeholder="What must happen before or after this activity?"/></label>
      <label className="field-wrap"><span className="field-label">Revenue or payment arrangement</span><input className="field" value={activity.revenueModel} onChange={event => update(activity.id, 'revenueModel', event.target.value)} placeholder="e.g. Upfront, milestone-based, subscription or PAYGo"/></label>
      </>}
      <button className="button button-light" type="button" onClick={() => onChange(value.filter(item => item.id !== activity.id))}><Trash2 size={15}/> Remove</button>
    </fieldset>)}
  </section>;
}
