import { useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { phoneAlertState, turnOffPhoneAlerts, turnOnPhoneAlerts, type PhoneAlertState } from '@/lib/phone-alerts';

/** Lets someone who does visits hear about them while Enerlectra is closed. Shows nothing if it can't work here. */
export default function PhoneAlerts({ offerOnly = false }: { offerOnly?: boolean }) {
  const [state, setState] = useState<PhoneAlertState>('UNAVAILABLE');
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notAllowed, setNotAllowed] = useState(false);
  useEffect(() => {
    let live = true;
    phoneAlertState().then(result => { if (live) { setState(result.state); setKey(result.publicKey); } }).catch(() => { /* Nothing to offer. */ });
    return () => { live = false; };
  }, []);
  const change = async () => {
    setBusy(true); setFailed(false); setNotAllowed(false);
    try {
      if (state === 'ON') { await turnOffPhoneAlerts(); setState('OFF'); } else if (key) { const next = await turnOnPhoneAlerts(key); setState(next); setNotAllowed(next === 'OFF'); }
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  if (state === 'UNAVAILABLE' || (offerOnly && state !== 'OFF')) return null;
  return <div className="phone-alerts">
    {state === 'IPHONE_HOME_SCREEN' ? <p>To get visit alerts on this iPhone, tap Share, then Add to Home Screen, and open Enerlectra from there.</p>
      : state === 'BLOCKED' ? <p>This browser is blocking alerts from Enerlectra. Allow notifications for this site in the browser’s settings, then come back.</p>
      : <><button type="button" className="button button-light" disabled={busy} onClick={() => void change()}><Smartphone size={16} aria-hidden="true" /> {state === 'ON' ? 'Turn off alerts on this device' : 'Alert me on this device'}</button>
        <p>{state === 'ON' ? 'This device alerts you about your visits, even when Enerlectra is closed.' : 'Hear about new and changed visits even when Enerlectra is closed.'}</p></>}
    {notAllowed && <p role="status">Alerts are still off. Choose Allow when your phone or browser asks.</p>}
    {failed && <p role="alert">That didn’t work. Check your connection and try again.</p>}
  </div>;
}
