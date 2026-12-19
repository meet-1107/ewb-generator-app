import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { z } from "zod";
import { appendLog, audit, currentPeriod, withWorkspace, type SyncRecord, type Workspace } from "../lib/store";
import { adjustAccount, bump } from "../lib/metrics";
import { rateLimit } from "../lib/rate-limit";
import { appVersionSetting, PLAY_STORE_URL } from "../lib/app-version";
import { billingMode, planById, plans, plansAreSamples } from "../lib/plans";
import { ewbProvider } from "../providers/ewb-provider";
import { gstProvider } from "../providers/gst-provider";
import { authMode } from "../lib/auth";
import { gstinApiConfigured } from "../lib/gstinapi";
import { mailer } from "../lib/mailer";
import { creditCosts } from "../lib/wallet";
import { distanceConfigured } from "../lib/distance";
import { consentOf, LEGAL_VERSION, recordConsent } from "../lib/legal";
import { directory } from "../lib/admin-directory";
import { logger } from "../lib/logger";
import { clientOfPlatform } from "../lib/clients";
import { currentContext } from "../lib/context";

const router: IRouter = Router();

/** Whether this account accepted the current Terms & Privacy Policy. */
router.get("/consent", async (req, res) => {
  const accepted = await consentOf(req.workspaceId);
  res.json({ version: LEGAL_VERSION, accepted: accepted ? { version: accepted.version, acceptedAt: accepted.acceptedAt } : null, required: accepted?.version !== LEGAL_VERSION });
});

/** Records acceptance of the current version (the checkbox at sign-up, or the prompt after sign-in). */
router.post("/consent", async (req, res) => {
  const parsed = z.object({ version: z.string().max(40), method: z.enum(["signup", "google", "prompt"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Consent could not be read." });
  if (parsed.data.version !== LEGAL_VERSION) return res.status(409).json({ error: "outdated", message: "The Terms or Privacy Policy changed. Please read and accept the latest version.", version: LEGAL_VERSION });
  const record = await recordConsent(req.workspaceId, { method: parsed.data.method, ip: String(req.ip ?? "").slice(0, 64), userAgent: String(req.header("user-agent") ?? "").slice(0, 200) });
  return res.json({ version: record.version, acceptedAt: record.acceptedAt });
});

router.get("/config", async (_req, res) => {
  const version = await appVersionSetting();
  res.json({
    authMode,
    ewbProvider: ewbProvider ? { id: ewbProvider.id, label: ewbProvider.label, sandbox: ewbProvider.sandbox } : null,
    gstProvider: gstProvider ? { id: gstProvider.id, label: gstProvider.label, sandbox: gstProvider.sandbox } : null,
    billingMode,
    pdfParser: "heuristic-1",
    gstinVerification: gstinApiConfigured,
    emailOtp: authMode === "firebase" && (process.env["OTP_PEPPER"] ?? "").length >= 16 && mailer.configured,
    ewbCredentialsRequired: Boolean(ewbProvider?.needsCredentials),
    creditCosts,
    distanceLookup: distanceConfigured,
    // Android versions still allowed (older ones must update from the Play Store), and the latest one.
    androidUpdate: { minVersionCode: version.minVersionCode, latestVersionCode: version.latestVersionCode, message: version.message, storeUrl: PLAY_STORE_URL },
    // Link for "Video tutorial" in Help & data (e.g. a YouTube video or playlist); changed without an app update.
    // Microsoft Clarity project for session insights in the app (empty = off); changed without an app update.
    clarityProjectId: process.env["CLARITY_PROJECT_ID"]?.trim() || null,
    tutorialVideoUrl: /^https:\/\/\S+$/.test(process.env["TUTORIAL_VIDEO_URL"]?.trim() ?? "") ? process.env["TUTORIAL_VIDEO_URL"]!.trim() : null,
  });
});

router.get("/subscription", async (req, res) => {
  const subscription = await withWorkspace(req.workspaceId, (workspace) => {
    const period = currentPeriod();
    if (workspace.subscription.usagePeriod !== period) {
      workspace.subscription.usagePeriod = period;
      workspace.subscription.usageCount = 0;
    }
    if (workspace.subscription.entitlementState === "trial" && Date.parse(workspace.subscription.renewalAt) < Date.now()) {
      workspace.subscription.entitlementState = "active";
      workspace.subscription.planId = "free";
    }
    return workspace.subscription;
  });
  res.json({ subscription, plan: planById(subscription.planId), plans, plansAreSamples, billingMode });
});

router.post("/subscription/change", async (req, res) => {
  const planId = z.string().safeParse(req.body?.planId);
  if (!planId.success || !plans.some((plan) => plan.id === planId.data)) return res.status(400).json({ error: "bad_request", message: "Choose a plan." });
  if (billingMode !== "sandbox") {
    return res.status(501).json({ error: "billing_off", message: "Plans cannot be bought yet. E-way bills are paid with wallet credits." });
  }
  const subscription = await withWorkspace(req.workspaceId, (workspace) => {
    const plan = planById(planId.data);
    const now = new Date();
    workspace.subscription.planId = plan.id;
    workspace.subscription.entitlementState = "active";
    workspace.subscription.renewalAt = new Date(now.getTime() + 30 * 86_400_000).toISOString();
    workspace.subscription.updatedAt = now.toISOString();
    workspace.subscription.billingHistory.unshift({ at: now.toISOString(), planId: plan.id, amountPaise: 0, reference: `SANDBOX-${randomUUID().slice(0, 8).toUpperCase()}` });
    audit(workspace, req.actor, "subscription.change", plan.id, "sandbox");
    return workspace.subscription;
  });
  return res.json({ subscription, plan: planById(subscription.planId) });
});

/**
 * Last-write-wins sync for user-owned records (invoices, saved parties,
 * products, transporters, business profile). The client sends records that
 * changed since `since`; the server returns everything newer.
 */
const syncSchema = z.object({
  since: z.string().optional(),
  collections: z.record(z.string().regex(/^[a-z]{3,20}$/), z.array(z.object({
    id: z.string().min(1).max(100),
    updatedAt: z.string().max(40).refine((value) => !Number.isNaN(Date.parse(value)), { message: "updatedAt must be an ISO date" }),
    deleted: z.boolean().optional(),
    data: z.unknown().default(null),
  })).max(2000)).refine((collections) => Object.keys(collections).length <= 30, { message: "Too many collections in one sync." }),
});

/** A saved (not draft) invoice or purchase bill, counted once for the admin panel; a deleted one leaves the account's count. */
type InvoiceData = { kind?: string; status?: string; unsaved?: boolean; createdAt?: string } | undefined;
const counted = (record: { deleted?: boolean; data?: unknown } | undefined) => {
  const data = record?.data as InvoiceData;
  return Boolean(record && !record.deleted && data && !data.unsaved && data.status !== "draft");
};
/** A record's own date when it is a real date, else the server time (a bad date must never fail the sync). */
const validDate = (value: unknown, fallback: string) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : fallback);
function countInvoice(workspace: Workspace, before: SyncRecord | undefined, after: { deleted?: boolean; data?: unknown; updatedAt: string }, serverTime: string) {
  const kind = ((after.data ?? before?.data) as InvoiceData)?.kind === "purchase" ? "purchaseBills" : "invoices";
  if (counted(after) && !counted(before)) bump(workspace, kind, 1, validDate((after.data as InvoiceData)?.createdAt, validDate(after.updatedAt, serverTime)));
  else if (!counted(after) && counted(before) && after.deleted) adjustAccount(workspace, kind, -1);
}

/** How far before the client's `since` a sync reads back (covers concurrent syncs and clock skew). */
const SYNC_OVERLAP_MS = 5 * 60_000;

router.post("/sync", async (req, res) => {
  const parsed = syncSchema.safeParse(req.body);
  if (!parsed.success) {
    const badDate = parsed.error.issues.find((issue) => issue.path[issue.path.length - 1] === "updatedAt");
    if (badDate) {
      const [, name, index] = badDate.path;
      return res.status(400).json({ error: "bad_date", message: `A ${String(name)} record (#${Number(index) + 1}) has an invalid updatedAt date.` });
    }
    return res.status(400).json({ error: "bad_request", message: "Sync payload could not be read." });
  }
  if (JSON.stringify(req.body).length > 5_000_000) return res.status(413).json({ error: "too_large", message: "Too much data in one sync." });
  const { collections } = parsed.data;
  // Read back a few minutes before `since`: another device whose sync started earlier but saved
  // later stamps its records before our last `serverTime`; without the overlap we would never see
  // them. Records sent twice are harmless (the app keeps the newest).
  const asked = parsed.data.since && !Number.isNaN(Date.parse(parsed.data.since)) ? parsed.data.since : undefined;
  const since = asked ? new Date(Date.parse(asked) - SYNC_OVERLAP_MS).toISOString() : undefined;
  const serverTime = new Date().toISOString();
  const changes = await withWorkspace(req.workspaceId, (workspace) => {
    for (const [name, records] of Object.entries(collections)) {
      const target = (workspace.sync[name] ??= {});
      for (const record of records) {
        const existing = target[record.id];
        if (!existing || existing.updatedAt < record.updatedAt) {
          if (name === "invoices") countInvoice(workspace, existing, record, serverTime);
          if (name === "business" && record.id === "profile" && !record.deleted) {
            const profile = record.data as { name?: string; gstin?: string } | undefined;
            workspace.profile = { businessName: profile?.name?.trim() || null, gstin: profile?.gstin?.trim().toUpperCase() || null };
          }
          target[record.id] = { ...record, receivedAt: serverTime };
        }
      }
    }
    const out: Record<string, unknown[]> = {};
    for (const [name, records] of Object.entries(workspace.sync)) {
      // By arrival time: a change made offline yesterday but uploaded now is still new to other devices.
      out[name] = Object.values(records).filter((record) => !since || (record.receivedAt ?? record.updatedAt) > since);
    }
    return out;
  }, { sync: since ? { since, keys: Object.entries(collections).flatMap(([name, records]) => records.map((record) => `${name}/${record.id}`)) } : "all" });
  return res.json({ serverTime, changes });
});

/**
 * The app was opened (started, or brought back after a while). One record per open in
 * the `app_opens` log, for daily active users and opens per day in the admin panel.
 * Holds no business data: only who, when and which app build.
 */
router.post("/activity/open", rateLimit({ windowMs: 60_000, max: 6, by: "workspace" }), async (req, res) => {
  const parsed = z.object({ platform: z.enum(["android", "ios", "web"]), appVersion: z.string().max(20) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Activity could not be read." });
  await appendLog("app_opens", { at: new Date().toISOString(), workspaceId: req.workspaceId, platform: parsed.data.platform, appVersion: parsed.data.appVersion });
  // Which app the account uses (admin panel): the stated platform; written only when new or an hour old.
  currentContext().client = clientOfPlatform(parsed.data.platform);
  await withWorkspace(req.workspaceId, () => undefined);
  return res.status(204).end();
});

/** Steps of buying credits in the app, for the admin panel: who opened checkout, reached the payment page, came back without paying, or paid. */
export const PAYMENT_STEPS = ["wallet_opened", "checkout_opened", "checkout_closed", "payment_page_opened", "returned_paid", "returned_unpaid", "payment_error"] as const;

router.post("/activity/payment", rateLimit({ windowMs: 60_000, max: 30, by: "workspace" }), async (req, res) => {
  const parsed = z.object({
    step: z.enum(PAYMENT_STEPS),
    credits: z.number().int().min(0).max(1_000_000).optional(),
    purchaseId: z.string().max(80).optional(),
    note: z.string().max(200).optional(),
    appVersion: z.string().max(20).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Payment step could not be read." });
  const { step, credits, purchaseId, note, appVersion } = parsed.data;
  await appendLog("payment_steps", { at: new Date().toISOString(), workspaceId: req.workspaceId, step, ...(credits !== undefined ? { credits } : {}), ...(purchaseId ? { purchaseId } : {}), ...(note ? { note } : {}), ...(appVersion ? { appVersion } : {}) });
  return res.status(204).end();
});

/** A repeated deletion request within this window returns the first one (no new e-mails). */
const DELETION_REPEAT_MS = 7 * 86_400_000;

/** Where account deletion requests go: SUPPORT_EMAIL, else the first of SUPER_ADMIN_EMAILS. */
function supportAddress() {
  const direct = process.env["SUPPORT_EMAIL"]?.trim();
  if (direct) return direct;
  return (process.env["SUPER_ADMIN_EMAILS"] ?? "").split(",").map((email) => email.trim()).find(Boolean) ?? null;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/**
 * "Delete my account": records the request on the workspace, tells support and
 * confirms to the user. The team deletes the account and data within 7 days.
 */
router.post("/account/delete-request", rateLimit({ windowMs: 60 * 60_000, max: 5, by: "workspace" }), async (req, res) => {
  const parsed = z.object({ reason: z.string().trim().max(500).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "The reason can be at most 500 characters." });
  const reason = parsed.data.reason || undefined;
  const user = await directory().get(req.workspaceId).catch(() => null);
  const email = user?.email ?? undefined;
  const outcome = await withWorkspace(req.workspaceId, (workspace) => {
    const previous = workspace.deletionRequest;
    if (previous && Date.now() - Date.parse(previous.at) < DELETION_REPEAT_MS) return { request: previous, fresh: false, businessName: workspace.profile?.businessName ?? null };
    const request = { at: new Date().toISOString(), ...(reason ? { reason } : {}), ...(email ? { email } : {}) };
    workspace.deletionRequest = request;
    audit(workspace, req.actor, "account.delete_request", req.workspaceId, "requested");
    return { request, fresh: true, businessName: workspace.profile?.businessName ?? null };
  });

  if (outcome.fresh && mailer.configured) {
    const to = supportAddress();
    const lines = [
      `Account deletion requested at ${outcome.request.at}.`,
      `UID: ${req.workspaceId}`,
      `E-mail: ${email ?? "(unknown)"}`,
      `Business: ${outcome.businessName ?? "(not set)"}`,
      `Reason: ${reason ?? "(none given)"}`,
      "",
      "Delete the account and its data within 7 days.",
    ];
    const jobs: Promise<void>[] = [];
    if (to) {
      jobs.push(mailer.send({ to, subject: `Account deletion request: ${email ?? req.workspaceId}`, text: lines.join("\n"), html: lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("") }));
    } else {
      logger.warn({ workspaceId: req.workspaceId }, "Account deletion requested but no SUPPORT_EMAIL or SUPER_ADMIN_EMAILS is set");
    }
    if (email) {
      const text = "We received your request to delete your E-Way Easy account. Your account and data will be deleted within 7 days.\n\nE-way bills you already filed stay on the government e-way bill portal; we cannot delete them there.\n\nIf you did not ask for this, reply to this e-mail or contact support right away.";
      jobs.push(mailer.send({ to: email, subject: "We received your account deletion request", text, html: text.split("\n\n").map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("") }));
    }
    for (const result of await Promise.allSettled(jobs)) {
      if (result.status === "rejected") logger.error({ workspaceId: req.workspaceId, err: (result.reason as Error)?.message }, "Account deletion e-mail failed");
    }
  }
  return res.json({ ok: true, requestedAt: outcome.request.at });
});

router.get("/audit", async (req, res) => {
  const events = await withWorkspace(req.workspaceId, (workspace) => workspace.audit.slice(-100).reverse());
  res.json({ events });
});

export default router;
