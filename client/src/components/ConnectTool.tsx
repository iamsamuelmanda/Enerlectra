import { Link } from 'react-router-dom';
import { Plug } from 'lucide-react';
import { connectionSettingsPath, type ConnectProvider } from '@/lib/connection-return';

/** Tools are set up in Settings only. Everywhere else just points to the right place there. */
export default function ConnectTool({ label, provider, signIn, className = 'button button-light' }: { label: string; provider?: ConnectProvider; /** Go straight to Google when it only needs a new sign-in. */ signIn?: boolean; className?: string }) {
  return <Link className={className} to={connectionSettingsPath(provider, signIn)}><Plug size={16} aria-hidden="true" /> {label}</Link>;
}
