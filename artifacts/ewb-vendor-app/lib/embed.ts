import { Platform } from 'react-native';

/**
 * Whether this is the web app shown inside the website (ewayeasy.in/app), which has its own menu, sign-in, account and
 * subscription pages: the tab bar and the account button are then left out (see components/WebsiteBridge). Never on a phone.
 */
export const EMBEDDED = Platform.OS === 'web' && typeof window !== 'undefined' && window.parent !== window;

/**
 * A page and its frame share one browser history: the app's back arrow would take the website back when that was the
 * last to move, and the browser's Back would change the screen here instead of the page. So here the history is the
 * app's own: the same calls, kept in a list, and the browser sees one entry. Runs once, before the router starts.
 */
if (EMBEDDED) {
  const { history } = window;
  const replace = history.replaceState.bind(history);
  const entries = [{ state: history.state as unknown, url: window.location.href }];
  let at = 0;
  const set = (state: unknown, url?: string | URL | null) => {
    replace(state, '', url);
    entries[at] = { state, url: window.location.href };
  };
  const go = (by = 0) => {
    const next = at + by;
    if (!by || !entries[next]) return;
    setTimeout(() => {
      at = next;
      replace(entries[at]!.state, '', entries[at]!.url);
      window.dispatchEvent(new PopStateEvent('popstate', { state: entries[at]!.state }));
    });
  };
  Object.assign(history, {
    pushState: (state: unknown, _title: string, url?: string | URL | null) => {
      at += 1;
      entries.length = at;
      set(state, url);
    },
    replaceState: (state: unknown, _title: string, url?: string | URL | null) => set(state, url),
    go,
    back: () => go(-1),
    forward: () => go(1),
  });
}
