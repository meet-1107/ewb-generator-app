/**
 * Backup file: the account's records in one JSON file the user keeps (Google Drive, the phone),
 * and the rules for restoring it. Pure logic, no files or React here (lib/backup-file does the files).
 *
 * Restore adds what the account is missing and never deletes anything:
 * - a record the account does not have (never made here, or deleted since) comes back;
 * - a record the account has in an older version is replaced by the file's;
 * - a record the account has in the same or a newer version stays as it is.
 * Restored records get a new updatedAt, so the next sync sends them and they win over a delete
 * already on the account (the server keeps whichever copy has the later updatedAt).
 */
import { isPurchase, MAX_GST_REGISTRATIONS, migrateInvoice, type Business, type Invoice } from './domain';

export const BACKUP_SCHEMA = 'ewb-vendor-export/1';

/** Collections a backup restores, besides the business profile. */
export const BACKUP_COLLECTIONS = ['invoices', 'parties', 'products', 'transporters', 'entries', 'orders'] as const;
export type BackupCollection = (typeof BACKUP_COLLECTIONS)[number];

type Rec = { id: string; updatedAt: string };

export type BackupFile = {
  schema: string;
  exportedAt: string;
  business: Business | null;
} & Record<BackupCollection, Rec[]>;

export type BackupSummary = {
  exportedAt: string;
  firmName: string;
  gstin: string;
  invoices: number;
  purchases: number;
  parties: number;
  products: number;
  orders: number;
  /** Every record in the file, the business profile included. */
  total: number;
};

/** Thrown for a file that is not an E-Way Easy backup; the message is for the user. */
export class BackupError extends Error {}

const isRecord = (value: unknown): value is Rec =>
  Boolean(value) && typeof value === 'object' && typeof (value as Rec).id === 'string' && (value as Rec).id.length > 0;

/** Reads a backup file's text. Throws BackupError when it is not one. */
export function parseBackup(text: string): BackupFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new BackupError('This file is not an E-Way Easy backup. Choose the .json file saved from Backup & security.');
  }
  const data = raw as Partial<BackupFile> | null;
  if (!data || typeof data !== 'object' || data.schema !== BACKUP_SCHEMA) {
    throw new BackupError('This file is not an E-Way Easy backup. Choose the .json file saved from Backup & security.');
  }
  const file = {
    schema: BACKUP_SCHEMA,
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
    business: data.business && typeof data.business === 'object' && typeof data.business.gstin === 'string' ? data.business : null,
  } as BackupFile;
  for (const key of BACKUP_COLLECTIONS) {
    const list = Array.isArray(data[key]) ? (data[key] as unknown[]) : [];
    file[key] = list.filter(isRecord).map((item) => ({ ...item, updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '' }));
  }
  return file;
}

/** What a backup file holds, for the restore question. */
export function summarizeBackup(file: BackupFile): BackupSummary {
  const saved = (file.invoices as unknown as Invoice[]).filter((invoice) => !invoice.unsaved);
  const purchases = saved.filter((invoice) => isPurchase(invoice)).length;
  return {
    exportedAt: file.exportedAt,
    firmName: file.business?.name ?? '',
    gstin: file.business?.gstin ?? '',
    invoices: saved.length - purchases,
    purchases,
    parties: file.parties.length,
    products: file.products.length,
    orders: file.orders.length,
    total: BACKUP_COLLECTIONS.reduce((sum, key) => sum + file[key].length, 0) + (file.business ? 1 : 0),
  };
}

/** "EWayEasy-backup-Sharma Traders-2026-12-22.json": the firm and the day, nothing a file system refuses. */
export function backupFileName(business: Business | null, at = new Date()) {
  const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
  const firm = (business?.name ?? '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return `EWayEasy-backup-${firm ? `${firm}-` : ''}${day}.json`;
}

/** The part of the app's saved data a restore reads and changes. */
export type RestoreState = {
  business: Business | null;
  activeGstin: string;
  tombstones: Record<string, Record<string, string>>;
} & Record<BackupCollection, Rec[]>;

/**
 * Adds the business profile's GSTINs, bank accounts and e-invoice GSTINs that `current` lacks;
 * GSTINs only up to the account's limit of companies.
 */
function withMissingParts(current: Business, backup: Business): Business | null {
  const gstins = new Set((current.gstRegistrations ?? []).map((item) => item.gstin));
  const room = Math.max(0, MAX_GST_REGISTRATIONS - gstins.size);
  const registrations = (backup.gstRegistrations ?? []).filter((item) => item.gstin && !gstins.has(item.gstin)).slice(0, room).map((item) => ({ ...item, isDefault: false }));
  const bankIds = new Set((current.bankAccounts ?? []).map((item) => item.id));
  const banks = (backup.bankAccounts ?? []).filter((item) => item.id && !bankIds.has(item.id));
  const einvoice = (backup.einvoiceGstins ?? []).filter((gstin) => !(current.einvoiceGstins ?? []).includes(gstin));
  if (!registrations.length && !banks.length && !einvoice.length) return null;
  return {
    ...current,
    gstRegistrations: [...(current.gstRegistrations ?? []), ...registrations],
    bankAccounts: [...(current.bankAccounts ?? []), ...banks],
    einvoiceGstins: [...(current.einvoiceGstins ?? []), ...einvoice],
  };
}

/**
 * The saved data with the backup restored into it (see the rules at the top), and how many
 * records came back. `now` becomes the restored records' updatedAt.
 */
export function restoreBackup<S extends RestoreState>(state: S, file: BackupFile, now: string): { next: S; restored: number } {
  let restored = 0;
  const tombstones = { ...state.tombstones };
  const next = { ...state };
  for (const key of BACKUP_COLLECTIONS) {
    const byId = new Map(state[key].map((item, index) => [item.id, index] as const));
    const list = [...state[key]];
    let changed = false;
    for (const record of file[key]) {
      const index = byId.get(record.id);
      const current = index === undefined ? undefined : list[index];
      if (current && (current.updatedAt ?? '') >= record.updatedAt) continue;
      const copy = { ...record, updatedAt: now };
      const item = key === 'invoices' ? (migrateInvoice(copy as unknown as Invoice) as unknown as Rec) : copy;
      if (index === undefined) {
        byId.set(record.id, list.length);
        list.push(item);
      } else {
        list[index] = item;
      }
      // Deleted on this phone and not yet sent: the restored copy replaces the delete.
      if (tombstones[key]?.[record.id]) {
        const { [record.id]: _gone, ...rest } = tombstones[key]!;
        tombstones[key] = rest;
      }
      restored += 1;
      changed = true;
    }
    if (changed) (next as RestoreState)[key] = list.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }
  const backup = file.business;
  if (backup) {
    if (!state.business || (state.business.updatedAt ?? '') < (backup.updatedAt ?? '')) {
      next.business = { ...backup, updatedAt: now };
      restored += 1;
    } else {
      const merged = withMissingParts(state.business, backup);
      if (merged) {
        next.business = { ...merged, updatedAt: now };
        restored += 1;
      }
    }
    if (!next.activeGstin && next.business) next.activeGstin = next.business.defaultGstin || next.business.gstin;
  }
  next.tombstones = tombstones;
  return { next, restored };
}
