import { inRange, type Range, type Snapshot } from "./admin-data";
import { istDay } from "./metrics";
import { verdictFor, type EinvoiceLoginAttempt } from "./login-checks";
import type { EinvoiceRecord, Workspace } from "./store";

/** E-invoices (IRN) and the API logins they are made with, account by account, for the admin panel. */

export type EinvoiceRow = {
  uid: string; id: string; invoiceId: string; invoiceNumber: string; invoiceDate: string; docType: string;
  sellerGstin: string; buyerName: string; buyerGstin: string; totalPaise: number;
  state: EinvoiceRecord["state"]; testMode: boolean; at: string; irn: string | null; ackNo: string | null; ackDate: string | null;
  withEwb: boolean; ewbNumber: string | null; ewbError: string | null; errorCode: string | null; errorMessage: string | null; cancelledAt: string | null; cancelReason: string | null;
};

export function einvoicesOf(uid: string, workspace: Workspace): EinvoiceRow[] {
  return Object.values(workspace.einvoices ?? {}).map((record) => ({
    uid, id: record.id, invoiceId: record.invoiceId, invoiceNumber: record.invoiceNumber, invoiceDate: record.invoiceDate, docType: record.docType,
    sellerGstin: record.sellerGstin, buyerName: record.buyerName, buyerGstin: record.buyerGstin, totalPaise: record.totalPaise,
    state: record.state, testMode: Boolean(record.testMode), at: record.completedAt ?? record.claimedAt ?? record.createdAt, irn: record.irn ?? null, ackNo: record.ackNo ?? null, ackDate: record.ackDate ?? null,
    withEwb: Boolean(record.withEwb), ewbNumber: record.ewbNumber ?? null, ewbError: record.ewbError ?? null, errorCode: record.errorCode ?? null, errorMessage: record.errorMessage ?? null,
    cancelledAt: record.cancelledAt ?? null, cancelReason: record.cancelReason ?? null,
  })).sort((a, b) => b.at.localeCompare(a.at));
}

export const einvoiceRows = (snap: Pick<Snapshot, "workspaces">): EinvoiceRow[] => [...snap.workspaces].flatMap(([uid, workspace]) => einvoicesOf(uid, workspace)).sort((a, b) => b.at.localeCompare(a.at));

const made = (row: EinvoiceRow) => !row.testMode && (row.state === "generated" || row.state === "cancelled");

/** Real IRNs only; those made in gstinapi.in's test mode are counted apart. */
export function einvoiceSummary(all: EinvoiceRow[], range: Range, now = new Date().toISOString()) {
  const rows = all.filter((row) => inRange(row.at, range));
  const today = istDay(now);
  return {
    generated: rows.filter(made).length,
    today: all.filter((row) => made(row) && istDay(row.at) === today).length,
    allTime: all.filter(made).length,
    cancelled: rows.filter((row) => made(row) && row.state === "cancelled").length,
    refused: rows.filter((row) => !row.testMode && row.state === "rejected").length,
    unknown: rows.filter((row) => !row.testMode && (row.state === "unknown" || row.state === "pending")).length,
    withEwb: rows.filter((row) => made(row) && row.ewbNumber).length,
    users: new Set(rows.filter(made).map((row) => row.uid)).size,
    valuePaise: rows.filter((row) => made(row) && row.state === "generated").reduce((sum, row) => sum + row.totalPaise, 0),
    test: rows.filter((row) => row.testMode).length,
  };
}

/** `source`: the GSTIN's own e-invoice API login, or its e-way bill API login used for e-invoices too. */
export type EinvoiceLoginRow = { uid: string; gstin: string; username: string; source: "einvoice" | "ewb"; status: "verified" | "refused" | "unchecked"; at: string | null; savedAt: string | null };
/** `username` null: a try from before tries were recorded, whose username is not known. */
export type EinvoiceTryRow = {
  uid: string; at: string; gstin: string; username: string | null; source: "einvoice" | "ewb"; via: EinvoiceLoginAttempt["via"];
  password: EinvoiceLoginAttempt["password"] | null; outcome: string; portal: string | null; changed: EinvoiceLoginAttempt["changed"] | null; verdict: string | null;
};

/** The API logins e-invoices use now: those saved for e-invoices, and e-way bill logins the e-invoice portal has answered about. */
export function einvoiceLoginsOf(uid: string, workspace: Workspace): EinvoiceLoginRow[] {
  const own = Object.values(workspace.einvCredentials ?? {});
  const shared = Object.values(workspace.ewbCredentials ?? {}).filter((login) => login.einvoice && !workspace.einvCredentials?.[login.gstin]);
  return [
    ...own.map((login): EinvoiceLoginRow => ({ uid, gstin: login.gstin, username: login.username, source: "einvoice", status: login.status ?? "unchecked", at: login.verifiedAt ?? login.updatedAt, savedAt: login.updatedAt })),
    ...shared.map((login): EinvoiceLoginRow => ({ uid, gstin: login.gstin, username: login.username, source: "ewb", status: login.einvoice!.status, at: login.einvoice!.at, savedAt: login.updatedAt })),
  ];
}

const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) < 15_000;
const OLD_OUTCOME: Record<string, string> = { verified: "valid", refused: "refused", unchecked: "unchecked" };

/**
 * Every try of an e-invoice API login, newest first. Tries from before they were recorded are taken from the
 * account's audit trail, which has the GSTIN and the result; the username only when that login is still saved.
 */
export function einvoiceTriesOf(uid: string, workspace: Workspace): EinvoiceTryRow[] {
  const attempts = workspace.einvLoginAttempts ?? [];
  const recorded = attempts.map((attempt): EinvoiceTryRow => ({
    uid, at: attempt.at, gstin: attempt.gstin, username: attempt.username, source: attempt.source, via: attempt.via, password: attempt.password,
    outcome: attempt.outcome, portal: attempt.portal ?? null, changed: attempt.changed ?? null, verdict: verdictFor(attempt, attempts),
  }));
  const older = (workspace.audit ?? []).flatMap((event): EinvoiceTryRow[] => {
    const save = event.action === "einvoice.credentials.save";
    if (!save && event.action !== "einvoice.credentials.check_ewb") return [];
    if (attempts.some((attempt) => attempt.gstin === event.targetId && near(attempt.at, event.at))) return [];
    const login = save ? workspace.einvCredentials?.[event.targetId] : workspace.ewbCredentials?.[event.targetId];
    const known = login && (save ? near(login.updatedAt, event.at) : login.updatedAt <= event.at);
    return [{ uid, at: event.at, gstin: event.targetId, username: known ? login.username : null, source: save ? "einvoice" : "ewb", via: save ? "save" : "check", password: null, outcome: OLD_OUTCOME[event.outcome] ?? event.outcome, portal: null, changed: null, verdict: null }];
  });
  return [...recorded, ...older].sort((a, b) => b.at.localeCompare(a.at));
}
