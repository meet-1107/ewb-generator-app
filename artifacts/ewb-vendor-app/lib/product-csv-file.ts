/** The products' CSV file on the phone: sending the ready format (to the PC, Drive, WhatsApp or a spreadsheet app) and opening the filled one. */
import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { shareBackupFile } from './backup-file';
import { CsvError, csvTemplate, csvText, MAX_CSV_BYTES, TEMPLATE_FILE } from './product-csv';

export const shareCsvTemplate = (dialogTitle: string) => shareBackupFile(csvTemplate(), TEMPLATE_FILE, dialogTitle, { mimeType: 'text/csv', UTI: 'public.comma-separated-values-text' });

/** Lets the user choose a CSV file and reads its text; null when they cancel. Throws CsvError for a file that is not one. */
export async function pickCsv(): Promise<{ name: string; text: string } | null> {
  // Any type: phones label a .csv as plain text, as an Excel file or as unknown.
  const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
  const asset = picked.canceled ? null : picked.assets?.[0];
  if (!asset) return null;
  if (asset.size && asset.size > MAX_CSV_BYTES) throw new CsvError('This file is too large. Choose a CSV file under 5 MB.');
  const bytes = Platform.OS === 'web'
    ? new Uint8Array(await (asset.file ?? (await (await fetch(asset.uri)).blob())).arrayBuffer())
    : await new File(asset.uri).bytes();
  return { name: asset.name, text: csvText(bytes) };
}
