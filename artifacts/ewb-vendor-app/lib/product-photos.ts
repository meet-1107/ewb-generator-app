import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

/**
 * Product photos, kept apart from the rest of the saved data: one small JPEG (a data URI) per product in
 * its own storage entry, synced as the 'photos' collection (record id = product id). Everything else is
 * one storage entry, which Android cannot read back past about 2 MB, so photos must never go into it.
 * The product's `photoAt` says which photo it has; the photo's own `at` is the same time.
 */

const PREFIX = 'ewb-photo-v1:';
export type StoredPhoto = { at: string; uri: string };

/** Longest side of a saved photo, in pixels: sharp in a list and a printed catalogue, about 40 KB. */
export const PHOTO_SIZE = 480;
/** Photos sent in one sync: the server takes 5 MB a sync, with room left for everything else. */
export const PHOTO_SYNC_BYTES = 2_500_000;

const keyOf = (scope: string, id: string) => `${PREFIX}${scope}:${id}`;

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export async function readPhoto(scope: string, id: string): Promise<StoredPhoto | null> {
  try {
    const raw = await AsyncStorage.getItem(keyOf(scope, id));
    const parsed = raw ? (JSON.parse(raw) as StoredPhoto) : null;
    return parsed && typeof parsed.uri === 'string' && typeof parsed.at === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/** Throws when the device cannot store it (full storage, or the browser's storage limit on the web). */
export async function writePhoto(scope: string, id: string, photo: StoredPhoto) {
  await AsyncStorage.setItem(keyOf(scope, id), JSON.stringify(photo));
  changed();
}

export async function deletePhoto(scope: string, id: string) {
  await AsyncStorage.removeItem(keyOf(scope, id)).catch(() => undefined);
  changed();
}

/** Every photo of one account on this device (sign-out with "clear data"). */
export async function clearPhotos(scope: string) {
  const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(`${PREFIX}${scope}:`));
  if (keys.length) await AsyncStorage.multiRemove(keys);
  changed();
}

/**
 * Photos waiting to go up, as sync records, within PHOTO_SYNC_BYTES (the rest go next sync; one photo
 * always goes, whatever its size). `queue`: product id → when its photo changed on this phone.
 */
export async function photosToSend(scope: string, queue: Record<string, string>) {
  const records: { id: string; updatedAt: string; data: { uri: string } }[] = [];
  const missing: string[] = [];
  let bytes = 0;
  for (const [id, at] of Object.entries(queue).sort((a, b) => a[1].localeCompare(b[1]))) {
    const photo = await readPhoto(scope, id);
    if (!photo || photo.at !== at) {
      missing.push(id);
      continue;
    }
    if (records.length && bytes + photo.uri.length > PHOTO_SYNC_BYTES) break;
    bytes += photo.uri.length;
    records.push({ id, updatedAt: at, data: { uri: photo.uri } });
  }
  return { records, missing };
}

/**
 * Photos from the server (another phone, or the web app). A photo changed on this phone and not yet
 * sent stays; otherwise the newer one wins.
 */
export async function receivePhotos(scope: string, incoming: { id: string; updatedAt: string; deleted?: boolean; data?: unknown }[], queue: Record<string, string>) {
  for (const record of incoming) {
    if (queue[record.id] && queue[record.id]! >= record.updatedAt) continue;
    const current = await readPhoto(scope, record.id);
    if (current && current.at >= record.updatedAt) continue;
    if (record.deleted) {
      if (current) await deletePhoto(scope, record.id);
      continue;
    }
    const uri = (record.data as { uri?: unknown } | undefined)?.uri;
    if (typeof uri !== 'string' || !uri.startsWith('data:image/')) continue;
    await writePhoto(scope, record.id, { at: record.updatedAt, uri }).catch(() => undefined);
  }
}

/** Goes up when photos were saved, removed or received while shown (once for many that come together), to read them again. */
export function usePhotosVersion() {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listener = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setVersion((value) => value + 1), 300);
    };
    listeners.add(listener);
    return () => {
      clearTimeout(timer);
      listeners.delete(listener);
    };
  }, []);
  return version;
}

/** The product's photo (a data URI), or null; follows photos saved or received while shown. */
export function usePhoto(scope: string | null, id: string | undefined, at: string | undefined) {
  const [uri, setUri] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const listener = () => setVersion((value) => value + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  useEffect(() => {
    let active = true;
    if (!scope || !id || !at) {
      setUri(null);
      return;
    }
    void readPhoto(scope, id).then((photo) => {
      if (active) setUri(photo?.uri ?? null);
    });
    return () => {
      active = false;
    };
  }, [scope, id, at, version]);
  return uri;
}
