import { Children, useSyncExternalStore, type ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { HI } from './i18n-hi';

/**
 * App language. English is the default. In Hindi, text shown through TextBlock, field placeholders and tab
 * labels is looked up in the Hindi dictionary by its English wording; anything not in it stays English.
 * Only the screen changes: saved data, invoices, e-way bills and PDFs stay in English.
 */
export type Language = 'en' | 'hi';
export const LANGUAGES: { id: Language; name: string }[] = [
  { id: 'en', name: 'English' },
  { id: 'hi', name: 'हिन्दी (Hindi)' },
];

const KEY = 'ewayeasy:language';
let current: Language = 'en';
const listeners = new Set<() => void>();
const cache = new Map<string, string>();

function apply(language: Language) {
  if (language === current) return;
  current = language;
  cache.clear();
  listeners.forEach((listener) => listener());
}

/** Reads the saved language at start-up (before the splash screen hides). */
export async function loadLanguage() {
  const saved = await AsyncStorage.getItem(KEY).catch(() => null);
  if (saved === 'en' || saved === 'hi') apply(saved);
}

export async function setLanguage(language: Language) {
  apply(language);
  await AsyncStorage.setItem(KEY, language).catch(() => undefined);
}

export const getLanguage = () => current;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Re-renders the component when the language changes. */
export function useLanguage() {
  return useSyncExternalStore(subscribe, getLanguage, getLanguage);
}

// Template keys ("{0} saved", "No {0} yet"): each {n} matches the value that was filled in.
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATTERNS = Object.keys(HI)
  .filter((key) => /\{\d+\}/.test(key) && key.replace(/\{\d+\}/g, '').replace(/[^A-Za-z]/g, '').length >= 3)
  .map((key) => {
    const order: number[] = [];
    const source = key.split(/(\{\d+\})/).map((part) => {
      const slot = /^\{(\d+)\}$/.exec(part);
      if (!slot) return escape(part);
      order.push(Number(slot[1]));
      return '(.*?)';
    }).join('');
    return { regex: new RegExp(`^${source}$`, 's'), order, hindi: HI[key], weight: key.replace(/\{\d+\}/g, '').length };
  })
  .sort((a, b) => b.weight - a.weight);

function lookup(core: string): string | undefined {
  const exact = HI[core];
  if (exact) return exact;
  for (const pattern of PATTERNS) {
    const match = pattern.regex.exec(core);
    if (!match) continue;
    const values: Record<number, string> = {};
    pattern.order.forEach((slot, index) => { values[slot] = match[index + 1]; });
    return pattern.hindi.replace(/\{(\d+)\}/g, (_, slot) => values[Number(slot)] ?? '');
  }
  return undefined;
}

function translate(text: string) {
  const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  if (!/[A-Za-z]{2}/.test(core)) return text;
  const whole = lookup(core);
  if (whole) return lead + whole + trail;
  // "Owner:", "Name *", "Saved." — look the words up without the end mark.
  const marked = /^([\s\S]*?)(\s*[:*.?!…]+)$/.exec(core);
  const words = marked ? lookup(marked[1]) : undefined;
  return words ? lead + words + marked![2] + trail : text;
}

/** The text in the current language. English text is returned as it is. */
// Pass the useLanguage() value as `language`: the React Compiler caches a call by its arguments, so without
// it a screen keeps the old language until it is opened again.
export function tr(text: string, language?: Language): string;
export function tr(text: string | undefined, language?: Language): string | undefined;
export function tr(text: string | undefined, language: Language = current) {
  if (language === 'en' || !text) return text;
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const result = translate(text);
  // Full: drop the oldest fifth, not everything (a full clear made every screen translate again from scratch).
  if (cache.size > 5000) for (const key of [...cache.keys()].slice(0, 1000)) cache.delete(key);
  cache.set(text, result);
  return result;
}

/** Translates the plain-text parts of a Text's children and leaves elements alone. */
export function trChildren(children: ReactNode, language: Language = current): ReactNode {
  if (language === 'en') return children;
  if (typeof children === 'string') return tr(children, language);
  if (!Array.isArray(children)) return children;
  return Children.map(children, (child) => (typeof child === 'string' ? tr(child, language) : child));
}
