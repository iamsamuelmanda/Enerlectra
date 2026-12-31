import { useEffect, useState } from 'react';
import { ArrowRight, Plug, Smartphone } from 'lucide-react';
import { getActiveOrganizationId } from '@/lib/api';
import { getConnectorJobs, type ConnectorJob, type ConnectorJobTool } from '@/lib/operational-api';
import GoogleToolIcon, { type GoogleTool } from './GoogleToolIcon';
import ProviderIcon, { hasProviderLogo } from './ProviderIcon';

const STATE: Record<ConnectorJobTool['state'], string> = {
  NOT_CONNECTED: 'Not connected', SETTING_UP: 'Setup not finished', TESTING: 'Connected for testing',
  CONNECTED: 'Connected, not used yet', WORKING: 'Working', NEEDS_ATTENTION: 'Needs attention',
};
const NAMES: Record<string, string> = {
  GOOGLE_WORKSPACE: 'Google', WHATSAPP_BUSINESS: 'WhatsApp Business',
  PAWAPAY_MOBILE_MONEY: 'pawaPay', AFRICAS_TALKING_SMS: 'Africa’s Talking SMS',
  PHONE_SMS_GATEWAY: 'Your business phone (SMS)', MCP_APP: 'Connected apps',
  VICTRON_VRM: 'Victron', DEYE_CLOUD: 'Deye', SOLARMAN: 'SOLARMAN', DIGITAX: 'DigiTax',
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
  'victron-vrm':'Faults from Victron systems',
  'deye-cloud':'Faults from Deye inverters',
  'solarman':'Faults from SOLARMAN plants',
  'digitax':'Tax invoices for ZRA',
  'gmail':'Gmail · read messages',
  'gmail-send':'Gmail · send and reply',
  'google-calendar':'Google Calendar · visits and events',
  'google-sheets':'Google Sheets · chosen files',
};
const GOOGLE_TOOLS: Record<string, GoogleTool> = { gmail: 'gmail', 'gmail-send': 'gmail', 'google-calendar': 'calendar', 'google-sheets': 'sheets' };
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
  return Array.from(groups.values());
}
type Section = 'ATTENTION' | 'IN_USE' | 'ADD';
/** One optional part left off (such as sending email) doesn't make a working tool look broken. */
function sectionFor(group: ProviderGroup): Section {
  const states = group.tools.map(tool => tool.state);
  if (states.includes('NEEDS_ATTENTION')) return 'ATTENTION';
  if (states.some(state => state === 'WORKING' || state === 'CONNECTED' || state === 'TESTING')) return 'IN_USE';
  return states.includes('SETTING_UP') ? 'ATTENTION' : 'ADD';
}
const SECTIONS: Array<{ key: Section; title: string }> = [
  { key: 'ATTENTION', title: 'Needs attention' }, { key: 'IN_USE', title: 'In use' }, { key: 'ADD', title: 'Add a tool' },
];
function nextStep(section: Section, tools: ConnectorJobTool[]): string {
  const signIn = tools.some(tool => tool.setup === 'ONE_TAP');
  if (section === 'IN_USE') return 'Manage';
  if (section === 'ADD') return signIn ? 'Connect' : 'Start setup';
  if (tools.some(tool => tool.state === 'NEEDS_ATTENTION')) return 'Fix';
  return signIn ? 'Finish sign-in' : 'Finish setup';
}
function ToolIcon({ providerKey }: { providerKey: string }) {
  if (hasProviderLogo(providerKey)) return <ProviderIcon providerKey={providerKey}/>;
  // The business's own phone has no maker's logo.
  if (providerKey === 'PHONE_SMS_GATEWAY') return <Smartphone size={24}/>;
  return <Plug size={24}/>;
}

/** Single source of truth for the settings directory. Native work stays on
 * the relevant customer, case, payment, quote or equipment record. */
export default function ConnectorJobs({ organizationId, onOpenProvider, onShown, problemFor }: {
  organizationId: string; onOpenProvider: (providerKey: string) => void;
  onShown?: (providers: string[] | null) => void;
  problemFor?: (connectionId: string | null) => string | null;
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
  const inUse = groups.some(group => sectionFor(group) !== 'ADD');
  return <section className="tools-directory" aria-label="Connections">
    {!groups.length && <p className="tools-state">No additional tools are available for this workspace right now.</p>}
    {groups.length > 0 && !inUse && <p className="tools-directory-intro">Connecting a tool is optional. You can add customers, record payments and upload files without one.</p>}
    {SECTIONS.map(({ key: section, title }) => {
      const rows = groups.filter(group => sectionFor(group) === section);
      return rows.length > 0 && <div className="tools-directory-section" key={section}>
        <h2>{title}</h2>
        <div className="tools-directory-list">{rows.map(group => {
          const action = nextStep(section, group.tools);
          const failing = group.tools.find(tool => tool.state === 'NEEDS_ATTENTION');
          const problem = failing && (problemFor?.(failing.connectionId) ?? 'This isn’t working right now. Open it to check the connection.');
          const showSteps = section === 'ADD' || (section === 'ATTENTION' && !failing);
          const assisted = group.tools.every(tool => tool.setup !== 'ONE_TAP');
          return <article className="tools-directory-row" key={group.providerKey} aria-label={group.name}>
            <div className="tools-directory-icon" aria-hidden="true"><ToolIcon providerKey={group.providerKey}/></div>
            <div className="tools-directory-body">
              <h3>{group.name}</h3>
              <ul className="tools-capabilities">{group.tools.map(tool => <li key={tool.key}>
                <div className="tools-capability-title">{GOOGLE_TOOLS[tool.key] && <GoogleToolIcon tool={GOOGLE_TOOLS[tool.key]}/>}<strong>{CAPABILITY_NAMES[tool.key] ?? tool.name}</strong>{section !== 'ADD' && (section === 'IN_USE' && tool.state === 'SETTING_UP'
                  ? <span className="tools-state-label">Not turned on</span>
                  : <span className={'tools-state-label state-' + tool.state.toLowerCase()}>{stateText(tool)}</span>)}</div>
              </li>)}</ul>
              {problem && <p className="tools-problem">{problem}</p>}
              <details className="tools-setup-details"><summary>{showSteps ? 'What you’ll need' : 'What this connection does'}</summary>
                {group.tools.map(tool => <div key={tool.key} className="tools-detail">
                  <p>{tool.adds}</p>
                  {tool.whoPays && <p className="tools-cost">{tool.whoPays}</p>}
                  {showSteps && tool.steps.length > 0 && <ol>{tool.steps.map(step => <li key={step}>{step}</li>)}</ol>}
                </div>)}
                {assisted && !group.tools.every(tool => tool.state === 'WORKING' || tool.state === 'CONNECTED') && <a className="tools-help" href={'mailto:' + HELP_EMAIL + '?subject=' + encodeURIComponent('Help me set up ' + group.tools[0].name)}>We’ll help you set it up</a>}
              </details>
            </div>
            <button type="button" className={'tools-directory-action' + (section === 'ATTENTION' ? ' is-next' : '')} aria-label={action + ' ' + group.name} onClick={() => onOpenProvider(group.providerKey)}>{action}<ArrowRight size={15} aria-hidden="true"/></button>
          </article>;
        })}</div>
      </div>;
    })}
  </section>;
}
