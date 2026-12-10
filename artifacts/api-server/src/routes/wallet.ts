import { timingSafeEqual } from "node:crypto";
import { Router, type IRouter, type Request } from "express";
import { z } from "zod";
import { authMode } from "../lib/auth";
import { logger } from "../lib/logger";
import { createPaymentLink, creditPacks, creditPricePaise, fetchPaymentLink, MAX_PURCHASE, MIN_PURCHASE, razorpayConfigured, webhookSignatureValid } from "../lib/payments";
import { appendLog, audit, peekWorkspace, withWorkspace, type Workspace } from "../lib/store";
import { addCredits, walletHistory, walletSummary } from "../lib/wallet";
import { billingInvoiceHtml, emailBillingInvoice, issueBillingInvoice, type BillingInvoice } from "../lib/billing";
import { readDoc } from "../lib/store";
import { createClaim, upiPayee, UTR_PATTERN } from "../lib/upi";
import { bump } from "../lib/metrics";
import { claimPlayPurchase, playApi, playBillingEnabled, playBillingPricing, playPackageName, playProducts, tokenHash } from "../lib/play-billing";
import { noticeCreditsBought, noticeCreditsChanged, noticePaymentFailed, pushNotices } from "../lib/notify";

/**
 * PAYMENTS_ENABLED=false stops new purchases (the app then shows "Request credits"). Payment links
 * already paid are still credited by the webhook, so nobody who paid is left without credits.
 */
const paymentsSwitchedOff = process.env["PAYMENTS_ENABLED"]?.trim().toLowerCase() === "false";
const paymentsMode = paymentsSwitchedOff ? "off" : razorpayConfigured ? "razorpay" : authMode === "sandbox" ? "sandbox" : "off";

/**
 * The website (header x-client: web) may take UPI payments; the Play Store app may not while it
 * sells credits through Google Play Billing (Play policy), so the app gets upi: null then.
 */
const fromWebsite = (req: Request) => req.header("x-client")?.trim().toLowerCase() === "web";
const upiFor = (req: Request) => (playBillingEnabled && !fromWebsite(req) ? null : upiPayee());

function pricing(req: Request) {
  return { creditPricePaise, packs: creditPacks, min: MIN_PURCHASE, max: MAX_PURCHASE, payments: paymentsMode, upi: upiFor(req), playBilling: fromWebsite(req) ? null : playBillingPricing() };
}

/** Marks a purchase paid and adds its credits exactly once. */
export function settlePurchase(workspace: Workspace, purchaseId: string, paymentId?: string) {
  const purchase = workspace.purchases[purchaseId];
  if (!purchase || purchase.status === "paid") return false;
  purchase.status = "paid";
  purchase.paidAt = new Date().toISOString();
  purchase.paymentId = paymentId;
  addCredits(workspace, purchase.credits, `Bought for ₹${(purchase.amountPaise / 100).toFixed(2)}${paymentId ? ` · ${paymentId}` : purchase.provider === "sandbox" ? " · test purchase" : ""}`, purchaseId);
  audit(workspace, "payments", "wallet.purchase", purchaseId, "paid");
  noticeCreditsBought(workspace, purchase.amountPaise, purchase.credits);
  bump(workspace, "paymentsPaid");
  bump(workspace, "paidPaise", purchase.amountPaise);
  bump(workspace, "creditsSold", purchase.credits);
  return true;
}

/** Signed-in wallet routes (mounted after requireWorkspace). */
export const walletRouter: IRouter = Router();

/** Asks Razorpay about an unpaid link and credits it once if it was paid. */
async function recheckPurchase(req: Request, purchaseId: string, { timeoutMs }: { timeoutMs?: number } = {}) {
  const current = await withWorkspace(req.workspaceId, (workspace) => structuredClone(workspace.purchases[purchaseId] ?? null));
  if (!current || current.status !== "created" || current.provider !== "razorpay") return;
  try {
    const link = await fetchPaymentLink(current.id, { timeoutMs });
    if (link.status === "paid" && link.amountPaid >= current.amountPaise) {
      const credited = await withWorkspace(req.workspaceId, (workspace) => settlePurchase(workspace, current.id, link.paymentId));
      if (credited) {
        await issueBillingInvoice(req.workspaceId, current.id);
        await pushNotices(req.workspaceId);
      }
    } else if (link.status !== "created") {
      const failed = await withWorkspace(req.workspaceId, (workspace) => {
        const purchase = workspace.purchases[current.id]!;
        if (purchase.status !== "created") return false;
        purchase.status = link.status;
        noticePaymentFailed(workspace, purchase.amountPaise, link.status);
        return true;
      });
      if (failed) await pushNotices(req.workspaceId);
    }
  } catch (error) {
    req.log?.warn({ err: (error as Error).message }, "Razorpay status check failed");
  }
}

/** Timeout of each Razorpay re-check made while the wallet loads. */
const RECHECK_TIMEOUT_MS = 4_000;

walletRouter.get("/wallet", async (req, res) => {
  // A payment finished after the app was closed (and missed by the webhook) is credited
  // the next time the wallet loads: the newest unpaid links of the last 7 days are re-checked.
  // They are checked in parallel with a short timeout, and never hold up or fail the wallet itself.
  try {
    const since = Date.now() - 7 * 86_400_000;
    const unpaid = await withWorkspace(req.workspaceId, (workspace) => Object.values(workspace.purchases)
      .filter((purchase) => purchase.status === "created" && purchase.provider === "razorpay" && Date.parse(purchase.createdAt) > since)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5).map((purchase) => purchase.id));
    if (unpaid.length) {
      const checks = Promise.allSettled(unpaid.map((id) => recheckPurchase(req, id, { timeoutMs: RECHECK_TIMEOUT_MS })));
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([checks, new Promise((resolve) => { timer = setTimeout(resolve, RECHECK_TIMEOUT_MS + 1_000); })]);
      clearTimeout(timer);
    }
  } catch (error) {
    req.log?.warn({ err: (error as Error).message }, "Pending payment re-check failed");
  }
  res.json({ ...(await withWorkspace(req.workspaceId, (workspace) => walletSummary(workspace))), pricing: pricing(req) });
});

walletRouter.get("/wallet/history", async (req, res) => {
  // month: YYYY-MM, or empty for every month. limit/before: one page after the entry `before`.
  const month = typeof req.query["month"] === "string" ? req.query["month"] : "";
  const limit = Number(req.query["limit"]) || 0;
  const before = typeof req.query["before"] === "string" ? req.query["before"].slice(0, 100) : undefined;
  if ((month || !limit) && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: "bad_request", message: "Choose a month as YYYY-MM." });
  const page = limit ? { before, limit: Math.min(Math.max(Math.trunc(limit), 1), 100) } : undefined;
  return res.json(await withWorkspace(req.workspaceId, (workspace) => walletHistory(workspace, month, page)));
});

walletRouter.post("/wallet/purchase", async (req, res) => {
  const parsed = z.object({ credits: z.number().int().min(MIN_PURCHASE).max(MAX_PURCHASE) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: `Choose between ${MIN_PURCHASE} and ${MAX_PURCHASE} credits.` });
  const credits = parsed.data.credits;
  const amountPaise = credits * creditPricePaise;
  if (paymentsMode === "off") return res.status(503).json({ error: "payments_off", message: "Online payment is not set up yet. Use “Request credits” instead." });

  if (paymentsMode === "sandbox") {
    const result = await withWorkspace(req.workspaceId, (workspace) => {
      const id = `sbx_${Date.now().toString(36)}`;
      workspace.purchases[id] = { id, provider: "sandbox", credits, amountPaise, status: "created", createdAt: new Date().toISOString() };
      settlePurchase(workspace, id);
      return { purchase: workspace.purchases[id]!, balance: workspace.wallet.balance };
    });
    const invoice = await issueBillingInvoice(req.workspaceId, result.purchase.id);
    await pushNotices(req.workspaceId);
    return res.status(201).json({ ...result, purchase: { ...result.purchase, invoiceNumber: invoice?.number } });
  }

  let link: { id: string; shortUrl: string };
  try {
    link = await createPaymentLink({ workspaceId: req.workspaceId, credits, amountPaise });
  } catch (error) {
    req.log?.error({ err: (error as Error).message }, "Razorpay link failed");
    return res.status(502).json({ error: "payment_unavailable", message: "Could not start the payment. Try again in a moment." });
  }
  const purchase = await withWorkspace(req.workspaceId, (workspace) => {
    workspace.purchases[link.id] = { id: link.id, provider: "razorpay", credits, amountPaise, status: "created", shortUrl: link.shortUrl, createdAt: new Date().toISOString() };
    return workspace.purchases[link.id];
  });
  return res.status(201).json({ purchase });
});

/**
 * Paid by UPI to the owner's UPI ID: the user sends the 12-digit UTR; the purchase waits for an
 * admin to see the money and approve it (admin: /upi-claims). A UTR can be claimed only once.
 */
walletRouter.post("/wallet/upi-claim", async (req, res) => {
  if (!upiFor(req)) return res.status(503).json({ error: "upi_off", message: "UPI payment is not available right now." });
  const parsed = z.object({ credits: z.number().int().min(MIN_PURCHASE).max(MAX_PURCHASE), utr: z.string() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: `Choose between ${MIN_PURCHASE} and ${MAX_PURCHASE} credits.` });
  const utr = parsed.data.utr.replace(/\s/g, "");
  if (!UTR_PATTERN.test(utr)) return res.status(400).json({ error: "bad_utr", message: "Enter the 12-digit UPI reference (UTR) from your UPI app's payment details." });
  const credits = parsed.data.credits;
  const amountPaise = credits * creditPricePaise;
  const purchaseId = `upi_${utr}`;
  const createdAt = new Date().toISOString();
  const fresh = await createClaim({ utr, uid: req.workspaceId, purchaseId, credits, amountPaise, status: "pending", createdAt });
  if (!fresh) return res.status(409).json({ error: "utr_used", message: "This UPI reference was already submitted. If you paid again, send the new payment's reference." });
  const purchase = await withWorkspace(req.workspaceId, (workspace) => {
    workspace.purchases[purchaseId] = { id: purchaseId, provider: "upi", credits, amountPaise, status: "created", utr, createdAt };
    audit(workspace, req.actor, "wallet.upi_claim", purchaseId, "pending");
    return workspace.purchases[purchaseId];
  });
  return res.status(201).json({ purchase, message: "Payment details received. Credits are added as soon as we confirm the payment, usually within a few hours." });
});

/**
 * Google Play Billing (lib/play-billing.ts): the app sends the token of a consumable credit pack it
 * bought; the server checks it with Google and credits it once. Safe to repeat: the app re-sends
 * unfinished purchases when the wallet opens, and a token already credited answers alreadyCredited.
 */
walletRouter.post("/wallet/play-purchase", async (req, res) => {
  if (!playBillingEnabled) return res.status(503).json({ error: "play_billing_off", message: "Google Play payments are not available right now." });
  const parsed = z.object({ productId: z.string().min(1).max(200), purchaseToken: z.string().min(10).max(4096) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Send productId and purchaseToken." });
  const { productId, purchaseToken } = parsed.data;
  const credits = playProducts[productId];
  if (!credits) return res.status(400).json({ error: "unknown_product", message: "This credit pack is not sold any more." });

  let purchase;
  try {
    purchase = await playApi().getProductPurchase(playPackageName, productId, purchaseToken);
  } catch (error) {
    const status = (error as { status?: number }).status;
    req.log?.error({ err: (error as Error).message, productId }, "Google Play purchase check failed");
    // 400/404/410 from Google: the token is not a purchase of this app and product.
    if (status === 400 || status === 404 || status === 410) return res.status(400).json({ error: "bad_purchase", message: "Google Play does not know this purchase." });
    return res.status(502).json({ error: "play_unavailable", message: "Could not check the payment with Google Play. It is checked again when you open the wallet." });
  }
  if (purchase.purchaseState === 2) return res.status(202).json({ pending: true, message: "Payment pending. Credits are added when Google confirms the payment." });
  if (purchase.purchaseState !== 0) return res.status(400).json({ error: "purchase_cancelled", message: "This Google Play payment was cancelled." });

  const orderId = purchase.orderId?.trim() || null;
  const safeOrder = orderId?.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 100);
  const { claim } = await claimPlayPurchase({ purchaseToken, uid: req.workspaceId, productId, orderId, credits, purchaseId: `play_${safeOrder || tokenHash(purchaseToken)}`, createdAt: new Date().toISOString() });
  if (claim.uid !== req.workspaceId) return res.status(409).json({ error: "purchase_used", message: "This Google Play purchase was already used by another account." });

  // Also runs for a token claimed before: settlePurchase credits a purchase only once, so a claim
  // saved just before the server stopped is still credited by the app's retry.
  const result = await withWorkspace(req.workspaceId, (workspace) => {
    if (!workspace.purchases[claim.purchaseId]) {
      // amountPaise is the list price (credits × credit price), not what Google charged: Play's
      // purchase API does not return the price paid (see Play Console order reports), and a price
      // sent by the app cannot be trusted. amountSource "list" marks it.
      workspace.purchases[claim.purchaseId] = {
        id: claim.purchaseId, provider: "play", credits: claim.credits, amountPaise: claim.credits * creditPricePaise, amountSource: "list",
        status: "created", createdAt: claim.createdAt,
      };
    }
    const credited = settlePurchase(workspace, claim.purchaseId, claim.orderId ?? undefined);
    return { credited, balance: workspace.wallet.balance, purchase: structuredClone(workspace.purchases[claim.purchaseId]!) };
  });
  // Best effort: the app consumes it too (finishTransaction with isConsumable).
  if (purchase.consumptionState !== 1) {
    playApi().consume(playPackageName, productId, purchaseToken).catch((error: Error) => req.log?.warn({ err: error.message, purchaseId: claim.purchaseId }, "Google Play consume failed"));
  }
  if (!result.credited) return res.json({ alreadyCredited: true, balance: result.balance, purchase: result.purchase });
  const invoice = await issueBillingInvoice(req.workspaceId, claim.purchaseId);
  await pushNotices(req.workspaceId);
  return res.json({ credited: true, balance: result.balance, purchase: { ...result.purchase, invoiceNumber: invoice?.number ?? result.purchase.invoiceNumber } });
});

/** Re-checks a pending purchase with Razorpay (used when the user returns from the payment page). */
walletRouter.get("/wallet/purchase/:id", async (req, res) => {
  const exists = await withWorkspace(req.workspaceId, (workspace) => Boolean(workspace.purchases[req.params.id]));
  if (!exists) return res.status(404).json({ error: "not_found", message: "Purchase not found." });
  await recheckPurchase(req, req.params.id);
  return res.json(await withWorkspace(req.workspaceId, (workspace) => ({ purchase: workspace.purchases[req.params.id], balance: workspace.wallet.balance })));
});

/** Billing invoices (date-wise, newest first) and every payment attempt. Older paid purchases get their invoice here. */
walletRouter.get("/wallet/invoices", async (req, res) => {
  const purchases = await withWorkspace(req.workspaceId, (workspace) => Object.values(workspace.purchases).map((purchase) => structuredClone(purchase)));
  for (const purchase of purchases) {
    if (purchase.status === "paid" && !purchase.invoiceNumber) purchase.invoiceNumber = (await issueBillingInvoice(req.workspaceId, purchase.id, { email: false }))?.number;
  }
  const paid = purchases.filter((purchase) => purchase.status === "paid" && purchase.invoiceNumber);
  const invoices = (await Promise.all(paid.map((purchase) => readDoc<BillingInvoice>("billing_invoices", purchase.id)))).filter((invoice): invoice is BillingInvoice => Boolean(invoice));
  invoices.sort((a, b) => b.paidAt.localeCompare(a.paidAt));
  const payments = purchases.sort((a, b) => (b.paidAt ?? b.createdAt).localeCompare(a.paidAt ?? a.createdAt)).slice(0, 200)
    .map(({ id, provider, credits, amountPaise, status, createdAt, paidAt, paymentId, invoiceNumber }) => ({ id, provider, credits, amountPaise, status, createdAt, paidAt, paymentId, invoiceNumber }));
  res.json({ invoices, payments });
});

async function ownInvoice(req: Request) {
  const id = String(req.params["id"] ?? "");
  const owned = await withWorkspace(req.workspaceId, (workspace) => workspace.purchases[id]?.status === "paid");
  return owned ? (await readDoc<BillingInvoice>("billing_invoices", id)) ?? issueBillingInvoice(req.workspaceId, id, { email: false }) : null;
}

/** One invoice and its printable page (the app saves or shares it as a PDF). */
walletRouter.get("/wallet/invoices/:id", async (req, res) => {
  const invoice = await ownInvoice(req);
  if (!invoice) return res.status(404).json({ error: "not_found", message: "Invoice not found." });
  return res.json({ invoice, html: billingInvoiceHtml(invoice) });
});

/** Emails the invoice again to the account email. */
walletRouter.post("/wallet/invoices/:id/email", async (req, res) => {
  const invoice = await ownInvoice(req);
  if (!invoice) return res.status(404).json({ error: "not_found", message: "Invoice not found." });
  const sent = await emailBillingInvoice({ ...invoice, emailedAt: undefined });
  if (!sent.emailedAt) return res.status(502).json({ error: "email_failed", message: "Could not send the email. Try again in a moment." });
  return res.json({ emailedTo: sent.emailedTo, emailedAt: sent.emailedAt });
});

/** Public routes (mounted before requireWorkspace). */
export const adminRouter: IRouter = Router();
const adminToken = process.env["WALLET_ADMIN_TOKEN"] ?? "";

/**
 * Owner-only top-up: POST /api/admin/wallet/topup with header
 * `x-admin-token: <WALLET_ADMIN_TOKEN>` and { workspaceId, credits, reference, note }.
 * The workspace ID of a signed-in user is their Firebase UID. `reference` is an
 * idempotency key: a repeat with the same reference credits nothing and returns
 * the first result (replay: true). An unknown workspace is a 404, never created.
 */
adminRouter.post("/admin/wallet/topup", async (req, res) => {
  const given = Buffer.from(req.header("x-admin-token") ?? "");
  const expected = Buffer.from(adminToken);
  if (adminToken.length < 16 || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return res.status(401).json({ error: "unauthorized", message: "Admin token required." });
  }
  const parsed = z.object({
    workspaceId: z.string().regex(/^[A-Za-z0-9_-]{6,80}$/),
    credits: z.number().int().min(1).max(1_000_000),
    reference: z.string().regex(/^[A-Za-z0-9_.:-]{4,80}$/),
    note: z.string().max(120).default("Credits added"),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "bad_request", message: "Send workspaceId, credits (whole number), a unique reference (4-80 letters, digits, _ . : -) and an optional note." });
  const { workspaceId, credits, reference, note } = parsed.data;
  if (!(await peekWorkspace(workspaceId))) return res.status(404).json({ error: "not_found", message: "No account with this workspace ID." });
  const entryId = `topup_${reference}`;
  const result = await withWorkspace(workspaceId, (workspace) => {
    const existing = workspace.wallet.ledger.find((entry) => entry.id === entryId);
    if (existing) return { replay: true, credits: existing.credits, balance: workspace.wallet.balance };
    addCredits(workspace, credits, note, undefined, entryId);
    audit(workspace, "admin", "wallet.topup", String(credits), `ok:${reference}`);
    noticeCreditsChanged(workspace, credits, note);
    bump(workspace, "creditsAdjustedIn", credits);
    return { replay: false, credits, balance: workspace.wallet.balance };
  });
  if (!result.replay) await pushNotices(workspaceId);
  return res.json({ workspaceId, balance: result.balance, credits: result.credits, reference, replay: result.replay });
});

/**
 * Razorpay webhook (Dashboard → Webhooks → URL https://<server>/api/payments/razorpay/webhook,
 * event payment_link.paid, secret = RAZORPAY_WEBHOOK_SECRET).
 */
adminRouter.post("/payments/razorpay/webhook", async (req, res) => {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  if (!webhookSignatureValid(raw, req.header("x-razorpay-signature"))) {
    await appendLog("payment_events", { at: new Date().toISOString(), provider: "razorpay", event: "invalid_signature", signatureValid: false }).catch(() => undefined);
    return res.status(401).json({ error: "bad_signature" });
  }
  const event = req.body as { event?: string; payload?: { payment_link?: { entity?: { id?: string; amount_paid?: number; notes?: Record<string, string> } }; payment?: { entity?: { id?: string } } } };
  if (event.event !== "payment_link.paid") return res.json({ ok: true, ignored: event.event });
  const link = event.payload?.payment_link?.entity;
  const workspaceId = link?.notes?.["workspace_id"];
  if (!link?.id || !workspaceId || !/^[A-Za-z0-9_-]{6,80}$/.test(workspaceId)) return res.json({ ok: true, ignored: "no workspace" });
  const credited = await withWorkspace(workspaceId, (workspace) => {
    // The link was made but its record was never saved (the server stopped in between):
    // rebuild it from the link, which only we create (the webhook signature is verified above).
    const noted = Number(link.notes?.["credits"]);
    if (!workspace.purchases[link.id!] && Number.isInteger(noted) && noted >= MIN_PURCHASE && noted <= MAX_PURCHASE && (link.amount_paid ?? 0) >= noted * creditPricePaise) {
      workspace.purchases[link.id!] = { id: link.id!, provider: "razorpay", credits: noted, amountPaise: noted * creditPricePaise, status: "created", createdAt: new Date().toISOString() };
      audit(workspace, "payments", "wallet.purchase", link.id!, "rebuilt_from_webhook");
    }
    const purchase = workspace.purchases[link.id!];
    // Trust our own record for the amount, never the webhook's notes.
    if (!purchase || (link.amount_paid ?? 0) < purchase.amountPaise) return false;
    return settlePurchase(workspace, link.id!, event.payload?.payment?.entity?.id);
  });
  if (credited) {
    await issueBillingInvoice(workspaceId, link.id);
    await pushNotices(workspaceId);
  }
  logger.info({ link: link.id, credited }, "Razorpay payment_link.paid");
  // Every verified delivery is kept, so replays and late deliveries are visible in the admin panel.
  await appendLog("payment_events", { at: new Date().toISOString(), provider: "razorpay", event: event.event, signatureValid: true, linkId: link.id, paymentId: event.payload?.payment?.entity?.id ?? null, workspaceId, amountPaid: link.amount_paid ?? 0, credited }).catch(() => undefined);
  return res.json({ ok: true });
});
