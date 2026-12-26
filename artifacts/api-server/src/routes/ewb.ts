import { randomUUID } from "node:crypto";
import { grantWelcomeCredits } from "../lib/welcome";
import type { PlanProblem } from "../lib/account-plan";
import { Router, type IRouter, type Response } from "express";
import { z } from "zod";
import { ewbProvider, type ProviderContext } from "../providers/ewb-provider";
import { LOGIN_MESSAGES, placeOf, testCredentials, transactionTypeOf } from "../providers/gstinapi-ewb-provider";
import { currentContext } from "../lib/context";
import { audit, currentPeriod, withWorkspace, type CewbRecord, type EwbRecord, type Workspace } from "../lib/store";
import { decryptSecret, encryptSecret, loginFingerprint, secretsConfigured } from "../lib/secrets";
import { blockedUsernameMessage, logAttempt, loginHints, noteAttempt } from "../lib/login-checks";
import { blockLoginChecks, CHECK_WINDOW_MS, CHECKS_PER_WINDOW, claimLoginCheck, dropRecheck, queueRecheck } from "../lib/login-recheck";
import { holdCredits, refundCredits, settleCredits, walletSummary } from "../lib/wallet";
import { noticeEwbGenerated, pushNotices } from "../lib/notify";
import { bump } from "../lib/metrics";
import { computeValidity, gstinProblem, nicDocType, stateFromName, VEHICLE_PATTERN, type EwbInput } from "../lib/validation";

const router: IRouter = Router();

const party = z.object({ name: z.string().max(120), gstin: z.string().max(15), address: z.string().max(400), state: z.string().max(60), pincode: z.string().max(6) });
export const inputSchema = z.object({
  invoiceId: z.string().min(1).max(80),
  invoiceNumber: z.string().max(40),
  invoiceDate: z.string().max(10),
  documentType: z.string().max(40),
  challanType: z.string().max(30).optional(),
  challanDesc: z.string().max(40).optional(),
  supplyType: z.enum(["intra", "inter"]),
  placeOfSupply: z.string().max(60).optional(),
  seller: party,
  buyer: party,
  dispatch: z.object({ address: z.string().max(400), state: z.string().max(60), pincode: z.string().max(6) }).optional(),
  shipTo: z.object({ address: z.string().max(400), state: z.string().max(60), pincode: z.string().max(6) }).optional(),
  lines: z.array(z.object({
    description: z.string().max(200),
    hsn: z.string().max(8),
    quantity: z.string().max(20),
    unit: z.string().max(10),
    taxablePaise: z.number().int().min(0).max(1e13),
    // GST rates go up to 40% since 22 Sep 2025.
    taxRate: z.number().min(0).max(40),
  })).min(1).max(200),
  transport: z.object({
    transporterName: z.string().max(120),
    transporterId: z.string().max(15),
    vehicleNumber: z.string().max(15),
    mode: z.string().max(10),
    distanceKm: z.string().max(5),
    docNumber: z.string().max(20).optional(),
    docDate: z.string().max(10).optional(),
    vehicleType: z.enum(["regular", "odc"]).optional(),
  }),
  totals: z.object({ taxable: z.number(), tax: z.number(), total: z.number(), other: z.number().int().optional() }),
});

function providerMissing(res: Response) {
  return res.status(503).json({ error: "provider_not_configured", message: "EWB provider setup required. You can keep preparing drafts." });
}

/** Re-derives time-based status so clients never see a stale "active". */
/** NIC lets Part-B be added to a Part-A-only bill for 15 days; its validity starts only then. */
export const PART_B_WINDOW_MS = 15 * 86_400_000;

export function refreshStatus(record: EwbRecord, now = Date.now()) {
  if (record.status === "cancelled") return record;
  // Older servers saved Part-A-only bills as expired after a day; they still have their 15 days for Part-B.
  const transport = record.transport as Partial<EwbRecord["transport"]> | undefined;
  const noPartB = Boolean(transport) && (transport!.mode === "Road" || !transport!.mode ? !transport!.vehicleNumber : !transport!.docNumber);
  if (record.status === "expired" && noPartB && !record.extensionCount && now <= Date.parse(record.generatedAt) + PART_B_WINDOW_MS) record.status = "part_b_pending";
  if (record.status === "expired") return record;
  const end = record.status === "part_b_pending" ? Math.max(Date.parse(record.validUntil), Date.parse(record.generatedAt) + PART_B_WINDOW_MS) : Date.parse(record.validUntil);
  if (now > end) record.status = "expired";
  return record;
}

/** A Part-A-only bill getting its first Part-B: its validity starts now. */
function startValidity(record: EwbRecord) {
  const km = record.nicDistanceKm ?? Number(record.transport.distanceKm);
  const fresh = computeValidity(new Date(), km || 1, record.transport.vehicleType);
  record.validUntil = fresh.validUntil.toISOString();
  record.validityDays = fresh.days;
}

/** Provider context for `gstin`: its decrypted portal login, or null when the provider doesn't need one. */
function contextFor(workspace: Workspace, gstin: string): ProviderContext | { missing: true } {
  if (!ewbProvider?.needsCredentials) return { credentials: null };
  const saved = workspace.ewbCredentials[gstin];
  if (!saved) return { missing: true };
  // A login that can no longer be read (secret changed, damaged record) has to be entered again.
  try {
    return { credentials: { gstin, username: saved.username, password: decryptSecret(saved.passwordEnc) } };
  } catch {
    return { missing: true };
  }
}

/** A change to one bill (or one consolidation) still running: its credits are held under `targetId`. */
const ACTION_LOCK_MS = 2 * 60_000;

/**
 * Before holding credits for an action: refuses a second one on the same target while the
 * first is running (a double tap would change the bill twice and charge twice), and returns
 * the credits of an earlier attempt that never finished.
 */
function claimTarget(workspace: Workspace, targetId: string, actor: string): "busy" | "free" {
  const now = Date.now();
  for (const entry of workspace.wallet.ledger) {
    if (entry.status !== "held" || entry.targetId !== targetId || entry.kind === "generate") continue;
    if (now - Date.parse(entry.at) < ACTION_LOCK_MS) return "busy";
    refundCredits(workspace, entry.id, "Previous attempt did not finish");
    audit(workspace, actor, "ewb.action", targetId, "stale_hold_returned");
  }
  return "free";
}

function busy(res: Response) {
  return res.status(409).json({ error: "pending", message: "This change is already being sent to the portal. Wait a moment and refresh." });
}

function credentialsMissing(res: Response, gstin: string) {
  return res.status(428).json({ error: "credentials_missing", gstin, message: `Add the e-way bill portal API login for ${gstin} first (Account → E-way bill portal login).` });
}

export function insufficient(res: Response, { cost, balance, plan }: { cost: number; balance: number; plan?: PlanProblem }, what: string) {
  // On a plan: what the plan says, and which part of it (the app offers the plans).
  if (plan) return res.status(402).json({ error: plan.code, feature: plan.feature, message: plan.message });
  return res.status(402).json({ error: "insufficient_credits", cost, balance, message: `${what} needs ${cost} credits. Your wallet has ${balance}. Add credits to continue.` });
}

/** A pending request older than this was left by an instance that stopped mid-call (the function times out at 300 s). */
export const STALE_PENDING_MS = 6 * 60_000;

/**
 * Provider failures after which the bill may or may not exist (no reply, cut
 * connection, provider outage, a reply without a number). Retrying with the
 * same document number is safe: the provider returns the existing bill.
 */
export const UNKNOWN_OUTCOME = new Set(["TIMEOUT", "NETWORK", "PROVIDER_UNAVAILABLE", "HTTP_ERROR", "PROVIDER_ERROR", "NO_NUMBER"]);

function outcomeUnknown(res: Response, reference: string) {
  return res.status(502).json({ error: "outcome_unknown", message: "We could not confirm whether the e-way bill was created. Submit again: the same request is reused, so you get the existing bill and are never charged twice.", reference });
}

/** Document numbers compare without case or surrounding spaces. */
/** The portal keeps one bill per GSTIN + document type + number: challan 5 and invoice 5 are different documents. */
export const docKey = (gstin: string, number: string, documentType = "") => {
  const type = nicDocType(documentType) ?? "INV";
  return `${gstin.trim().toUpperCase()}|${type === "INV" ? "" : `${type}:`}${number.trim().toUpperCase()}`;
};

export function rollUsage(workspace: Workspace) {
  const period = currentPeriod();
  if (workspace.subscription.usagePeriod !== period) {
    workspace.subscription.usagePeriod = period;
    workspace.subscription.usageCount = 0;
  }
}

export function normalize<T extends EwbInput>(input: T): T {
  const upper = (value: string) => value.trim().toUpperCase();
  return {
    ...input,
    invoiceNumber: input.invoiceNumber.trim(),
    seller: { ...input.seller, gstin: upper(input.seller.gstin) },
    buyer: { ...input.buyer, gstin: upper(input.buyer.gstin) || "URP" },
    transport: {
      ...input.transport,
      vehicleNumber: input.transport.vehicleNumber.replace(/[\s-]/g, "").toUpperCase(),
      transporterId: upper(input.transport.transporterId),
    },
  } as T;
}

router.post("/ewb/validate", (req, res) => {
  if (!ewbProvider) return providerMissing(res);
  const parsed = inputSchema.safeParse(req.body?.input);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Some invoice fields could not be read." });
  const result = ewbProvider.validate(normalize(parsed.data));
  return res.json({ ...result, provider: { id: ewbProvider.id, label: ewbProvider.label, sandbox: ewbProvider.sandbox } });
});

router.post("/ewb/generate", async (req, res) => {
  if (!ewbProvider) return providerMissing(res);
  const key = z.string().min(8).max(80).safeParse(req.body?.idempotencyKey);
  const parsed = inputSchema.safeParse(req.body?.input);
  if (!key.success || !parsed.success) return res.status(400).json({ error: "bad_request", message: "Some invoice fields could not be read." });
  const input = normalize(parsed.data);
  currentContext().invoiceId = input.invoiceId;

  // Phase 1: claim the idempotency key and check entitlement/duplicates.
  // Requests are stored under their idempotency key.
  const requestKey = key.data;
  // One submission per document number at a time, whatever key it carries (two queued taps make two keys).
  const lockKey = `doc|${docKey(input.seller.gstin, input.invoiceNumber, input.documentType)}`;
  const claim = await withWorkspace(req.workspaceId, (workspace) => {
    const existing = workspace.requests[requestKey];
    if (existing?.state === "generated" && existing.ewbId) return { kind: "replay" as const, ewb: workspace.ewbs[existing.ewbId] };
    if (existing?.state === "pending") {
      const since = Date.parse(existing.claimedAt ?? existing.createdAt);
      if (Date.now() - since < STALE_PENDING_MS) return { kind: "pending" as const };
      // The attempt never finished: return what it held; this attempt reconciles with the provider.
      refundCredits(workspace, existing.holdId ?? null, "Previous attempt did not finish");
      audit(workspace, req.actor, "ewb.generate", input.invoiceId, "stale_pending_reclaimed");
    }
    // Only an attempt whose outcome is unknown may have created a bill at the portal; a refused one did not.
    // That attempt may have used another key for the same document number (a second phone, a reset key).
    const docLock = workspace.requests[lockKey];
    const retry = existing?.state === "unknown" || existing?.state === "pending" || docLock?.state === "unknown" || docLock?.state === "pending";
    const live = Object.values(workspace.ewbs).filter((ewb) => refreshStatus(ewb).status !== "cancelled");
    const duplicate = live.find((ewb) => ewb.invoiceId === input.invoiceId);
    if (duplicate) return { kind: "duplicate" as const, ewb: duplicate };
    // The portal keys bills by GSTIN + document number: another invoice with this number would get its bill back.
    const sameNumber = live.find((ewb) => docKey(ewb.sellerGstin, ewb.invoiceNumber, ewb.documentType) === docKey(input.seller.gstin, input.invoiceNumber, input.documentType));
    if (sameNumber) return { kind: "duplicate_number" as const, ewb: sameNumber };
    const knownNumbers = Object.values(workspace.ewbs).map((ewb) => ewb.ewbNumber);
    const lock = workspace.requests[lockKey];
    if (lock?.state === "pending" && lock.idempotencyKey !== requestKey && Date.now() - Date.parse(lock.claimedAt ?? lock.createdAt) < STALE_PENDING_MS) {
      return { kind: "pending" as const };
    }
    // A stale attempt under another key never finished: return the credits it held.
    if (lock?.state === "pending" && lock.idempotencyKey !== requestKey) {
      refundCredits(workspace, lock.holdId ?? null, "Previous attempt did not finish");
      audit(workspace, req.actor, "ewb.generate", input.invoiceId, "stale_lock_reclaimed");
    }
    rollUsage(workspace);
    const ctx = contextFor(workspace, input.seller.gstin);
    if ("missing" in ctx) return { kind: "credentials" as const };
    const hold = holdCredits(workspace, "generate", input.invoiceId);
    if (!hold.ok) return { kind: "credits" as const, hold };
    const now = new Date().toISOString();
    const request = existing ?? { id: randomUUID(), idempotencyKey: requestKey, invoiceId: input.invoiceId, state: "pending" as const, createdAt: now };
    request.state = "pending";
    request.claimedAt = now;
    request.holdId = hold.entryId ?? undefined;
    workspace.requests[requestKey] = request;
    workspace.requests[lockKey] = { id: request.id, idempotencyKey: requestKey, invoiceId: input.invoiceId, state: "pending", createdAt: now, claimedAt: now, holdId: hold.entryId ?? undefined };
    // A retry of this request may get back the bill its lost first attempt created; a first attempt may not.
    return { kind: "claimed" as const, requestId: request.id, holdId: hold.entryId, ctx, knownNumbers, retry };
  }, { requests: [requestKey, lockKey], ewbs: "all" });

  if (claim.kind === "replay") return res.json({ ewb: claim.ewb, replay: true });
  if (claim.kind === "pending") return res.status(409).json({ error: "pending", message: "This bill is already being submitted. Wait a moment and refresh." });
  if (claim.kind === "duplicate") return res.status(409).json({ error: "duplicate", message: `This invoice already has e-way bill ${claim.ewb.ewbNumber}.`, ewb: claim.ewb });
  if (claim.kind === "duplicate_number") {
    return res.status(409).json({ error: "duplicate_number", message: `Invoice number ${input.invoiceNumber} already has e-way bill ${claim.ewb.ewbNumber} (for ${claim.ewb.buyerName}). Each invoice needs its own number.` });
  }
  if (claim.kind === "credentials") return credentialsMissing(res, input.seller.gstin);
  if (claim.kind === "credits") return insufficient(res, claim.hold, "Generating an e-way bill");

  // Phase 2: call the provider outside the workspace lock.
  let result: Awaited<ReturnType<typeof ewbProvider.generate>>;
  try {
    result = await ewbProvider.generate(input, claim.ctx);
  } catch {
    await withWorkspace(req.workspaceId, (workspace) => {
      const request = workspace.requests[requestKey]!;
      request.state = "unknown";
      request.safeErrorCode = "PROVIDER_ERROR";
      workspace.requests[lockKey]!.state = "unknown";
      refundCredits(workspace, claim.holdId, "Provider outcome unknown");
      bump(workspace, "ewbAttempts");
      bump(workspace, "ewbFailed");
    }, { requests: [requestKey, lockKey] });
    return outcomeUnknown(res, claim.requestId.slice(0, 8));
  }

  // Phase 3: record the outcome.
  const outcome = await withWorkspace(req.workspaceId, (workspace) => {
    const request = workspace.requests[requestKey]!;
    request.completedAt = new Date().toISOString();
    // Released whatever the outcome; the bill itself (or its absence) now guards the number.
    // An unknown outcome may have made a bill at the portal: a later attempt (any key) may claim it.
    workspace.requests[lockKey]!.state = result.ok ? "generated" : UNKNOWN_OUTCOME.has(result.code) ? "unknown" : "rejected";
    // The bill shows whether the saved portal login works: remember it for the login screen.
    const login = workspace.ewbCredentials[input.seller.gstin.trim().toUpperCase()];
    if (login && result.ok) Object.assign(login, { status: "verified", verifiedAt: new Date().toISOString() });
    if (login && !result.ok && result.code === "LOGIN_INVALID") login.status = "refused";
    if (!result.ok) {
      const unknown = UNKNOWN_OUTCOME.has(result.code);
      request.state = unknown ? "unknown" : "rejected";
      request.safeErrorCode = result.code;
      // Not charged while unknown: the retry that recovers the bill pays for it, once.
      refundCredits(workspace, claim.holdId, unknown ? `Outcome unknown: ${result.code}` : `Rejected: ${result.code}`);
      bump(workspace, "ewbAttempts");
      bump(workspace, "ewbFailed");
      audit(workspace, req.actor, "ewb.generate", input.invoiceId, `${unknown ? "unknown" : "rejected"}:${result.code}`);
      return { ok: false as const, unknown, result };
    }
    // "Already existed" after the client's own automatic retry is the bill its first try made.
    if (result.alreadyExisted && !claim.retry && !result.afterRetry) {
      // The document number already had a bill on the portal (made there, or by an invoice since deleted):
      // that old bill is not this invoice's. Not charged; the invoice needs a new number.
      request.state = "rejected";
      request.safeErrorCode = "DOC_ON_PORTAL";
      refundCredits(workspace, claim.holdId, "Rejected: document number already has an e-way bill on the portal");
      audit(workspace, req.actor, "ewb.generate", input.invoiceId, "rejected:DOC_ON_PORTAL");
      return { ok: false as const, unknown: false, onPortal: { ewbNumber: result.ewbNumber, generatedAt: result.generatedAt } };
    }
    if (claim.knownNumbers.includes(result.ewbNumber)) {
      // The provider handed back a bill this workspace already holds for another invoice.
      request.state = "rejected";
      request.safeErrorCode = "DUPLICATE_DOC";
      refundCredits(workspace, claim.holdId, "Rejected: document number already used");
      audit(workspace, req.actor, "ewb.generate", input.invoiceId, "rejected:DUPLICATE_DOC");
      return { ok: false as const, unknown: false, duplicateOf: result.ewbNumber };
    }
    const now = new Date().toISOString();
    const record: EwbRecord = {
      id: randomUUID(),
      invoiceId: input.invoiceId,
      invoiceNumber: input.invoiceNumber,
      invoiceDate: input.invoiceDate,
      provider: ewbProvider!.id,
      providerBillId: result.providerBillId,
      ewbNumber: result.ewbNumber,
      status: result.partBPending ? "part_b_pending" : "active",
      generatedAt: result.generatedAt.toISOString(),
      validUntil: result.validUntil.toISOString(),
      validityDays: result.validityDays,
      lastVerifiedAt: now,
      verificationSource: ewbProvider!.label,
      sellerName: input.seller.name,
      sellerGstin: input.seller.gstin,
      buyerName: input.buyer.name,
      buyerGstin: input.buyer.gstin,
      fromState: stateFromName(input.seller.state)?.name ?? input.seller.state,
      toState: stateFromName(input.buyer.state)?.name ?? input.buyer.state,
      totals: input.totals,
      lines: input.lines,
      transport: input.transport,
      history: [{ at: now, action: "Generated", detail: `Valid for ${result.validityDays} day${result.validityDays === 1 ? "" : "s"}` }],
      extensionCount: 0,
      documentType: input.documentType,
      ...(input.challanType ? { challanType: input.challanType } : {}),
      transactionType: transactionTypeOf(input),
      dispatch: (({ address, state, pincode }) => ({ place: placeOf({ address, state }), state: stateFromName(state)?.name ?? state, pincode }))(input.dispatch ?? input.seller),
      delivery: (({ address, state, pincode }) => ({ place: placeOf({ address, state }), state: stateFromName(state)?.name ?? state, pincode }))(input.shipTo ?? input.buyer),
      ...(result.distanceKm ? { nicDistanceKm: result.distanceKm } : {}),
      createdAt: now,
      updatedAt: now,
    };
    workspace.ewbs[record.id] = record;
    request.state = "generated";
    request.ewbId = record.id;
    workspace.subscription.usageCount += 1;
    settleCredits(workspace, claim.holdId, { ewbNumber: record.ewbNumber, targetId: record.id });
    audit(workspace, req.actor, "ewb.generate", record.id, "generated");
    noticeEwbGenerated(workspace, record);
    bump(workspace, "ewbAttempts");
    bump(workspace, "ewbsGenerated");
    return { ok: true as const, record, wallet: walletSummary(workspace).balance };
  }, { requests: [requestKey, lockKey], ewbs: [] });

  if (!outcome.ok) {
    if ("onPortal" in outcome && outcome.onPortal) {
      const day = outcome.onPortal.generatedAt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
      return res.status(409).json({ error: "duplicate_number", message: `Invoice number ${input.invoiceNumber} already has e-way bill ${outcome.onPortal.ewbNumber} on the e-way bill portal (generated ${day}). Give this invoice a new number and generate again. No credits were used.` });
    }
    if ("duplicateOf" in outcome) return res.status(409).json({ error: "duplicate_number", message: `Invoice number ${input.invoiceNumber} already has e-way bill ${outcome.duplicateOf}. Each invoice needs its own number.` });
    if (outcome.unknown) return outcomeUnknown(res, claim.requestId.slice(0, 8));
    const failed = outcome.result as Extract<typeof result, { ok: false }>;
    return res.status(422).json({ error: "rejected", code: failed.code, message: failed.message, issues: failed.issues, reference: claim.requestId.slice(0, 8) });
  }
  await pushNotices(req.workspaceId);
  return res.status(201).json({ ewb: outcome.record, balance: outcome.wallet });
});

/** A bill saved while a list was being read can carry a `changedAt` a little before that list's `serverTime`. */
const LIST_OVERLAP_MS = 5 * 60_000;

/**
 * The account's e-way bills, newest first. With `since` (the `serverTime` of an earlier list),
 * only the bills changed after it (`full: false`), for the app to merge into the list it has.
 */
router.get("/ewb", async (req, res) => {
  const serverTime = new Date().toISOString();
  const since = typeof req.query["since"] === "string" && !Number.isNaN(Date.parse(req.query["since"])) ? new Date(Date.parse(req.query["since"]) - LIST_OVERLAP_MS).toISOString() : null;
  const ewbs = await withWorkspace(req.workspaceId, (workspace) =>
    Object.values(workspace.ewbs)
      // The file store loads every bill whatever was asked for.
      .filter((ewb) => !since || (ewb.changedAt ?? "") > since)
      .map((ewb) => refreshStatus(ewb))
      .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)),
  { ewbs: since ? { since } : "all" });
  res.json({ ewbs, full: !since, serverTime, provider: ewbProvider ? { id: ewbProvider.id, label: ewbProvider.label, sandbox: ewbProvider.sandbox } : null });
});

router.get("/ewb/:id", async (req, res) => {
  const ewb = await withWorkspace(req.workspaceId, (workspace) => {
    const record = workspace.ewbs[req.params.id];
    if (!record) return null;
    refreshStatus(record);
    record.lastVerifiedAt = new Date().toISOString();
    return record;
  }, { ewbs: [req.params.id] });
  if (!ewb) return res.status(404).json({ error: "not_found", message: "This e-way bill is not in your workspace." });
  return res.json({ ewb });
});

const movement = { fromPlace: z.string().max(50).optional(), fromState: z.string().max(60).optional() };
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cancel"), reason: z.string().min(1).max(100) }),
  z.object({ action: z.literal("extend"), reason: z.string().min(1).max(100), remainingKm: z.number().int().min(1).max(4000), fromPincode: z.string().max(6).optional(), ...movement }),
  z.object({ action: z.literal("update_vehicle"), reason: z.string().min(1).max(100), vehicleNumber: z.string().min(1).max(15), ...movement }),
]);
const WALLET_ACTION = { cancel: "cancel", extend: "extend", update_vehicle: "part_b" } as const;
const ACTION_NAME = { cancel: "Cancelling an e-way bill", extend: "Extending validity", update_vehicle: "Updating Part-B" } as const;

router.post("/ewb/:id/actions", async (req, res) => {
  if (!ewbProvider) return providerMissing(res);
  const parsed = actionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Add a reason and the required details." });
  const body = parsed.data;
  const current = await withWorkspace(req.workspaceId, (workspace) => {
    const record = workspace.ewbs[req.params.id];
    return record ? structuredClone(refreshStatus(record)) : null;
  }, { ewbs: [req.params.id] });
  if (!current) return res.status(404).json({ error: "not_found", message: "This e-way bill is not in your workspace." });
  if (current.status === "cancelled") return res.status(409).json({ error: "cancelled", message: "This bill is cancelled; no further changes are allowed." });
  if (body.action === "update_vehicle" && current.status === "expired") return res.status(409).json({ error: "expired", message: "The vehicle cannot be changed on an expired bill." });
  if (body.action === "update_vehicle" && current.consolidatedInto) {
    return res.status(409).json({ error: "consolidated", message: `This bill moves under consolidated bill ${current.consolidatedInto}. Change the vehicle on that trip instead.` });
  }

  if (body.action === "update_vehicle" && current.transport.mode === "Road" && !VEHICLE_PATTERN.test(body.vehicleNumber.replace(/[\s-]/g, "").toUpperCase())) {
    return res.status(400).json({ error: "vehicle_format", message: "Vehicle number format looks wrong (example: MH12AB1234)." });
  }
  if (body.action === "extend") {
    // The portal extends only from 8 hours before to 8 hours after the bill expires.
    const toExpiry = Date.parse(current.validUntil) - Date.now();
    if (toExpiry > 8 * 3_600_000) return res.status(409).json({ error: "too_early", message: "A bill can be extended only in the 8 hours before it expires." });
    if (toExpiry < -8 * 3_600_000) return res.status(409).json({ error: "too_late", message: "This bill expired more than 8 hours ago, so it can no longer be extended." });
  }

  const hold = await withWorkspace(req.workspaceId, (workspace) => {
    const ctx = contextFor(workspace, current.sellerGstin);
    if ("missing" in ctx) return { kind: "credentials" as const };
    if (claimTarget(workspace, current.id, req.actor) === "busy") return { kind: "busy" as const };
    const held = holdCredits(workspace, WALLET_ACTION[body.action], current.id);
    if (!held.ok) return { kind: "credits" as const, held };
    return { kind: "held" as const, holdId: held.entryId, ctx };
  });
  if (hold.kind === "credentials") return credentialsMissing(res, current.sellerGstin);
  if (hold.kind === "busy") return busy(res);
  if (hold.kind === "credits") return insufficient(res, hold.held, ACTION_NAME[body.action]);

  const where = { fromPlace: ("fromPlace" in body && body.fromPlace?.trim()) || current.fromState, fromState: ("fromState" in body && body.fromState) || current.fromState, transMode: current.transport.mode, transDocNo: current.transport.docNumber, transDocDate: current.transport.docDate };
  let result;
  try {
    if (body.action === "cancel") result = await ewbProvider.cancel({ ewbNumber: current.ewbNumber, generatedAt: new Date(current.generatedAt), reason: body.reason }, hold.ctx);
    else if (body.action === "extend") result = await ewbProvider.extend({ ewbNumber: current.ewbNumber, validUntil: new Date(current.validUntil), distanceKm: Number(current.transport.distanceKm), remainingKm: body.remainingKm, reason: body.reason, vehicleNumber: current.transport.vehicleNumber, fromPincode: body.fromPincode, ...where }, hold.ctx);
    else result = await ewbProvider.updateVehicle({ ewbNumber: current.ewbNumber, vehicleNumber: body.vehicleNumber.replace(/[\s-]/g, "").toUpperCase(), reason: body.reason, ...where }, hold.ctx);
  } catch {
    result = { ok: false as const, code: "PROVIDER_ERROR", message: "The provider returned an unexpected error." };
  }
  if (!result.ok) {
    const unknown = UNKNOWN_OUTCOME.has(result.code);
    await withWorkspace(req.workspaceId, (workspace) => refundCredits(workspace, hold.holdId, `${unknown ? "Outcome unknown" : "Rejected"}: ${result.code}`));
    if (unknown) {
      // The portal may have applied the change; repeating an extension or cancellation blindly is not safe.
      return res.status(502).json({ error: "outcome_unknown", message: "We could not confirm this change with the e-way bill portal. Check the bill on the portal before trying again. No credits were used." });
    }
    return res.status(422).json({ error: result.code, message: result.message });
  }

  const ewb = await withWorkspace(req.workspaceId, (workspace) => {
    const record = workspace.ewbs[req.params.id]!;
    const now = new Date().toISOString();
    settleCredits(workspace, hold.holdId, { ewbNumber: record.ewbNumber, targetId: record.id });
    if (body.action === "cancel") {
      record.status = "cancelled";
      record.cancelledAt = now;
      bump(workspace, "ewbsCancelled");
      record.cancelReason = body.reason;
      record.history.push({ at: now, action: "Cancelled", detail: body.reason });
    } else if (body.action === "extend") {
      record.validUntil = result.validUntil!.toISOString();
      // Rail / air / ship bills carry a transport document instead of a vehicle number.
      const partB = record.transport.mode === "Road" || !record.transport.mode ? Boolean(record.transport.vehicleNumber) : Boolean(record.transport.docNumber);
      record.status = partB ? "active" : "part_b_pending";
      record.extensionCount += 1;
      record.history.push({ at: now, action: "Validity extended", detail: `${body.reason} · ${body.remainingKm} km remaining` });
    } else {
      const vehicle = body.vehicleNumber.replace(/[\s-]/g, "").toUpperCase();
      record.history.push({ at: now, action: "Vehicle updated", detail: `${record.transport.vehicleNumber || "None"} → ${vehicle} · ${body.reason}` });
      record.transport = { ...record.transport, vehicleNumber: vehicle };
      if (result.validUntil) record.validUntil = result.validUntil.toISOString();
      // NIC starts the validity when Part-B is first entered, not when Part-A was made.
      else if (record.status === "part_b_pending") startValidity(record);
      if (record.status === "part_b_pending") record.status = "active";
    }
    record.updatedAt = now;
    record.lastVerifiedAt = now;
    audit(workspace, req.actor, `ewb.${body.action}`, record.id, "ok");
    return { record, balance: workspace.wallet.balance };
  }, { ewbs: [req.params.id] });
  return res.json({ ewb: ewb.record, balance: ewb.balance });
});

/* ---------- Consolidated e-way bills ---------- */

const consolidateSchema = z.object({
  ewbIds: z.array(z.string().min(1).max(80)).max(100).default([]),
  /** Bills not made in this workspace (a transporter carrying other suppliers' goods), by 12-digit number. */
  otherEwbNumbers: z.array(z.string().regex(/^\d{12}$/)).max(100).default([]),
  /** Whose portal login makes the consolidated bill; defaults to the selected bills' supplier. */
  gstin: z.string().max(15).optional(),
  vehicleNumber: z.string().max(15).default(""),
  fromPlace: z.string().min(1).max(50),
  fromState: z.string().min(1).max(60),
  transMode: z.enum(["Road", "Rail", "Air", "Ship"]).default("Road"),
  transDocNo: z.string().max(20).optional(),
  transDocDate: z.string().max(10).optional(),
});

router.get("/ewb-consolidated", async (req, res) => {
  const cewbs = await withWorkspace(req.workspaceId, (workspace) => Object.values(workspace.cewbs).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)), { cewbs: "all" });
  res.json({ cewbs });
});

router.post("/ewb-consolidated", async (req, res) => {
  if (!ewbProvider) return providerMissing(res);
  const parsed = consolidateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Choose bills and add the vehicle, place and state." });
  const body = {
    ...parsed.data,
    vehicleNumber: parsed.data.vehicleNumber.replace(/[\s-]/g, "").toUpperCase(),
    ewbIds: [...new Set(parsed.data.ewbIds)],
    otherEwbNumbers: [...new Set(parsed.data.otherEwbNumbers)],
    gstin: parsed.data.gstin?.trim().toUpperCase() || undefined,
  };
  if (!body.ewbIds.length && !body.otherEwbNumbers.length) return res.status(400).json({ error: "bad_request", message: "Choose at least one e-way bill." });
  if (body.ewbIds.length + body.otherEwbNumbers.length > 100) return res.status(400).json({ error: "bad_request", message: "A consolidated bill can carry up to 100 e-way bills." });
  if (body.otherEwbNumbers.length && !body.gstin) return res.status(400).json({ error: "bad_request", message: "Choose the GSTIN whose portal login makes the consolidated bill." });
  if (body.transMode === "Road" && !VEHICLE_PATTERN.test(body.vehicleNumber)) return res.status(400).json({ error: "vehicle_format", message: "Vehicle number format looks wrong (example: MH12AB1234)." });
  if (!stateFromName(body.fromState)) return res.status(400).json({ error: "bad_request", message: "Choose the state the vehicle starts from." });
  if (body.transMode !== "Road" && (!body.transDocNo?.trim() || !body.transDocDate?.trim())) return res.status(400).json({ error: "bad_request", message: "Add the transport document number and date for rail, air or ship." });
  const target = `cewb|${[...body.ewbIds, ...body.otherEwbNumbers].sort().join(",")}`.slice(0, 300);

  const claim = await withWorkspace(req.workspaceId, (workspace) => {
    const bills = body.ewbIds.map((id) => workspace.ewbs[id]);
    if (bills.some((bill) => !bill)) return { kind: "error" as const, status: 404, message: "Some selected bills are not in your workspace." };
    const records = bills.map((bill) => refreshStatus(bill!));
    const unusable = records.find((bill) => bill.status === "cancelled" || bill.status === "expired");
    if (unusable) return { kind: "error" as const, status: 409, message: `${unusable.ewbNumber} is ${unusable.status}; only active bills can be consolidated.` };
    const moved = records.find((bill) => bill.consolidatedInto);
    if (moved) return { kind: "error" as const, status: 409, message: `${moved.ewbNumber} is already in consolidated bill ${moved.consolidatedInto}.` };
    // The same bills sent again within minutes (a double tap, a retry): that trip already has its bill.
    const wanted = [...records.map((bill) => bill.ewbNumber), ...body.otherEwbNumbers].sort().join(",");
    const recent = Object.values(workspace.cewbs).find((cewb) => Date.now() - Date.parse(cewb.createdAt) < 10 * 60_000 && [...cewb.ewbNumbers].sort().join(",") === wanted);
    if (recent) return { kind: "error" as const, status: 409, message: `These bills already have consolidated bill ${recent.cewbNumber}, made a few minutes ago.` };
    const gstins = new Set(records.map((bill) => bill.sellerGstin));
    if (!body.gstin && gstins.size > 1) return { kind: "error" as const, status: 409, message: "Consolidate bills from one GSTIN at a time." };
    const gstin = body.gstin ?? records[0]!.sellerGstin;
    const own = new Set(records.map((bill) => bill.ewbNumber));
    const others = body.otherEwbNumbers.filter((number) => !own.has(number));
    const ctx = contextFor(workspace, gstin);
    if ("missing" in ctx) return { kind: "credentials" as const, gstin };
    if (claimTarget(workspace, target, req.actor) === "busy") return { kind: "busy" as const };
    const held = holdCredits(workspace, "consolidate", target);
    if (!held.ok) return { kind: "credits" as const, held };
    return { kind: "held" as const, holdId: held.entryId, ctx, gstin, others, ewbNumbers: [...records.map((bill) => bill.ewbNumber), ...others] };
  }, { ewbs: body.ewbIds, cewbs: "all" });
  if (claim.kind === "error") return res.status(claim.status).json({ error: "not_allowed", message: claim.message });
  if (claim.kind === "credentials") return credentialsMissing(res, claim.gstin);
  if (claim.kind === "busy") return busy(res);
  if (claim.kind === "credits") return insufficient(res, claim.held, "A consolidated e-way bill");

  let result;
  try {
    result = await ewbProvider.consolidate({ ewbNumbers: claim.ewbNumbers, vehicleNumber: body.vehicleNumber, fromPlace: body.fromPlace.trim(), fromState: body.fromState, transMode: body.transMode, transDocNo: body.transDocNo, transDocDate: body.transDocDate }, claim.ctx);
  } catch {
    result = { ok: false as const, code: "PROVIDER_ERROR", message: "The provider returned an unexpected error." };
  }
  if (!result.ok) {
    const unknown = UNKNOWN_OUTCOME.has(result.code);
    await withWorkspace(req.workspaceId, (workspace) => refundCredits(workspace, claim.holdId, `${unknown ? "Outcome unknown" : "Rejected"}: ${result.code}`));
    if (unknown) return res.status(502).json({ error: "outcome_unknown", message: "We could not confirm the consolidated bill with the e-way bill portal. Check the portal before trying again. No credits were used." });
    return res.status(422).json({ error: result.code, message: result.message });
  }

  const saved = await withWorkspace(req.workspaceId, (workspace) => {
    const now = new Date().toISOString();
    const cewb: CewbRecord = {
      id: randomUUID(),
      cewbNumber: result.cewbNumber,
      provider: ewbProvider!.id,
      ewbIds: body.ewbIds,
      ewbNumbers: claim.ewbNumbers,
      ...(claim.others.length ? { otherEwbNumbers: claim.others } : {}),
      gstin: claim.gstin,
      vehicleNumber: body.vehicleNumber,
      fromPlace: body.fromPlace.trim(),
      fromState: stateFromName(body.fromState)!.name,
      transMode: body.transMode,
      transDocNo: body.transDocNo,
      transDocDate: body.transDocDate,
      generatedAt: result.generatedAt.toISOString(),
      createdAt: now,
    };
    workspace.cewbs[cewb.id] = cewb;
    for (const id of body.ewbIds) {
      const record = workspace.ewbs[id]!;
      record.consolidatedInto = cewb.cewbNumber;
      if (body.transMode === "Road") record.transport = { ...record.transport, vehicleNumber: body.vehicleNumber };
      if (record.status === "part_b_pending") {
        startValidity(record);
        record.status = "active";
      }
      const carrier = body.transMode === "Road" ? `vehicle ${body.vehicleNumber}` : `${body.transMode.toLowerCase()} doc ${body.transDocNo ?? ""}`.trim();
      record.history.push({ at: now, action: "Consolidated", detail: `Moved under consolidated bill ${cewb.cewbNumber} · ${carrier}` });
      record.updatedAt = now;
    }
    settleCredits(workspace, claim.holdId, { ewbNumber: cewb.cewbNumber, targetId: cewb.id });
    audit(workspace, req.actor, "ewb.consolidate", cewb.id, "ok");
    return { cewb, balance: workspace.wallet.balance };
  }, { cewbs: [], ewbs: body.ewbIds });
  return res.status(201).json(saved);
});

/* ---------- E-way bill portal API login (per GSTIN) ---------- */

router.get("/ewb-credentials", async (req, res) => {
  const credentials = await withWorkspace(req.workspaceId, (workspace) =>
    Object.values(workspace.ewbCredentials).map(({ gstin, username, updatedAt, status, verifiedAt }) => ({ gstin, username, updatedAt, status: status ?? null, verifiedAt: verifiedAt ?? null })),
  );
  // provider: "none" when the server has no e-way bill provider (e.g. GSTINAPI_KEY missing), so the app does not call it sandbox.
  res.json({ credentials, required: Boolean(ewbProvider?.needsCredentials), canStore: secretsConfigured, provider: ewbProvider ? (ewbProvider.sandbox ? "test" : "live") : "none", providerId: ewbProvider?.id ?? null });
});

/**
 * Saving a login asks the portal to check it. No limit of our own: gstinapi.in already allows only
 * 3 checks per GSTIN every 15 minutes, and its 429 is explained to the user (the login is saved unchecked).
 */
router.put("/ewb-credentials", async (req, res) => {
  const parsed = z.object({ gstin: z.string().length(15), username: z.string().min(1).max(60), password: z.string().min(1).max(100) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Please enter your GSTIN, API username and password." });
  const gstin = parsed.data.gstin.trim().toUpperCase();
  if (gstinProblem(gstin)) return res.status(400).json({ error: "bad_request", message: gstinProblem(gstin) });
  if (!secretsConfigured) return res.status(503).json({ error: "not_configured", message: "The server cannot store passwords securely yet (EWB_CREDENTIALS_SECRET is not set)." });
  // Check the login with the portal first so a typo is caught now, not at generation.
  let check: { valid: boolean | null; message: string; rateLimited?: boolean; detail?: string } = { valid: null, message: "" };
  // Pasted logins often carry spaces or invisible characters, which the portal refuses.
  const username = cleanLogin(parsed.data.username);
  const password = parsed.data.password.replace(INVISIBLE, "").trim();
  if (!username || !password) return res.status(400).json({ error: "bad_request", message: "Please enter your GSTIN, API username and password." });
  const fingerprint = loginFingerprint(gstin, username, password);
  // Every check is kept in the account's audit log and its login attempts (what changed, the portal's words), for support.
  const note = (outcome: string, portal?: string) => withWorkspace(req.workspaceId, (workspace) => {
    audit(workspace, req.actor, "ewb.credentials.check", gstin, outcome);
    return noteAttempt(workspace, { gstin, username, password, outcome, portal });
  }).then((attempt) => logAttempt(req.workspaceId, attempt)).catch(() => undefined);
  const hintsFor = () => withWorkspace(req.workspaceId, (workspace) => loginHints(gstin, username, password, workspace.loginAttempts ?? [])).catch(() => []);
  let checksLeft: number | undefined;
  let retryAt: string | undefined;
  if (ewbProvider?.id === "gstinapi") {
    // A username that can never work (no _API_: the GSTIN, an e-mail, the normal login) is never sent.
    const blocked = blockedUsernameMessage(username);
    if (blocked) {
      await note("blocked_input");
      return res.status(400).json({ error: "credentials_invalid", blocked: true, message: blocked });
    }
    // gstinapi.in allows 3 checks per GSTIN every 15 minutes. Spend one only when it can help:
    // never on a login the portal just refused, never while the provider is refusing checks anyway.
    const gate = await withWorkspace(req.workspaceId, (workspace) => {
      const now = Date.now();
      const refused = workspace.refusedLogins?.[gstin];
      if (refused && refused.fingerprint === fingerprint && now - Date.parse(refused.at) < REFUSED_MEMORY_MS) return { kind: "refused" as const, at: refused.at };
      return claimLoginCheck(workspace, gstin, now);
    });
    if (gate.kind === "refused") {
      const hints = await hintsFor();
      await note("refused_again_skipped", PORTAL_108);
      const again = istTime(new Date(Date.parse(gate.at) + REFUSED_MEMORY_MS).toISOString());
      return res.status(400).json({ error: "credentials_invalid", repeated: true, portal: PORTAL_108, hints, message: `You entered the same username and password that the portal refused at ${istTime(gate.at)}, so it was not sent again yet (only 3 checks are allowed every 15 minutes). If a field is wrong, change it and try again. If you fixed it on the portal instead (for example the GSP), save this same login again after ${again}.` });
    }
    if (gate.kind === "blocked") {
      // No call: it could only come back 429. Saved unchecked; the first bill checks it.
      retryAt = gate.until;
      check = { valid: null, rateLimited: true, message: `${LOGIN_MESSAGES.rateLimited} Next check possible after ${istTime(gate.until)}.` };
    } else {
      checksLeft = gate.left;
      try {
        check = await testCredentials({ gstin, username, password });
      } catch {
        check = { valid: null, message: LOGIN_MESSAGES.unavailable };
      }
      if (check.rateLimited) {
        // The provider counted checks we did not see (another device, an earlier version): wait it out.
        retryAt = new Date(Date.now() + CHECK_WINDOW_MS).toISOString();
        checksLeft = 0;
        check = { ...check, message: `${LOGIN_MESSAGES.rateLimited} Next check possible after ${istTime(retryAt)}.` };
        await withWorkspace(req.workspaceId, (workspace) => blockLoginChecks(workspace, gstin, retryAt!));
      }
    }
    if (check.valid === false) {
      // Hints are worked out before this attempt is added, so it is not counted against itself.
      const hints = await hintsFor();
      await withWorkspace(req.workspaceId, (workspace) => {
        (workspace.refusedLogins ??= {})[gstin] = { fingerprint, at: new Date().toISOString() };
      });
      await note("refused", check.detail || PORTAL_108);
      // A saved login that works is left as it is: only this new one was refused.
      const left = checksLeft !== undefined ? ` Checks left in this 15-minute window: ${checksLeft} of ${CHECKS_PER_WINDOW}.` : "";
      const portal = (check.detail || PORTAL_108).slice(0, 200);
      // The portal's own words lead the message, so apps of every version show them.
      return res.status(400).json({ error: "credentials_invalid", message: `Portal said: "${portal}". The portal gives this answer whether the username, the password or the GSP is wrong. ${check.message}${left}`, checksLeft, portal, hints, ...(check.detail ? { detail: check.detail.slice(0, 200) } : {}) });
    }
    await note(check.valid === true ? "valid" : check.rateLimited ? "unchecked_rate_limited" : "unchecked", check.detail);
  }
  const saved = await withWorkspace(req.workspaceId, (workspace) => {
    const updatedAt = new Date().toISOString();
    const status = check.valid === true || ewbProvider?.id !== "gstinapi" ? "verified" as const : "unchecked" as const;
    workspace.ewbCredentials[gstin] = { gstin, username, passwordEnc: encryptSecret(password), updatedAt, status, ...(status === "verified" ? { verifiedAt: updatedAt } : {}) };
    // Saved: a refusal of an earlier login no longer applies.
    if (check.valid === true) delete workspace.refusedLogins?.[gstin];
    audit(workspace, req.actor, "ewb.credentials.save", gstin, "ok");
    return { gstin, username, updatedAt };
  });
  // First portal login of a GSTIN that never had free credits: the trial credits, only once the
  // portal has accepted the login (an unchecked one could be made up to collect them).
  const welcome = check.valid === true || ewbProvider?.id !== "gstinapi" ? await grantWelcomeCredits(req.workspaceId, gstin) : { granted: 0, balance: undefined };
  // Saved unchecked: the server checks it again by itself (lib/login-recheck.ts) and notifies the user.
  const unchecked = ewbProvider?.id === "gstinapi" && check.valid !== true;
  if (unchecked) await queueRecheck(req.workspaceId, gstin, retryAt ?? new Date(Date.now() + CHECK_WINDOW_MS).toISOString()).catch(() => undefined);
  else await dropRecheck(req.workspaceId, gstin).catch(() => undefined);
  const message = !unchecked ? check.message || LOGIN_MESSAGES.verified
    : check.rateLimited && retryAt ? `Saved. The portal allows only 3 checks every 15 minutes, so it could not be checked now. We will check it ourselves after ${istTime(retryAt)} and send you a notification.`
      : "Saved. The portal did not answer just now. We will check it again ourselves and send you a notification.";
  return res.json({ credential: saved, checked: check.valid === true, rateLimited: Boolean(check.rateLimited), checksLeft, retryAt, message, welcomeCredits: welcome.granted, balance: welcome.balance });
});

/** What the portal answers for every wrong login, whichever field is wrong. */
const PORTAL_108 = "Invalid login credentials. (code 108)";

/**
 * A refused login is not sent again for this long: a quick repeat would only be refused again and use up
 * one of the 3 checks. Kept to one check window (it was 24 hours), because the user may fix the portal side
 * (the GSP, a new API user) and then save the very same username and password again.
 */
const REFUSED_MEMORY_MS = 15 * 60_000;
export const INVISIBLE = /[​-‍⁠﻿­]/g;
/** Usernames never contain spaces: drop them along with invisible characters from copy-paste. */
export const cleanLogin = (value: string) => value.replace(INVISIBLE, "").replace(/\s+/g, "");
const istTime = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

router.delete("/ewb-credentials/:gstin", async (req, res) => {
  const gstin = req.params.gstin.toUpperCase();
  await withWorkspace(req.workspaceId, (workspace) => {
    delete workspace.ewbCredentials[gstin];
    audit(workspace, req.actor, "ewb.credentials.delete", gstin, "ok");
  });
  return res.json({ ok: true });
});

export default router;
