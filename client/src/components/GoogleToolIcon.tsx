import { Mail, Table2 } from 'lucide-react';
import './google-tool-icon.css';

// Neutral action icons: official Google product marks require Google’s brand-use approval.
export default function GoogleToolIcon({ tool }: { tool: 'gmail' | 'sheets' }) {
  const Icon = tool === 'gmail' ? Mail : Table2;
  return <Icon className="google-tool-icon" size={19} strokeWidth={1.8} aria-hidden="true" focusable="false"/>;
}
