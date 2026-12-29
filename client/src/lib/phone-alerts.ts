import { apiGet, apiPost, apiPut } from './api';

const base = '/intelligence/ellie/notifications/phone';
export type PhoneAlertState = 'UNAVAILABLE' | 'IPHONE_HOME_SCREEN' | 'BLOCKED' | 'OFF' | 'ON';

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const subscription = async () => (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription() ?? null;
const bytes = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), letter => letter.charCodeAt(0));

export async function phoneAlertState(): Promise<{ state: PhoneAlertState; publicKey: string | null }> {
  const { publicKey } = await apiGet<{ publicKey: string | null }>(base);
  if (!publicKey) return { state: 'UNAVAILABLE', publicKey: null };
  // An iPhone only allows alerts for a site that was added to the Home Screen.
  if (!supported()) return { state: /iPhone|iPad/.test(navigator.userAgent) ? 'IPHONE_HOME_SCREEN' : 'UNAVAILABLE', publicKey };
  if (Notification.permission === 'denied') return { state: 'BLOCKED', publicKey };
  const current = Notification.permission === 'granted' ? await subscription() : null;
  if (!current) return { state: 'OFF', publicKey };
  // The same phone may have been used by someone else since; it now belongs to whoever is signed in.
  await apiPut(base, { endpoint: current.endpoint });
  return { state: 'ON', publicKey };
}
export async function turnOnPhoneAlerts(publicKey: string): Promise<PhoneAlertState> {
  if (await Notification.requestPermission() !== 'granted') return Notification.permission === 'denied' ? 'BLOCKED' : 'OFF';
  await navigator.serviceWorker.register('/alerts-sw.js', { scope: '/' });
  const registration = await navigator.serviceWorker.ready;
  const device = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) });
  await apiPut(base, { endpoint: device.endpoint });
  return 'ON';
}
/** Also used on sign-out: the next person on this phone must not get this person's alerts. */
export async function turnOffPhoneAlerts() {
  if (!supported()) return;
  const device = await subscription();
  if (!device) return;
  await Promise.allSettled([apiPost(base + '/off', { endpoint: device.endpoint }), device.unsubscribe()]);
}
