import { useSyncExternalStore } from 'react';
import { Appearance, Platform, useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { EMBEDDED } from '@/lib/embed';

export type ThemePreference = 'system' | 'light' | 'dark';
const KEY = 'ewb-vendor-v1:theme';
const listeners = new Set<() => void>();
let current: ThemePreference = 'system';

const isPreference = (value: unknown): value is ThemePreference => value === 'light' || value === 'dark' || value === 'system';

function apply(value: ThemePreference) {
  try {
    // 'unspecified' hands control back to the OS appearance.
    Appearance.setColorScheme?.(value === 'system' ? 'unspecified' : value);
  } catch {
    // Older runtimes (and some web builds) cannot override appearance.
  }
}

function use(value: ThemePreference) {
  current = value;
  apply(value);
  listeners.forEach((listener) => listener());
}

/** Inside the website its own choice counts, light until one is made: kept under this key by src/webapp/theme.ts there. */
const SITE_KEY = 'ewayeasy-web:theme';
const siteChoice = (): ThemePreference => {
  try {
    const stored = window.localStorage.getItem(SITE_KEY);
    return isPreference(stored) ? stored : 'light';
  } catch {
    return 'light';
  }
};

export async function loadThemePreference() {
  if (EMBEDDED) {
    use(siteChoice());
    // The browser tells this frame when the page around it saves another choice.
    window.addEventListener('storage', (event) => { if (event.key === SITE_KEY) use(siteChoice()); });
    return current;
  }
  try {
    const stored = await AsyncStorage.getItem(KEY);
    if (isPreference(stored)) current = stored;
  } catch {
    current = 'system';
  }
  apply(current);
  return current;
}

export async function setThemePreference(value: ThemePreference) {
  use(value);
  await AsyncStorage.setItem(KEY, value).catch(() => undefined);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export function useThemePreference() {
  return useSyncExternalStore(subscribe, () => current, () => current);
}

/** A browser cannot be told which appearance to use (Appearance.setColorScheme does nothing there), so the choice is taken here. */
function useWebScheme() {
  const system = useColorScheme();
  const chosen = useThemePreference();
  return chosen === 'system' ? system : chosen;
}
/** Light or dark, as shown now. */
export const useScheme: () => ReturnType<typeof useColorScheme> = Platform.OS === 'web' ? useWebScheme : useColorScheme;
