import gmail from '@/assets/tool-logos/gmail.svg';
import calendar from '@/assets/tool-logos/google-calendar.svg';
import sheets from '@/assets/tool-logos/google-sheets.svg';
import './google-tool-icon.css';

export type GoogleTool = 'gmail' | 'sheets' | 'calendar';
const LOGOS: Record<GoogleTool, string> = { gmail, sheets, calendar };

/** Google's own product logo. The name is always written beside it, so it is decoration to a screen reader. */
export default function GoogleToolIcon({ tool }: { tool: GoogleTool }) {
  return <img className="google-tool-icon" src={LOGOS[tool]} alt="" width={20} height={20} draggable={false}/>;
}
