import { useEffect, useState } from 'react';

const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const b64ToBytes = (b64) => {
  const raw = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// state: 'hidden' | 'install-ios' | 'off' | 'on' | 'denied' | 'busy'
export default function Notify() {
  const [state, setState] = useState('hidden');
  const [error, setError] = useState(null);

  useEffect(() => {
    (async () => {
      // iOS only allows web push for apps added to the home screen.
      if (isIos() && !isStandalone()) return setState('install-ios');
      if (!pushSupported()) return;
      // Hide the whole feature when the server has no VAPID keys.
      const k = await fetch('/api/push/key').catch(() => null);
      if (!k?.ok) return;
      if (Notification.permission === 'denied') return setState('denied');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) return setState('off');
      // Only show "active" if the server really has this device; otherwise the browser subscription is stale.
      const r = await post('/api/push/status', { endpoint: sub.endpoint }).catch(() => null);
      const { subscribed } = r?.ok ? await r.json() : {};
      if (r?.ok && !subscribed) await sub.unsubscribe().catch(() => {});
      setState(subscribed ? 'on' : 'off');
    })().catch(() => {});
  }, []);

  // Must run from a tap: iOS refuses the permission prompt otherwise, and it converts better too.
  const enable = async () => {
    setState('busy');
    setError(null);
    try {
      if ((await Notification.requestPermission()) !== 'granted') return setState('denied');
      const { key } = await (await fetch('/api/push/key')).json();
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
      const r = await post('/api/push/subscribe', sub.toJSON());
      if (!r.ok) {
        await sub.unsubscribe().catch(() => {}); // don't leave a browser subscription the server rejected
        const full = r.status === 503 && (await r.json().catch(() => ({}))).error === 'limit';
        throw new Error(full ? 'full' : `HTTP ${r.status}`);
      }
      setState('on'); // only after the server confirmed
    } catch (e) {
      setError(e.message === 'full' ? 'מכסת המנויים לתזכורות התמלאה כרגע' : 'לא הצלחנו להפעיל תזכורות');
      setState('off');
    }
  };

  const disable = async () => {
    setState('busy');
    setError(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        // Server first: if it fails we stay "on", because the server would keep sending.
        const r = await post('/api/push/unsubscribe', { endpoint: sub.endpoint });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        await sub.unsubscribe();
      }
      setState('off');
    } catch {
      setError('לא הצלחנו לבטל את התזכורת');
      setState('on');
    }
  };

  if (state === 'hidden') return null;
  return (
    <>
      {(state === 'off' || state === 'busy') && (
        <button className="bell" onClick={enable} disabled={state === 'busy'}>
          🔔 תזכורת בוקר
        </button>
      )}
      {state === 'on' && (
        <button className="bell on" onClick={disable} aria-label="תזכורת בוקר פעילה, לחצו לביטול">
          🔔 תזכורת פעילה · ביטול
        </button>
      )}
      {state === 'install-ios' && (
        <p className="notice header-notice">
          כדי לקבל תזכורת בוקר: לחצו על <svg className="share-icon" viewBox="0 0 24 24" aria-label="שיתוף" role="img"><path d="M12 3v12M8 7l4-4 4 4M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg> שיתוף ואז "הוסף למסך הבית", ופתחו את האפליקציה משם.
        </p>
      )}
      {state === 'denied' && (
        <p className="notice header-notice">ההתראות חסומות. אפשר להפעיל אותן בהגדרות הדפדפן או המכשיר.</p>
      )}
      {error && <p className="notice error header-notice">{error}</p>}
    </>
  );
}
