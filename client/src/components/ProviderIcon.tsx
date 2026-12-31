import africasTalking from '@/assets/tool-logos/africas-talking.png';
import deye from '@/assets/tool-logos/deye.png';
import growatt from '@/assets/tool-logos/growatt.png';
import mcp from '@/assets/tool-logos/mcp.svg';
import pawapay from '@/assets/tool-logos/pawapay.png';
import victron from '@/assets/tool-logos/victron.svg';
import whatsapp from '@/assets/tool-logos/whatsapp.svg';

type Props = { providerKey: string };

// Each company's own logo, unaltered, used only to show which tool this is. Sources: client/src/assets/tool-logos/README.md.
const LOGOS: Record<string, { src: string; name: string }> = {
  AFRICAS_TALKING_SMS: { src: africasTalking, name: 'Africa’s Talking' },
  DEYE_CLOUD: { src: deye, name: 'Deye' },
  GROWATT: { src: growatt, name: 'Growatt' },
  MCP_APP: { src: mcp, name: 'Connected app' },
  PAWAPAY_MOBILE_MONEY: { src: pawapay, name: 'pawaPay' },
  VICTRON_VRM: { src: victron, name: 'Victron' },
  WHATSAPP_BUSINESS: { src: whatsapp, name: 'WhatsApp' },
};
export const hasProviderLogo = (providerKey: string) => providerKey === 'MICROSOFT_365' || providerKey === 'GOOGLE_WORKSPACE' || providerKey in LOGOS;

export default function ProviderIcon({ providerKey }: Props) {
  if (providerKey==='MICROSOFT_365') return <span className="provider-mark provider-mark-google" aria-label="Microsoft"><svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#f25022" d="M4 4h19v19H4z"/><path fill="#7fba00" d="M25 4h19v19H25z"/><path fill="#00a4ef" d="M4 25h19v19H4z"/><path fill="#ffb900" d="M25 25h19v19H25z"/></svg></span>;
  if (providerKey === 'GOOGLE_WORKSPACE') return <span className="provider-mark provider-mark-google" aria-label="Google"><svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11c-.5 2.5-1.9 4.6-4.1 6v5h6.6c3.9-3.6 6.1-8.8 6.1-14.7z"/><path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-6.6-5c-1.8 1.2-4.1 1.9-6.9 1.9-5.3 0-9.8-3.6-11.4-8.4H5.8v5.2C9.2 39.5 16 44 24 44z"/><path fill="#FBBC05" d="M12.6 27.7c-.4-1.2-.7-2.4-.7-3.7s.3-2.5.7-3.7v-5.2H5.8C4.4 17.9 3.6 20.9 3.6 24s.8 6.1 2.2 8.9l6.8-5.2z"/><path fill="#EA4335" d="M24 9.6c3 0 5.7 1 7.8 3.1l5.9-5.9C34.1 3.5 29.5 1.6 24 1.6c-8 0-14.8 4.5-18.2 11.1l6.8 5.2c1.6-4.8 6.1-8.3 11.4-8.3z"/></svg></span>;
  if (providerKey in LOGOS) return <span className="provider-mark provider-mark-logo"><img src={LOGOS[providerKey].src} alt={LOGOS[providerKey].name} draggable={false}/></span>;
  return <span className="provider-mark provider-mark-lenco" aria-label={providerKey === 'LENCO_MOBILE_MONEY' ? 'Lenco' : providerKey}>{providerKey === 'LENCO_MOBILE_MONEY' ? 'L' : '•'}</span>;
}
