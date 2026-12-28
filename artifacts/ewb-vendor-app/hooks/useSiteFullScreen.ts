import { useEffect, useState } from 'react';
import { EMBEDDED } from '@/lib/embed';

/** `on: false` also comes from the website, when Escape is pressed there or another page opens. */
type FullMessage = { ewayeasy: 'full'; on: boolean };
const tell = (on: boolean) => window.parent.postMessage({ ewayeasy: 'full', on } satisfies FullMessage, window.location.origin);

/** Inside the website: this screen over the whole browser window, above the website's menu and header (its AppScreens.tsx does it). */
export function useSiteFullScreen() {
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!EMBEDDED || !full) return;
    tell(true);
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setFull(false); };
    const listen = (event: MessageEvent) => {
      const message = event.data as FullMessage | null;
      if (event.source === window.parent && event.origin === window.location.origin && message?.ewayeasy === 'full' && !message.on) setFull(false);
    };
    window.addEventListener('keydown', key);
    window.addEventListener('message', listen);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('message', listen);
      tell(false);
    };
  }, [full]);
  return [full, setFull] as const;
}
