import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * One account's data on the device. Android cannot read back a storage row past about 2 MB (a few hundred
 * invoices), so a big account is kept in numbered parts, with a header under the main key saying how many.
 * A small one stays a single row, as before.
 */

/** Characters in one part: at most 3 bytes each when stored, so a part stays near 1 MB. */
export const PART_CHARS = 350_000;
type Header = { storedParts: number; length: number };
const partKey = (key: string, index: number) => `${key}#${index}`;

/** `text` in pieces of `size`, never cutting a two-unit character (an emoji) in half. */
export function splitText(text: string, size = PART_CHARS): string[] {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(text.length, at + size);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && end - at > 1 && last >= 0xd800 && last <= 0xdbff) end -= 1;
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
}

const headerOf = (raw: string | null): Header | null => {
  if (!raw || raw.length > 200 || !raw.startsWith('{"storedParts":')) return null;
  return JSON.parse(raw) as Header;
};
/** How many parts each key has on the device, once known: saving fewer removes the rest. */
const partCounts = new Map<string, number>();

/** Throws when the saved data cannot be read, or is not whole. */
export async function readLocal(key: string): Promise<string | null> {
  const raw = await AsyncStorage.getItem(key);
  const header = headerOf(raw);
  partCounts.set(key, header?.storedParts ?? 0);
  if (!header) return raw;
  const parts: string[] = [];
  // One at a time: together they can be too much for one read.
  for (let index = 0; index < header.storedParts; index += 1) parts.push((await AsyncStorage.getItem(partKey(key, index))) ?? '');
  const text = parts.join('');
  if (text.length !== header.length) throw new Error('Saved data is incomplete.');
  return text;
}

/**
 * One save (or delete) at a time, in the order asked: two at once could each count the other's parts wrongly
 * and remove one still in use.
 */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => undefined);
  return result;
}

export const writeLocal = (key: string, text: string) => inTurn(() => write(key, text));
export const removeLocal = (key: string) => inTurn(() => remove(key));

async function write(key: string, text: string) {
  const parts = text.length > PART_CHARS ? splitText(text) : [];
  const before = partCounts.get(key) ?? 0;
  // The header and its parts are saved in one transaction: all of them, or none.
  const header: Header = { storedParts: parts.length, length: text.length };
  await AsyncStorage.multiSet([[key, parts.length ? JSON.stringify(header) : text], ...parts.map((part, index): [string, string] => [partKey(key, index), part])]);
  partCounts.set(key, parts.length);
  if (before > parts.length) await AsyncStorage.multiRemove(Array.from({ length: before - parts.length }, (_, index) => partKey(key, parts.length + index))).catch(() => undefined);
}

async function remove(key: string) {
  const keys = (await AsyncStorage.getAllKeys()).filter((item) => item === key || item.startsWith(`${key}#`));
  partCounts.delete(key);
  if (keys.length) await AsyncStorage.multiRemove(keys);
}

/** Android's answer for a row past its limit, saved by an app version from before the parts: it can never be read. */
export const isTooBigToRead = (error: unknown) => /too big|CursorWindow/i.test(error instanceof Error ? error.message : String(error));
