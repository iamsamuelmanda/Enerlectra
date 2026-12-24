import { useEffect, useState } from 'react';
import { ArrowRight, CircleDollarSign, MessagesSquare, Plug, Smartphone } from 'lucide-react';
import { getActiveOrganizationId } from '@/lib/api';
import { getConnectorJobs, type ConnectorJob, type ConnectorJobTool } from '@/lib/operational-api';
import ProviderIcon from './ProviderIcon';

const STATE: Record<ConnectorJobTool['state'], string> = {
  NOT_CONNECTED: 'Ready to connect', SETTING_UP: 'Setup incomplete', TESTING: 'Connected for testing',
  CONNECTED: 'Connected, not used yet', WORKING: 'Working', NEEDS_ATTENTION: 'Needs attention',
};
const NAMES: Record<string, string> = {
  GOOGLE_WORKSPACE: 'Google Workspace', WHATSAPP_BUSINESS: 'WhatsApp Business',
  PAWAPAY_MOBILE_MONEY: 'pawaPay', AFRICAS_TALKING_SMS: 'Africa’s Talking SMS',
  PHONE_SMS_GATEWAY: 'Your business phone (SMS)', MCP_APP: 'Connected apps',
};
const day = (iso?: string | null) => iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null;
const stateText = (tool: ConnectorJobTool) => {
  const worked = day(tool.lastWorkedAt);
  if (tool.state === 'WORKING' && worked) return 'Working · last worked ' + worked;
  if (tool.state === 'CONNECTED' && worked) return 'Connected · last worked ' + worked;
  return tool.state === 'WORKING' ? STATE.CONNECTED : STATE[tool.state] ?? 'Status unverified';
};
const CAPABILITY_NAMES: Record<string,string> = {
  'whatsapp-business':'Customer messages and support replies',
  'pawapay':'Mobile money collections',
  'africas-talking-sms':'Send customer SMS',
  'business-phone':'Send and receive business SMS',
  'mcp-app':'Manage connected app tools',
  'gmail':'Gmail',
  'gmail-send':'Gmail',
  'google-sheets':'Google Sheets',
};
const HELP_EMAIL = 'hello@enerlectra.com';
type ProviderGroup = { providerKey: string; name: string; tools: ConnectorJobTool[] };
function providerGroups(jobs: ConnectorJob[]): ProviderGroup[] {
  const groups = new Map<string, ProviderGroup>();
  for (const job of jobs) for (const tool of job.tools) {
    const key = tool.providerKey;
    if (!key || tool.status !== 'AVAILABLE') continue;
    const group = groups.get(key) ?? { providerKey: key, name: NAMES[key] ?? tool.name, tools: [] };
    if (!group.tools.some(item => item.key === tool.key)) group.tools.push(tool);
    groups.set(key, group);
  }
  return Array.from(groups.values()).sort((a, b) =>
    Number(a.tools.every(t => t.state === 'NOT_CONNECTED')) - Number(b.tools.every(t => t.state === 'NOT_CONNECTED')));
}
function ToolIcon({ providerKey }: { providerKey: string }) {
  if (providerKey === 'GOOGLE_WORKSPACE' || providerKey === 'WHATSAPP_BUSINESS') return <ProviderIcon providerKey={providerKey}/>;
  if (providerKey === 'PAWAPAY_MOBILE_MONEY') return <CircleDollarSign size={24}/>;
  if (providerKey === 'PHONE_SMS_GATEWAY') return <Smartphone size={24}/>;
  if (providerKey === 'AFRICAS_TALKING_SMS') return <MessagesSquare size={24}/>;
  return <Plug size={24}/>;
}

/** Single source of truth for the settings directory. Native work stays on
 * the relevant customer, case, payment, quote or equipment record. */
export default function ConnectorJobs({ organizationId, onOpenProvider, onShown }: {
  organizationId: string; onOpenProvider: (providerKey: string) => void;
  onShown?: (providers: string[] | null) => void;
}) {
  const [jobs, setJobs] = useState<ConnectorJob[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setJobs(null); setFailed(false);
    getConnectorJobs().then(result => {
      if (!current || getActiveOrganizationId() !== organizationId) return;
      if (result?.organizationId !== organizationId || !Array.isArray(result.jobs)) {
        setFailed(true); onShown?.(null); return;
      }
      setJobs(result.jobs);
      onShown?.(providerGroups(result.jobs).map(group => group.providerKey));
    }).catch(() => { if (current) { setFailed(true); onShown?.(null); } });
    return () => { current = false; };
  }, [organizationId, attempt, onShown]);

  if (failed) return <div className="tools-state" role="alert"><strong>Couldn't load available tools.</strong><p>Manage your existing connections below, or try again.</p><button className="button button-light" type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>;
  if (!jobs) return <p className="muted" role="status">Loading available tools…</p>;
  const groups = providerGroups(jobs);
  return <section className="tools-directory" aria-labelledby="tools-directory-title">
    <header className="tools-directory-header">
      <div><h2 id="tools-directory-title">Connections</h2><p>Manage the services your business uses.</p></div>
    </header>
    {!groups.length && <p className="tools-state">No additional tools are available for this workspace right now.</p>}
    <div className="tools-directory-list">
      {groups.map(group => {
        const connected = group.tools.some(tool => tool.state !== 'NOT_CONNECTED');
        const assisted = group.tools.every(tool => tool.setup !== 'ONE_TAP');
        const action = connected ? 'Manage' : assisted ? 'Start setup' : 'Connect';
        return <article className="tools-directory-row" key={group.providerKey} aria-label={group.name}>
          <div className="tools-directory-icon" aria-hidden="true"><ToolIcon providerKey={group.providerKey}/></div>
          <div className="tools-directory-body">
            <h3>{group.name}</h3>
            <ul className="tools-capabilities">{group.tools.filter(tool=>tool.key!=='gmail-send').map(tool => {
              const send=tool.key==='gmail'?group.tools.find(item=>item.key==='gmail-send'):undefined;
              const status=tool.key==='gmail'&&send&&tool.state!=='NOT_CONNECTED'&&tool.state!=='NEEDS_ATTENTION'
                ? (send.state==='NEEDS_ATTENTION'?'Sending needs attention':send.state==='WORKING'||send.state==='CONNECTED'?'Read and send':'Read only · sending not enabled')
                : stateText(tool);
              return <li key={tool.key}><div className="tools-capability-title">
                <strong>{CAPABILITY_NAMES[tool.key] ?? tool.name}</strong><span className={'tools-state-label state-' + tool.state.toLowerCase()}>{status}</span>
              </div></li>;
            })}</ul>
            <details className="tools-setup-details"><summary>{connected ? 'What this connection does' : 'What you’ll need'}</summary>
              {group.tools.map(tool => <div key={tool.key} className="tools-detail">
                <p>{tool.adds}</p>
                {tool.whoPays && <p className="tools-cost">{tool.whoPays}</p>}
                {!connected && tool.steps.length > 0 && <ol>{tool.steps.map(step => <li key={step}>{step}</li>)}</ol>}
              </div>)}
              {assisted && !group.tools.every(tool => tool.state === 'WORKING' || tool.state === 'CONNECTED') && <a className="tools-help" href={'mailto:' + HELP_EMAIL + '?subject=' + encodeURIComponent('Help me set up ' + group.tools[0].name)}>We’ll help you set it up</a>}
            </details>
          </div>
          <button type="button" className="tools-directory-action" aria-label={action + ' ' + group.name} onClick={() => onOpenProvider(group.providerKey)}>{action}<ArrowRight size={15} aria-hidden="true"/></button>
        </article>;
      })}
    </div>
  </section>;
}
