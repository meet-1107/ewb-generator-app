import { useEffect, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useGlobalSearchParams, usePathname, useSegments, type Href } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { isPurchase } from '@/lib/domain';
import { EMBEDDED } from '@/lib/embed';
import { useAppSelector } from '@/state/app-store';

/** From the website: open `path` in this firm, and `then` on top of it; `sync`: the website just saved something, fetch it first. */
type OpenMessage = { ewayeasy: 'open'; path?: string; then?: string; gstin?: string; sync?: boolean };

/** `edit`: the document asked for is to be changed, not only seen. */
const tell = (message: { ewayeasy: 'screen'; path: string; edit?: boolean } | { ewayeasy: 'saved' }) => window.parent.postMessage(message, window.location.origin);

/**
 * Inside the website an invoice or e-way bill opens in the website's own page (WebsiteBridge says which one was asked
 * for). Its screen stays closed here: the editor saves while it is open, over what is typed there.
 */
export function OpensOnWebsite() {
  const colors = useColors();
  return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}><ActivityIndicator color={colors.primary} /></View>;
}

/**
 * Inside the website (lib/embed): its menu opens the app's screens here, and it hears which screen is open, so it can
 * light the right menu entry and show its own page for the ones it has (dashboard, plans, account…). Both only listen
 * to their own address.
 */
export default function WebsiteBridge() {
  const pathname = usePathname();
  const onTabs = useSegments()[0] === '(tabs)';
  const ready = useAppSelector((store) => store.isHydrated && Boolean(store.business));
  const activeGstin = useAppSelector((store) => store.activeGstin);
  const setActiveGstin = useAppSelector((store) => store.setActiveGstin);
  const syncNow = useAppSelector((store) => store.syncNow);
  const lastSyncAt = useAppSelector((store) => store.lastSyncAt);
  const latest = useRef({ onTabs, activeGstin, setActiveGstin, syncNow });
  latest.current = { onTabs, activeGstin, setActiveGstin, syncNow };

  // A purchase bill opens here (the website has no page for one), so it is told as /purchase/… and not as an invoice.
  const invoiceId = /^\/invoice\/([^/]+)$/.exec(pathname)?.[1];
  const purchase = useAppSelector((store) => Boolean(invoiceId) && store.invoices.some((item) => item.id === invoiceId && isPurchase(item)));
  const path = purchase ? `/purchase/${invoiceId}` : pathname;
  const edit = useGlobalSearchParams<{ edit?: string }>().edit === '1';
  useEffect(() => {
    if (EMBEDDED && ready) tell({ ewayeasy: 'screen', path, edit });
    // Only when another screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, path]);

  // Something went to the account or came from it: the website fetches it too.
  useEffect(() => {
    if (EMBEDDED && ready && lastSyncAt) tell({ ewayeasy: 'saved' });
  }, [ready, lastSyncAt]);

  useEffect(() => {
    if (!EMBEDDED || !ready) return;
    const listen = (event: MessageEvent) => {
      const message = event.data as OpenMessage | null;
      if (event.source !== window.parent || event.origin !== window.location.origin || message?.ewayeasy !== 'open') return;
      void (async () => {
        const app = latest.current;
        if (message.gstin && message.gstin !== app.activeGstin) app.setActiveGstin(message.gstin);
        if (message.sync) await app.syncNow();
        // From a screen on top of the tabs, that one closes: the website's menu does not pile screens up.
        if (message.path) router[app.onTabs ? 'navigate' : 'dismissTo'](message.path as Href);
        if (message.then) router.push(message.then as Href);
      })();
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [ready]);

  return null;
}
