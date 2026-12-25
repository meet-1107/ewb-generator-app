import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

/** Categories and sub categories hidden in the product list, kept on this phone for each account. */
const KEY = 'ewb-vendor-v1:closed-groups:';
const NONE: ReadonlySet<string> = new Set();
const saved = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useClosedGroups(scope: string | null) {
  const closed = useSyncExternalStore(subscribe, () => (scope ? saved.get(scope) : undefined) ?? NONE);

  useEffect(() => {
    if (!scope || saved.has(scope)) return;
    void AsyncStorage.getItem(KEY + scope).then((raw) => {
      const ids: unknown = raw ? JSON.parse(raw) : [];
      // Changed while it was being read: what the user just did stays.
      if (saved.has(scope) || !Array.isArray(ids)) return;
      saved.set(scope, new Set(ids.filter((id): id is string => typeof id === 'string')));
      emit();
    }).catch(() => undefined);
  }, [scope]);

  /** Hides or shows these categories / sub categories. */
  const setClosed = useCallback((ids: string[], hide: boolean) => {
    if (!scope) return;
    const next = new Set(saved.get(scope) ?? NONE);
    for (const id of ids) if (hide) next.add(id); else next.delete(id);
    saved.set(scope, next);
    emit();
    void AsyncStorage.setItem(KEY + scope, JSON.stringify([...next])).catch(() => undefined);
  }, [scope]);

  return { closed, setClosed };
}

/** Signing out clears this phone: the names of hidden categories go too. */
export async function clearClosedGroups(scope: string) {
  saved.delete(scope);
  emit();
  await AsyncStorage.removeItem(KEY + scope).catch(() => undefined);
}
