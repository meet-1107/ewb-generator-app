import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { z } from "zod";
import { ewbProvider } from "../providers/ewb-provider";
import { placeOf, testCredentials, transactionTypeOf } from "../providers/gstinapi-ewb-provider";
import { buildEinvoicePayload, cancelEinvoice, EINVOICE_CANCEL_REASONS, EINVOICE_LOGIN_INVALID, einvoiceDocType, einvoiceIssues, generateEinvoice, type EinvoiceCancelResult, type EinvoiceInput, type EinvoiceResult } from "../providers/gstinapi-einvoice";
import { einvoiceTestMode } from "../lib/gstinapi";
import { currentContext } from "../lib/context";
import { audit, withWorkspace, type EinvoiceRecord, type EwbRecord, type Workspace } from "../lib/store";
import { decryptSecret, encryptSecret, secretsConfigured } from "../lib/secrets";
import { creditCosts, holdCredits, refundCredits, settleCredits, walletSummary } from "../lib/wallet";
import { noticeEwbGenerated, pushNotices } from "../lib/notify";
import { bump } from "../lib/metrics";
import { gstinProblem, stateFromName } from "../lib/validation";
import { cleanLogin, docKey, insufficient, INVISIBLE, inputSchema, normalize, refreshStatus, rollUsage, STALE_PENDING_MS, UNKNOWN_OUTCOME } from "./ewb";

/**
 * E-invoices (IRN) for tax invoices and their credit and debit notes to registered buyers, through
 * gstinapi.in. Each IRN costs `einvoice` credits; the e-way bill the portal makes in the same call costs
 * `generate` credits like any other e-way bill. Both are held before the call and charged only for what
 * the portal made. An IRN can be cancelled within 24 hours of it (`einvoice_cancel` credits).
 *
 * Test mode (until EINVOICE_TEST_MODE=false): gstinapi.in returns sample IRNs; nothing is filed or
 * charged, a test IRN never blocks its number, and its e-way bill is not added to the account.
 *
 * Records are keyed by GSTIN + document type + number (the portal allows one IRN per document), which
 * also keeps a second tap or a second phone from asking twice while the first request runs.
 */
const router: IRouter = Router();

export const einvoiceSchema = inputSchema.extend({
  lines: z.array(inputSchema.shape.lines.element.extend({
    grossPaise: z.number().int().min(0).max(1e13),
    unitPricePaise: z.number().min(0).max(1e13).optional(),
    service: z.boolean().optional(),
  })).min(1).max(200),
  charges: z.array(z.object({
    name: z.string().max(60),
    sac: z.string().max(8),
    grossPaise: z.number().int().min(0).max(1e13),
    taxablePaise: z.number().int().min(0).max(1e13),
    taxRate: z.number().min(0).max(40),
  })).max(20).optional(),
  refInvoiceNumber: z.string().max(40).optional(),
  refInvoiceDate: z.string().max(10).optional(),
  shipToName: z.string().max(120).optional(),
  shipToGstin: z.string().max(15).optional(),
});

/** E-invoices go through gstinapi.in only: the test e-way bill provider has none. */
const available = () => ewbProvider?.id === "gstinapi";

const recordKey = (gstin: string, number: string, docType: string) => `einv|${docKey(gstin, number)}|${docType}`;

function einvoiceLogin(workspace: Workspace, gstin: string) {
  const saved = workspace.einvCredentials?.[gstin];
  if (!saved) return null;
  try {
    return { gstin, username: saved.username, password: decryptSecret(saved.passwordEnc) };
  } catch {
    return null;
  }
}

/** The record as the app gets it. */
const view = (record: EinvoiceRecord) => {
  const { holdId: _hold, ewbHoldId: _ewbHold, idempotencyKey: _key, cancelClaimedAt: _cancel, ...rest } = record;
  return rest;
};

/* ---------- E-invoice portal API login (per GSTIN) ---------- */

router.get("/einvoice-credentials", async (req, res) => {
  const credentials = await withWorkspace(req.workspaceId, (workspace) =>
    Object.values(workspace.einvCredentials ?? {}).map(({ gstin, username, updatedAt, status, verifiedAt }) => ({ gstin, username, updatedAt, status: status ?? null, verifiedAt: verifiedAt ?? null })),
  );
  res.json({ credentials, available: available(), canStore: secretsConfigured, provider: available() ? (ewbProvider!.sandbox ? "test" : "live") : "none", testMode: available() && einvoiceTestMode(), costs: { einvoice: creditCosts.einvoice, ewb: creditCosts.generate, cancel: creditCosts.einvoice_cancel } });
});

/**
 * Checked with the portal before it is saved (free; the portal allows 3 checks per GSTIN every 15 minutes).
 * A refused login is not saved, except in test mode, where test e-invoices work with any login. A login
 * that cannot be checked now is saved and checked on the first e-invoice.
 */
router.put("/einvoice-credentials", async (req, res) => {
  const parsed = z.object({ gstin: z.string().length(15), username: z.string().min(1).max(60), password: z.string().min(1).max(100) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Please enter your GSTIN, e-invoice API username and password." });
  const gstin = parsed.data.gstin.trim().toUpperCase();
  const problem = gstinProblem(gstin);
  if (problem) return res.status(400).json({ error: "bad_request", message: problem });
  if (!secretsConfigured) return res.status(503).json({ error: "not_configured", message: "The server cannot store passwords securely yet." });
  const username = cleanLogin(parsed.data.username);
  const password = parsed.data.password.replace(INVISIBLE, "").trim();
  if (!username || !password) return res.status(400).json({ error: "bad_request", message: "Please enter your e-invoice API username and password." });
  let check: Awaited<ReturnType<typeof testCredentials>>;
  try {
    check = await testCredentials({ gstin, username, password }, "einvoice");
  } catch {
    check = { valid: null, message: "" };
  }
  const portal = (check.detail ?? "").slice(0, 200);
  const testMode = einvoiceTestMode();
  if (check.valid === false && !testMode) {
    await withWorkspace(req.workspaceId, (workspace) => audit(workspace, req.actor, "einvoice.credentials.save", gstin, "refused"));
    return res.status(400).json({ error: "credentials_invalid", portal, message: `${portal ? `Portal said: "${portal}". ` : ""}${EINVOICE_LOGIN_INVALID}` });
  }
  const status = check.valid === true ? ("verified" as const) : check.valid === false ? ("refused" as const) : ("unchecked" as const);
  const saved = await withWorkspace(req.workspaceId, (workspace) => {
    const now = new Date().toISOString();
    (workspace.einvCredentials ??= {})[gstin] = { gstin, username, passwordEnc: encryptSecret(password), updatedAt: now, status, ...(status === "verified" ? { verifiedAt: now } : {}) };
    audit(workspace, req.actor, "einvoice.credentials.save", gstin, status);
    return { gstin, username, updatedAt: now, status, verifiedAt: status === "verified" ? now : null };
  });
  const message = check.valid === true
    ? "Login verified with the e-invoice portal. You can generate e-invoices now."
    : check.valid === false
      ? `Saved for test mode, but the e-invoice portal did not accept this login${portal ? ` ("${portal}")` : ""}. Test e-invoices work with it; real ones need the correct API login.`
      : check.rateLimited
        ? "Saved. The portal allows only 3 login checks per GSTIN every 15 minutes, so it is checked on your first e-invoice."
        : "Saved. The login could not be checked right now; it is checked on your first e-invoice.";
  return res.json({ credential: saved, message, verified: check.valid === true });
});

router.delete("/einvoice-credentials/:gstin", async (req, res) => {
  const gstin = req.params.gstin.toUpperCase();
  await withWorkspace(req.workspaceId, (workspace) => {
    if (workspace.einvCredentials) delete workspace.einvCredentials[gstin];
    audit(workspace, req.actor, "einvoice.credentials.delete", gstin, "ok");
  });
  return res.json({ ok: true });
});

/* ---------- Generate ---------- */

/** What the portal would receive, for support and the app's own checks. Free: nothing is sent. */
router.post("/einvoice/validate", (req, res) => {
  const parsed = einvoiceSchema.safeParse(req.body?.input);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Some invoice fields could not be read." });
  const input = normalize(parsed.data as EinvoiceInput);
  const withEwb = req.body?.withEwb === true;
  return res.json({ issues: einvoiceIssues(input, withEwb), payload: buildEinvoicePayload(input, withEwb) });
});

router.post("/einvoice/generate", async (req, res) => {
  if (!available()) return res.status(503).json({ error: "provider_not_configured", message: "E-invoices are not available on this server yet." });
  const parsed = einvoiceSchema.safeParse(req.body?.input);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Some invoice fields could not be read." });
  const input = normalize(parsed.data as EinvoiceInput);
  const requestKey = z.string().min(8).max(80).safeParse(req.body?.idempotencyKey).data ?? randomUUID();
  const askedEwb = req.body?.withEwb === true;
  currentContext().invoiceId = input.invoiceId;
  const docType = einvoiceDocType(input.documentType);
  const issues = einvoiceIssues(input, askedEwb);
  if (!docType || issues.length) {
    return res.status(422).json({ error: "validation", message: issues[0]?.message ?? "This document cannot have an e-invoice.", issues });
  }
  const gstin = input.seller.gstin;
  const key = recordKey(gstin, input.invoiceNumber, docType);

  // Phase 1: claim the document number and hold the credits.
  const claim = await withWorkspace(req.workspaceId, (workspace) => {
    const existing = workspace.einvoices[key];
    // A test IRN was never filed with the portal: generating again replaces it.
    if (existing?.state === "generated" && !existing.testMode) {
      if (existing.invoiceId === input.invoiceId) return { kind: "replay" as const, record: existing };
      return { kind: "duplicate_number" as const, record: existing };
    }
    if (existing?.state === "cancelled" && !existing.testMode) return { kind: "cancelled_number" as const, record: existing };
    if (existing?.state === "pending") {
      if (Date.now() - Date.parse(existing.claimedAt ?? existing.createdAt) < STALE_PENDING_MS) return { kind: "pending" as const };
      // The attempt never finished: return what it held; this attempt reconciles with the portal.
      refundCredits(workspace, existing.holdId ?? null, "Previous attempt did not finish");
      refundCredits(workspace, existing.ewbHoldId ?? null, "Previous attempt did not finish");
      audit(workspace, req.actor, "einvoice.generate", input.invoiceId, "stale_pending_reclaimed");
    }
    // Only an attempt whose outcome is unknown may have made the IRN at the portal.
    const retry = existing?.state === "unknown" || existing?.state === "pending";
    const login = einvoiceLogin(workspace, gstin);
    if (!login) return { kind: "credentials" as const };
    // The e-way bill is made with the IRN only when this invoice has none yet.
    let withEwb = askedEwb;
    if (withEwb) {
      const live = Object.values(workspace.ewbs).filter((ewb) => refreshStatus(ewb).status !== "cancelled");
      const own = live.find((ewb) => ewb.invoiceId === input.invoiceId);
      if (own) withEwb = false;
      else {
        const sameNumber = live.find((ewb) => docKey(ewb.sellerGstin, ewb.invoiceNumber, ewb.documentType) === docKey(gstin, input.invoiceNumber, input.documentType));
        if (sameNumber) return { kind: "ewb_number" as const, ewbNumber: sameNumber.ewbNumber, buyerName: sameNumber.buyerName };
      }
    }
    rollUsage(workspace);
    // Test mode files nothing and costs nothing.
    const free = einvoiceTestMode();
    const cost = free ? 0 : creditCosts.einvoice + (withEwb ? creditCosts.generate : 0);
    if (workspace.wallet.balance < cost) return { kind: "credits" as const, cost, balance: workspace.wallet.balance };
    const hold = free ? ({ ok: true, entryId: null, cost: 0 } as const) : holdCredits(workspace, "einvoice", input.invoiceId);
    const ewbHold = withEwb && !free ? holdCredits(workspace, "generate", input.invoiceId) : null;
    if (!hold.ok || (ewbHold && !ewbHold.ok)) {
      if (hold.ok) refundCredits(workspace, hold.entryId, "Not enough credits");
      return { kind: "credits" as const, cost, balance: workspace.wallet.balance };
    }
    const now = new Date().toISOString();
    const record: EinvoiceRecord = {
      id: existing?.id ?? randomUUID(),
      invoiceId: input.invoiceId,
      invoiceNumber: input.invoiceNumber,
      invoiceDate: input.invoiceDate,
      docType,
      sellerGstin: gstin,
      buyerGstin: input.buyer.gstin,
      buyerName: input.buyer.name,
      totalPaise: input.totals.total,
      state: "pending",
      idempotencyKey: requestKey,
      createdAt: existing?.createdAt ?? now,
      claimedAt: now,
      ...(hold.entryId ? { holdId: hold.entryId } : {}),
      ...(ewbHold?.ok && ewbHold.entryId ? { ewbHoldId: ewbHold.entryId } : {}),
      withEwb,
    };
    workspace.einvoices[key] = record;
    return { kind: "claimed" as const, login, withEwb, retry, holdId: hold.entryId, ewbHoldId: ewbHold?.ok ? ewbHold.entryId : null, reference: record.id.slice(0, 8) };
  }, { einvoices: [key], ...(askedEwb ? { ewbs: "all" as const } : {}) });

  if (claim.kind === "replay") return res.json({ einvoice: view(claim.record), replay: true });
  if (claim.kind === "cancelled_number") {
    const on = claim.record.cancelledAt ? ` on ${istDay(claim.record.cancelledAt)}` : "";
    return res.status(409).json({ error: "duplicate_number", code: "IRN_CANCELLED", message: `The e-invoice of invoice number ${input.invoiceNumber} was cancelled${on}. The portal never accepts a cancelled number again: edit the invoice, give it a new number, then generate.` });
  }
  if (claim.kind === "pending") return res.status(409).json({ error: "pending", message: "This e-invoice is already being submitted. Wait a moment and try again." });
  if (claim.kind === "duplicate_number") {
    return res.status(409).json({ error: "duplicate_number", message: `Invoice number ${input.invoiceNumber} already has an e-invoice (IRN ${claim.record.irn}, for ${claim.record.buyerName}). Each invoice needs its own number.` });
  }
  if (claim.kind === "ewb_number") {
    return res.status(409).json({ error: "duplicate_number", message: `Invoice number ${input.invoiceNumber} already has e-way bill ${claim.ewbNumber} (for ${claim.buyerName}). Generate the e-invoice without the e-way bill, or give this invoice its own number.` });
  }
  if (claim.kind === "credentials") {
    return res.status(428).json({ error: "credentials_missing", gstin, message: `Add the e-invoice portal API login for ${gstin} first (E-invoice tab).` });
  }
  if (claim.kind === "credits") return insufficient(res, claim.cost, claim.balance, askedEwb ? "The e-invoice with its e-way bill" : "An e-invoice");

  // Phase 2: ask the portal, outside the workspace lock.
  let result: EinvoiceResult;
  try {
    result = await generateEinvoice(input, claim.login, claim.withEwb);
  } catch {
    result = { ok: false, code: "PROVIDER_ERROR", message: "The e-invoice service returned an unexpected error." };
  }

  // Phase 3: record what the portal made, and charge only for that.
  const outcome = await withWorkspace(req.workspaceId, (workspace) => {
    const record = workspace.einvoices[key]!;
    const now = new Date().toISOString();
    record.completedAt = now;
    const login = workspace.einvCredentials?.[gstin];
    // A test IRN proves nothing about the login.
    if (login && result.ok && !result.testMode) Object.assign(login, { status: "verified", verifiedAt: now });
    if (login && !result.ok && result.code === "LOGIN_INVALID") login.status = "refused";
    const refundAll = (note: string) => {
      refundCredits(workspace, claim.holdId, note);
      refundCredits(workspace, claim.ewbHoldId, note);
    };
    if (!result.ok) {
      const unknown = UNKNOWN_OUTCOME.has(result.code);
      record.state = unknown ? "unknown" : "rejected";
      record.errorCode = result.code;
      record.errorMessage = result.message;
      // Not charged while unknown: the retry that recovers the IRN pays for it, once.
      refundAll(unknown ? `Outcome unknown: ${result.code}` : `Rejected: ${result.code}`);
      audit(workspace, req.actor, "einvoice.generate", input.invoiceId, `${unknown ? "unknown" : "rejected"}:${result.code}`);
      return { ok: false as const, unknown, code: result.code, message: result.message };
    }
    // An IRN that already existed, not after a lost attempt of ours: the number was used on the portal
    // (or in other software). That IRN is not this invoice's: not charged; the invoice needs a new number.
    if (result.alreadyExisted && !claim.retry && !result.afterRetry) {
      record.state = "rejected";
      record.errorCode = "DOC_ON_PORTAL";
      refundAll("Rejected: document number already has an IRN on the portal");
      audit(workspace, req.actor, "einvoice.generate", input.invoiceId, "rejected:DOC_ON_PORTAL");
      return { ok: false as const, unknown: false, code: "DOC_ON_PORTAL", message: `Invoice number ${input.invoiceNumber} already has an e-invoice on the portal (IRN ${result.irn}${result.ackDate ? `, ${result.ackDate}` : ""}), not made from this invoice. Give this invoice a new number, or cancel that IRN on the e-invoice portal within 24 hours of making it.` };
    }
    Object.assign(record, {
      state: "generated",
      irn: result.irn,
      ackNo: result.ackNo,
      ackDate: result.ackDate,
      ...(result.signedQr ? { signedQr: result.signedQr } : {}),
      ...(result.qrImage ? { qrImage: result.qrImage } : {}),
      ...(result.testMode ? { testMode: true } : {}),
    });
    delete record.errorCode;
    delete record.errorMessage;
    settleCredits(workspace, claim.holdId, { targetId: input.invoiceId, note: `IRN for ${input.invoiceNumber}` });
    audit(workspace, req.actor, "einvoice.generate", input.invoiceId, "generated");
    let ewb: EwbRecord | undefined;
    if (result.ewb.status === "generated" && result.testMode) {
      // A test e-way bill: shown with the test IRN, never added to the account's e-way bills.
      record.ewbNumber = result.ewb.ewbNumber;
      delete record.ewbError;
    } else if (result.ewb.status === "generated") {
      ewb = ewbRecord(input, result.ewb, result.irn, now);
      workspace.ewbs[ewb.id] = ewb;
      record.ewbId = ewb.id;
      record.ewbNumber = ewb.ewbNumber;
      delete record.ewbError;
      workspace.subscription.usageCount += 1;
      settleCredits(workspace, claim.ewbHoldId, { ewbNumber: ewb.ewbNumber, targetId: ewb.id });
      audit(workspace, req.actor, "ewb.generate", ewb.id, "generated_with_irn");
      noticeEwbGenerated(workspace, ewb);
      bump(workspace, "ewbAttempts");
      bump(workspace, "ewbsGenerated");
    } else {
      if (result.ewb.status === "failed") record.ewbError = result.ewb.message;
      refundCredits(workspace, claim.ewbHoldId, result.ewb.status === "failed" ? "E-way bill not made with the IRN" : "E-way bill not requested");
    }
    return { ok: true as const, record, ewb, balance: walletSummary(workspace).balance };
  }, { einvoices: [key], ewbs: [] });

  if (!outcome.ok) {
    if (outcome.unknown) {
      return res.status(502).json({ error: "outcome_unknown", message: "We could not confirm whether the e-invoice was made. Generate again: you get the IRN if it was made, and are never charged twice.", reference: claim.reference });
    }
    return res.status(outcome.code === "DOC_ON_PORTAL" ? 409 : 422).json({ error: outcome.code === "DOC_ON_PORTAL" ? "duplicate_number" : "rejected", code: outcome.code, message: outcome.message, reference: claim.reference });
  }
  if (outcome.ewb) await pushNotices(req.workspaceId);
  return res.status(201).json({ einvoice: view(outcome.record), ...(outcome.ewb ? { ewb: outcome.ewb } : {}), balance: outcome.balance });
});

/* ---------- Cancel ---------- */

/** The portal cancels an IRN only within 24 hours of it. */
const CANCEL_WINDOW_MS = 24 * 3_600_000;
/** A cancel request that never finished frees the record after this long. */
const CANCEL_STALE_MS = 2 * 60_000;

const istDay = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });

const cancelSchema = z.object({
  gstin: z.string().length(15),
  invoiceNumber: z.string().min(1).max(40),
  documentType: z.string().max(40).optional(),
  irn: z.string().min(8).max(100),
  reason: z.enum(["1", "2", "3", "4"]).default("2"),
  remark: z.string().max(200).optional(),
});

/**
 * Cancels the IRN of an invoice: within 24 hours of it, and only after the e-way bill made with it is
 * cancelled (the portal's rules). Charged `einvoice_cancel` credits only when the portal cancels it; a
 * test IRN is cancelled free, and its number can get an e-invoice again.
 */
router.post("/einvoice/cancel", async (req, res) => {
  if (!available()) return res.status(503).json({ error: "provider_not_configured", message: "E-invoices are not available on this server yet." });
  const parsed = cancelSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Some cancel details could not be read." });
  const gstin = parsed.data.gstin.trim().toUpperCase();
  const docType = einvoiceDocType(parsed.data.documentType || "Tax invoice");
  if (!docType) return res.status(400).json({ error: "bad_request", message: "This document has no e-invoice." });
  const key = recordKey(gstin, parsed.data.invoiceNumber, docType);
  const { irn, reason } = parsed.data;
  // The portal wants a remark (up to 100 characters): the reason itself when none is typed.
  const remark = (parsed.data.remark ?? "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim().slice(0, 100) || EINVOICE_CANCEL_REASONS[reason];

  // Phase 1: check the portal's rules and hold the credits.
  const claim = await withWorkspace(req.workspaceId, (workspace) => {
    const record = workspace.einvoices[key];
    if (!record || record.irn !== irn || (record.state !== "generated" && record.state !== "cancelled")) return { kind: "missing" as const };
    if (record.state === "cancelled") return { kind: "done" as const, record };
    if (record.cancelClaimedAt && Date.now() - Date.parse(record.cancelClaimedAt) < CANCEL_STALE_MS) return { kind: "pending" as const };
    const test = record.testMode === true;
    if (!test && Date.now() - Date.parse(record.completedAt ?? record.createdAt) > CANCEL_WINDOW_MS) return { kind: "too_late" as const };
    const ewb = record.ewbId ? workspace.ewbs[record.ewbId] : undefined;
    if (ewb && refreshStatus(ewb).status !== "cancelled") return { kind: "ewb_active" as const, ewbId: ewb.id, ewbNumber: ewb.ewbNumber };
    const login = einvoiceLogin(workspace, gstin);
    // A test IRN without a saved login is only marked cancelled here: nothing was filed.
    if (!login && !test) return { kind: "credentials" as const };
    let holdId: string | null = null;
    if (!test) {
      const hold = holdCredits(workspace, "einvoice_cancel", record.invoiceId);
      if (!hold.ok) return { kind: "credits" as const, cost: hold.cost, balance: workspace.wallet.balance };
      holdId = hold.entryId;
    }
    record.cancelClaimedAt = new Date().toISOString();
    return { kind: "claimed" as const, login, test, holdId, invoiceId: record.invoiceId };
  }, { einvoices: [key], ewbs: "all" as const });

  if (claim.kind === "missing") return res.status(404).json({ error: "not_found", message: "This e-invoice was not found on the server. Pull down to refresh, then try again." });
  if (claim.kind === "done") return res.json({ einvoice: view(claim.record), replay: true, test: claim.record.testMode === true });
  if (claim.kind === "pending") return res.status(409).json({ error: "pending", message: "This e-invoice is already being cancelled. Wait a moment and check again." });
  if (claim.kind === "too_late") return res.status(422).json({ error: "too_late", message: "The portal cancels an e-invoice only within 24 hours of its IRN, and that time has passed. To correct this invoice, issue a credit note against it." });
  if (claim.kind === "ewb_active") {
    return res.status(409).json({ error: "ewb_active", ewbId: claim.ewbId, ewbNumber: claim.ewbNumber, message: `E-way bill ${claim.ewbNumber} was made with this IRN. Cancel the e-way bill first; then the e-invoice can be cancelled.` });
  }
  if (claim.kind === "credentials") return res.status(428).json({ error: "credentials_missing", gstin, message: `Add the e-invoice portal API login for ${gstin} first (E-invoice tab).` });
  if (claim.kind === "credits") return insufficient(res, claim.cost, claim.balance, "Cancelling an e-invoice");

  // Phase 2: ask the portal, outside the workspace lock.
  currentContext().invoiceId = claim.invoiceId;
  let result: EinvoiceCancelResult = { ok: true, cancelDate: "", alreadyCancelled: false };
  if (claim.login) {
    try {
      result = await cancelEinvoice(claim.login, irn, reason, remark, claim.test);
    } catch {
      result = { ok: false, code: "PROVIDER_ERROR", message: "The e-invoice service returned an unexpected error." };
    }
  }

  // Phase 3: record it, and charge only for a cancel the portal made.
  const outcome = await withWorkspace(req.workspaceId, (workspace) => {
    const record = workspace.einvoices[key]!;
    delete record.cancelClaimedAt;
    if (!result.ok) {
      refundCredits(workspace, claim.holdId, `Cancel refused: ${result.code}`);
      const login = workspace.einvCredentials?.[gstin];
      if (login && !claim.test && result.code === "LOGIN_INVALID") login.status = "refused";
      audit(workspace, req.actor, "einvoice.cancel", record.invoiceId, `refused:${result.code}`);
      return { ok: false as const, code: result.code, message: result.message };
    }
    Object.assign(record, { state: "cancelled", cancelledAt: new Date().toISOString(), cancelReason: reason, cancelRemark: remark, ...(result.cancelDate ? { cancelDate: result.cancelDate } : {}) });
    settleCredits(workspace, claim.holdId, { targetId: record.invoiceId, note: `IRN cancelled: ${record.invoiceNumber}` });
    audit(workspace, req.actor, "einvoice.cancel", record.invoiceId, claim.test ? "cancelled_test" : "cancelled");
    return { ok: true as const, record, balance: walletSummary(workspace).balance };
  }, { einvoices: [key] });

  if (!outcome.ok) {
    const unknown = UNKNOWN_OUTCOME.has(outcome.code);
    return res.status(unknown ? 502 : 422).json({
      error: unknown ? "outcome_unknown" : "rejected",
      code: outcome.code,
      message: unknown ? "We could not confirm the cancel with the portal. Try again: cancelling twice is safe, and you are charged once." : outcome.message,
    });
  }
  return res.json({ einvoice: view(outcome.record), balance: outcome.balance, test: claim.test });
});

/** The e-way bill the portal made with the IRN, kept like any other bill of the account. */
function ewbRecord(input: EinvoiceInput, made: Extract<EinvoiceResult, { ok: true }>["ewb"] & { status: "generated" }, irn: string, now: string): EwbRecord {
  const partBPending = input.transport.mode === "Road" ? !input.transport.vehicleNumber.trim() : !input.transport.docNumber?.trim();
  const place = ({ address, state, pincode }: { address: string; state: string; pincode: string }) => ({ place: placeOf({ address, state }), state: stateFromName(state)?.name ?? state, pincode });
  return {
    id: randomUUID(),
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
    invoiceDate: input.invoiceDate,
    provider: ewbProvider!.id,
    providerBillId: made.ewbNumber,
    ewbNumber: made.ewbNumber,
    status: partBPending ? "part_b_pending" : "active",
    generatedAt: made.generatedAt.toISOString(),
    validUntil: made.validUntil.toISOString(),
    validityDays: made.validityDays,
    lastVerifiedAt: now,
    verificationSource: ewbProvider!.label,
    sellerName: input.seller.name,
    sellerGstin: input.seller.gstin,
    buyerName: input.buyer.name,
    buyerGstin: input.buyer.gstin,
    fromState: stateFromName(input.seller.state)?.name ?? input.seller.state,
    toState: stateFromName(input.buyer.state)?.name ?? input.buyer.state,
    totals: input.totals,
    lines: input.lines.map(({ description, hsn, quantity, unit, taxablePaise, taxRate }) => ({ description, hsn, quantity, unit, taxablePaise, taxRate })),
    transport: input.transport,
    history: [{ at: now, action: "Generated", detail: `With e-invoice IRN ${irn.slice(0, 12)}… · valid for ${made.validityDays} day${made.validityDays === 1 ? "" : "s"}` }],
    extensionCount: 0,
    documentType: input.documentType,
    transactionType: transactionTypeOf(input as never),
    dispatch: place(input.dispatch ?? input.seller),
    delivery: place(input.shipTo ?? input.buyer),
    ...(made.distanceKm ? { nicDistanceKm: made.distanceKm } : {}),
    createdAt: now,
    updatedAt: now,
  } as EwbRecord;
}

export default router;
