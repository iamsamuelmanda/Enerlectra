import { useEffect, useMemo, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { createContractAction, createContractActionWork, listContractActionWork, updateContractAction, type AssignableMember, type ContractAction, type ContractActionWorkLink, type WorkCentreItem } from '@/lib/operational-api';

type Props = {
  contractId: string;
  currentActorId?: string;
  canExecute?: boolean;
  focusedActionId?: string;
  stored: unknown;
  members: AssignableMember[];
  canWrite: boolean;
  canAssign: boolean;
  canCreateWork: boolean;
  canReadWork: boolean;
  customerId?: string;
  siteId?: string;
  onOpenWork: (item: WorkCentreItem) => void;
  onChanged: () => void;
};

function dateLabel(value?: string | null, now = new Date()) {
  if (!value) return 'No due date';
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (!Number.isFinite(date.getTime())) return 'No due date';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const difference = Math.round((date.getTime() - today.getTime()) / 86400000);
  if (difference < 0) return `Overdue by ${Math.abs(difference)} ${Math.abs(difference) === 1 ? 'day' : 'days'}`;
  if (difference === 0) return 'Due today';
  if (difference <= 7) return `Due in ${difference} ${difference === 1 ? 'day' : 'days'}`;
  return `Due ${date.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}`;
}

function isContractAction(value: unknown): value is ContractAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const action = value as Partial<ContractAction>;
  return typeof action.id === 'string' && typeof action.title === 'string'
    && ['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(String(action.status))
    && (action.ownerId === null || typeof action.ownerId === 'string')
    && (action.dueAt === null || typeof action.dueAt === 'string')
    && (action.evidence === undefined || (Array.isArray(action.evidence) && action.evidence.every(item => !!item && typeof item.reference === 'string')));
}

export default function ContractObligations({ currentActorId, canExecute, focusedActionId, contractId, stored, members, canWrite, canAssign, canCreateWork, canReadWork, onOpenWork, onChanged }: Props) {
  const actions = useMemo(() => Array.isArray(stored)
    ? stored.filter(isContractAction)
    : [], [stored]);
  const [showAll,setShowAll]=useState(false);
  useEffect(()=>setShowAll(false),[focusedActionId]);
  const visibleActions=focusedActionId&&!showAll?actions.filter(action=>action.id===focusedActionId):actions;
  const canAct=(action:ContractAction)=>canWrite||(canExecute===true&&action.ownerId===currentActorId);
  const [title, setTitle] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [busyId, setBusyId] = useState('');
  const [editId, setEditId] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editOwnerId, setEditOwnerId] = useState('');
  const [editDueAt, setEditDueAt] = useState('');
  const [completionId, setCompletionId] = useState('');
  const [cancelId, setCancelId] = useState('');
  const [outcome, setOutcome] = useState('');
  const [evidence, setEvidence] = useState('');
  const [workBusyId, setWorkBusyId] = useState('');
  const [workLinks,setWorkLinks]=useState<ContractActionWorkLink[]>([]);
  const [workError,setWorkError]=useState('');
  const [workLoading,setWorkLoading]=useState(canReadWork);
  const [workReload,setWorkReload]=useState(0);
  useEffect(()=>{
    let current=true;setWorkLinks([]);setWorkError('');setWorkLoading(canReadWork);
    if(canReadWork)void listContractActionWork(contractId).then(result=>{if(current)setWorkLinks(result.links);}).catch(()=>{if(current)setWorkError('Related work could not be loaded.');}).finally(()=>{if(current)setWorkLoading(false);});
    return ()=>{current=false;};
  },[contractId,canReadWork,stored,workReload]);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 60000); return () => window.clearInterval(timer); }, []);

  const addAction = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !canWrite) return;
    setBusyId('new');
    try {
      await createContractAction(contractId, { title: title.trim(), ownerId: ownerId || null, dueAt: dueAt || null });
      setTitle(''); setOwnerId(''); setDueAt('');
      toast.success('Contract action added.'); onChanged();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not add this contract action.'); }
    finally { setBusyId(''); }
  };

  const moveAction = async (action: ContractAction, status: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED') => {
    if (status === 'COMPLETED' && completionId !== action.id) { setCompletionId(action.id); return; }
    if (status === 'COMPLETED' && (!outcome.trim() || !evidence.trim())) return;
    setBusyId(action.id);
    try {
      await updateContractAction(contractId, action.id, {
        status,
        ...(status === 'COMPLETED' ? { outcome: outcome.trim(), evidence: [{ type: 'CONTRACT_ACTION', reference: evidence.trim() }] } : {}),
      });
      setCompletionId(''); setOutcome(''); setEvidence('');
      toast.success(status === 'COMPLETED' ? 'Contract action completed.' : status === 'IN_PROGRESS' ? 'Contract action started.' : 'Contract action cancelled.');
      onChanged();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not update this contract action.'); }
    finally { setBusyId(''); }
  };

  const saveActionDetails = async (action: ContractAction) => {
    if (!editTitle.trim()) return;
    setBusyId(action.id);
    try {
      await updateContractAction(contractId, action.id, {
        title: editTitle.trim(), dueAt: editDueAt || null,
        ...(canAssign ? { ownerId: editOwnerId || null } : {}),
      });
      setEditId(''); toast.success('Contract action updated.'); onChanged();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not update this contract action.'); }
    finally { setBusyId(''); }
  };

  const addActionToWork = async (action: ContractAction) => {
    if (!canCreateWork || ['COMPLETED', 'CANCELLED'].includes(action.status)) return;
    setWorkBusyId(action.id);
    try {
      const result = await createContractActionWork(contractId,action.id);
      toast.success('Contract action added to Work.'); onOpenWork(result.work);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not add this action to Work.'); }
    finally { setWorkBusyId(''); }
  };

  return <section className="panel form-stack" aria-label="Contract actions">
    <div><div className="eyebrow">AGREED ACTIONS</div><h4>Contract actions and deadlines</h4><p className="muted">Overdue and upcoming dates are highlighted here for your team.</p></div>
    {canReadWork&&workLoading&&<p className="muted" role="status">Loading related work…</p>}
    {workError&&<div role="alert"><p>{workError}</p><button type="button" className="button button-light" onClick={()=>setWorkReload(value=>value+1)}>Try again</button></div>}
    {actions.length === 0 ? <p className="muted">No tracked actions yet.</p> : <div className="native-work-list">{visibleActions.map(action => <article key={action.id}>
      <div className="native-work-main"><b>{action.title}</b><small>{action.status.replaceAll('_', ' ')} · {dateLabel(action.dueAt, now)} · {action.ownerId===currentActorId?'You':members.find(member => member.actorId === action.ownerId)?.name || (action.ownerId ? 'Assigned team member' : 'Unassigned')}</small>{action.outcome && <p>{action.outcome}</p>}{action.evidence?.map(item => <small key={item.reference}>Evidence: {item.reference}</small>)}</div>
      {canReadWork&&workLinks.filter(link=>link.action_id===action.id).map(link=><div key={link.work.id} className="form-stack"><span>Related work: {link.work.status.replaceAll('_',' ').toLowerCase()}</span><button className="button button-light" type="button" onClick={()=>onOpenWork(link.work)}>Open related work</button><small className="muted">Review the task outcome before recording completion of this agreed action. Changes to the agreement do not rewrite the task.</small></div>)}
      {canReadWork&&canCreateWork&&!workLoading&&!workError&&!workLinks.some(link=>link.action_id===action.id)&&action.status!=='COMPLETED'&&action.status!=='CANCELLED'&&<button className="button button-light" type="button" disabled={workBusyId===action.id} onClick={()=>void addActionToWork(action)}>{workBusyId===action.id?'Adding…':'Add action to Work'}</button>}
      {canWrite && action.status !== 'COMPLETED' && action.status !== 'CANCELLED' && (editId === action.id ? <div className="form-stack"><label className="field-wrap"><span className="field-label">Action</span><input className="field" value={editTitle} onChange={event => setEditTitle(event.target.value)} maxLength={250}/></label><div className="two-fields"><label className="field-wrap"><span className="field-label">Due date</span><input className="field" type="date" value={editDueAt} onChange={event => setEditDueAt(event.target.value)}/></label>{canAssign && <label className="field-wrap"><span className="field-label">Owner</span><select className="field" value={editOwnerId} onChange={event => setEditOwnerId(event.target.value)}><option value="">Unassigned</option>{members.map(member => <option key={member.actorId} value={member.actorId}>{member.label??member.name}</option>)}</select></label>}</div><div className="button-row"><button className="button button-dark" type="button" disabled={busyId === action.id || !editTitle.trim()} onClick={() => void saveActionDetails(action)}>Save changes</button><button className="button button-light" type="button" onClick={() => setEditId('')}>Cancel</button></div></div> : <button className="button button-light" type="button" onClick={() => { setEditId(action.id); setEditTitle(action.title); setEditOwnerId(action.ownerId || ''); setEditDueAt(action.dueAt?.slice(0, 10) || ''); }}>Edit action</button>)}
      {canAct(action) && action.status === 'OPEN' && <button className="button button-light" type="button" disabled={busyId === action.id} onClick={() => void moveAction(action, 'IN_PROGRESS')}>Start</button>}
      {canWrite && action.status !== 'COMPLETED' && action.status !== 'CANCELLED' && (cancelId === action.id ? <div className="button-row"><span className="muted">Cancel this action?</span><button className="button button-light" type="button" disabled={busyId === action.id} onClick={() => { setCancelId(''); void moveAction(action, 'CANCELLED'); }}>Confirm cancellation</button><button className="button button-light" type="button" onClick={() => setCancelId('')}>Keep action</button></div> : <button className="button button-light" type="button" onClick={() => setCancelId(action.id)}>Cancel action</button>)}
      {canAct(action) && action.status === 'IN_PROGRESS' && (completionId === action.id ? <div className="form-stack"><label className="field-wrap"><span className="field-label">What was completed? *</span><textarea className="field" rows={2} value={outcome} onChange={event => setOutcome(event.target.value)} maxLength={2000}/></label><label className="field-wrap"><span className="field-label">Evidence reference *</span><input className="field" value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={300}/></label><div className="button-row"><button className="button button-dark" type="button" disabled={busyId === action.id || !outcome.trim() || !evidence.trim()} onClick={() => void moveAction(action, 'COMPLETED')}>Complete action</button><button className="button button-light" type="button" onClick={() => { setCompletionId(''); setOutcome(''); setEvidence(''); }}>Cancel</button></div></div> : <button className="button button-light" type="button" disabled={busyId === action.id} onClick={() => void moveAction(action, 'COMPLETED')}>Record completion</button>)}
    </article>)}</div>}
    {focusedActionId&&!showAll&&<><button type="button" className="button button-light" onClick={()=>setShowAll(true)}>View all contract actions</button>{visibleActions.length===0&&<p className="muted">This action is no longer in this contract. Review its other actions.</p>}</>}
    {canWrite && !focusedActionId && <form className="form-stack" onSubmit={event => void addAction(event)}>
      <label className="field-wrap"><span className="field-label">New action *</span><input className="field" value={title} onChange={event => setTitle(event.target.value)} maxLength={250} required placeholder="What needs to be done?"/></label>
      <div className="two-fields"><label className="field-wrap"><span className="field-label">Due date</span><input className="field" type="date" value={dueAt} onChange={event => setDueAt(event.target.value)}/></label>{canAssign && <label className="field-wrap"><span className="field-label">Owner</span><select className="field" value={ownerId} onChange={event => setOwnerId(event.target.value)}><option value="">Unassigned</option>{members.map(member => <option key={member.actorId} value={member.actorId}>{member.label??member.name}</option>)}</select></label>}</div>
      <button className="button button-dark" type="submit" disabled={busyId === 'new' || !title.trim()}>{busyId === 'new' ? 'Saving…' : 'Add contract action'}</button>
    </form>}
  </section>;
}
