/**
 * The backup file on the phone: saving it (the share sheet, where Google Drive, WhatsApp or Files
 * keep it; the web downloads it) and reading one the user picks (from Drive, Downloads or WhatsApp).
 */
import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import * as LegacyFS from 'expo-file-system/legacy';
import { BackupError, parseBackup, type BackupFile } from './backup';

/** Larger than any real account's backup: anything bigger is not one. */
const MAX_BYTES = 60 * 1024 * 1024;

/** Saves the backup's text as `fileName` and opens the share sheet (web: downloads it). */
export async function shareBackupFile(json: string, fileName: string, dialogTitle: string) {
  if (Platform.OS === 'web') {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return;
  }
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device.');
  const dir = `${LegacyFS.cacheDirectory}backup/`;
  await LegacyFS.makeDirectoryAsync(dir, { intermediates: true }).catch(() => undefined);
  // Only the latest backup stays in the app's cache.
  const old = await LegacyFS.readDirectoryAsync(dir).catch(() => [] as string[]);
  await Promise.all(old.map((name) => LegacyFS.deleteAsync(`${dir}${name}`, { idempotent: true }).catch(() => undefined)));
  const target = `${dir}${encodeURIComponent(fileName)}`;
  await LegacyFS.writeAsStringAsync(target, json);
  await Sharing.shareAsync(target, { mimeType: 'application/json', UTI: 'public.json', dialogTitle });
}

/** Lets the user choose a backup file and reads it; null when they cancel. Throws BackupError for a wrong file. */
export async function pickBackupFile(): Promise<BackupFile | null> {
  // Any type: Drive and WhatsApp often label a .json file as plain text or as unknown.
  const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const asset = picked.assets[0];
  if (asset.size && asset.size > MAX_BYTES) throw new BackupError('This file is too large to be an E-Way Easy backup.');
  const text = Platform.OS === 'web'
    ? await (asset.file ?? (await (await fetch(asset.uri)).blob())).text()
    : await LegacyFS.readAsStringAsync(asset.uri);
  return parseBackup(text);
}
