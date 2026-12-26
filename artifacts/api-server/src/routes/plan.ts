import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { z } from "zod";
import { claimPlaySubscription, givePlan, openPlan, planView } from "../lib/account-plan";
import { authMode } from "../lib/auth";
import { issueBillingInvoice } from "../lib/billing";
import { pushNotices } from "../lib/notify";
import { playBillingEnabled } from "../lib/play-billing";
import { PLANS, PLAY_BASE_PLANS, playProductOf, TRIAL } from "../lib/plans";
import { audit, peekWorkspace, withWorkspace } from "../lib/store";

/**
 * The account's subscription plan, for apps with plans (lib/account-plan.ts). Older apps never call these, so an
 * account opened only there stays on credits.
 */
export const planRouter: IRouter = Router();

/** "play": sold through Google Play. "sandbox": a test server, where a plan is taken without paying. "off": not sold now. */
const sales = authMode === "sandbox" ? "sandbox" : playBillingEnabled ? "play" : "off";

const catalogue = {
  sales,
  trialPlan: TRIAL,
  plans: PLANS.map((plan) => ({ ...plan, playProduct: playProductOf(plan.id) })),
  playBasePlans: PLAY_BASE_PLANS,
};

/** The plan the account is on (the free trial starts with the first call), what is used of it, and the plans on sale. */
planRouter.get("/plan", async (req, res) => {
  const { view, paidPurchaseIds } = await openPlan(req.workspaceId);
  // Renewals found just now: their invoices and notice, before the answer (a function may be stopped after it).
  for (const id of paidPurchaseIds) await issueBillingInvoice(req.workspaceId, id);
  if (paidPurchaseIds.length) await pushNotices(req.workspaceId);
  return res.json({ ...view, ...catalogue });
});

/** A Google Play subscription the app bought, or found on the phone (a payment finished later, a new phone). Safe to repeat. */
planRouter.post("/plan/play", async (req, res) => {
  if (!playBillingEnabled) return res.status(503).json({ error: "play_billing_off", message: "Google Play payments are not available right now." });
  const parsed = z.object({ purchaseToken: z.string().min(10).max(4096) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Send purchaseToken." });
  const { paidPurchaseIds } = await openPlan(req.workspaceId);
  const result = await claimPlaySubscription(req.workspaceId, parsed.data.purchaseToken);
  if (!result.ok) for (const id of paidPurchaseIds) await issueBillingInvoice(req.workspaceId, id);
  if (!result.ok) return res.status(result.status).json({ error: result.error, message: result.message, ...(result.pending ? { pending: true } : {}) });
  for (const id of [...paidPurchaseIds, ...result.paidPurchaseIds]) await issueBillingInvoice(req.workspaceId, id);
  await pushNotices(req.workspaceId);
  return res.json({ ...planView((await peekWorkspace(req.workspaceId))!), ...catalogue });
});

/** Takes a plan without paying, on a test server only. */
planRouter.post("/plan/test", async (req, res) => {
  if (sales !== "sandbox") return res.status(404).json({ error: "not_found", message: "Not found." });
  const parsed = z.object({ planId: z.enum(["basic", "basic_plus", "standard", "pro", "enterprise"]), period: z.enum(["month", "half", "year"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Choose a plan." });
  await openPlan(req.workspaceId);
  const view = await withWorkspace(req.workspaceId, (workspace) => {
    givePlan(workspace, parsed.data.planId, parsed.data.period, "sandbox", `TEST-${randomUUID().slice(0, 8).toUpperCase()}`);
    audit(workspace, req.actor, "plan.change", parsed.data.planId, "sandbox");
    return planView(workspace);
  });
  return res.json({ ...view, ...catalogue });
});
