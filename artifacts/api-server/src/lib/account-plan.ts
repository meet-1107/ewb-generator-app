import { issueBillingInvoice } from "./billing";
import { logger } from "./logger";
import { bump } from "./metrics";
import { addNotice, pushNotices } from "./notify";
import { hasPaymentProblem, planState } from "./plan-facts";
import { claimPlayPurchase, ordersSince, paidOrder, playApi, playPackageName, tokenHash, type PaidOrder, type PlayClaim, type PlaySubscription } from "./play-billing";
import { PERIOD_MONTHS, PERIOD_NAMES, periodOfBasePlan, planById, planOfPlayProduct, PLANS, planWithMore, TRIAL, TRIAL_MONTHS, type Plan, type PlanPeriod } from "./plans";
import { appendLog, currentPeriod, listDocs, peekWorkspace, withWorkspace, type AccountPlan, type WalletAction, type Workspace } from "./store";

/**
 * The plan an account is on (workspace.plan), what is left of it, and Google Play's word on whether it is paid.
 *
 * An account gets its plan the first time an app with plans opens it: the free trial of one month. Accounts used
 * only from older apps or the website have none, and pay for e-way bills with wallet credits as before.
 *
 * E-way bills and e-invoices are counted here, on the server, and so are orders and catalogue products (customers
 * open the link without the app). Invoices, parties, products and companies are made offline: the app counts them.
 */

export type PlanFeature = "ewb" | "einvoice" | "orders" | "catalogue";
/** Why the plan does not allow something. `message` is shown to the user as it is. */
export type PlanProblem = { code: "plan_ended" | "plan_feature" | "plan_limit"; feature: PlanFeature; message: string };

const DAY = 86_400_000;

/** The same day `months` later in India, or that month's last day (31 Jan + 1 month = 28 Feb). */
export function addMonths(iso: string, months: number) {
  const ist = new Date(Date.parse(iso) + 330 * 60_000);
  const day = ist.getUTCDate();
  ist.setUTCDate(1);
  ist.setUTCMonth(ist.getUTCMonth() + months);
  ist.setUTCDate(Math.min(day, new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 0)).getUTCDate()));
  return new Date(ist.getTime() - 330 * 60_000).toISOString();
}

export const planOf = (record: Pick<AccountPlan, "id">): Plan => planById(record.id) ?? TRIAL;

/** The count that goes with the plan now: one for the whole trial, then one for each calendar month (India). */
function usageOf(record: AccountPlan, now = Date.now()) {
  const period = record.id === "trial" ? "trial" : currentPeriod(new Date(now));
  if (record.usage.period !== period) record.usage = { period, ewb: 0, einvoice: 0, orders: 0 };
  return record.usage;
}

/** Which of the plan's e-way bills or e-invoices are all used up now, for the email about it. Null: none, or the plan is over. */
export function planFull(record: AccountPlan, now = Date.now()): "ewb" | "einvoice" | null {
  if (planState(record, now) === "ended") return null;
  const { limits } = planOf(record);
  const usage = usageOf(structuredClone(record), now);
  return (["ewb", "einvoice"] as const).find((unit) => limits[unit] && usage[unit] >= limits[unit]!) ?? null;
}

const NAMES: Record<PlanFeature, { one: string; many: string }> = {
  ewb: { one: "e-way bill", many: "e-way bills" },
  einvoice: { one: "e-invoice", many: "e-invoices" },
  orders: { one: "customer order", many: "customer orders" },
  catalogue: { one: "catalogue product", many: "catalogue products" },
};
const capital = (value: string) => value[0]!.toUpperCase() + value.slice(1);

/** Whether the plan has room for one more of `feature`; null when it has. */
export function planProblem(record: AccountPlan, feature: PlanFeature, now = Date.now()): PlanProblem | null {
  const plan = planOf(record);
  const { many } = NAMES[feature];
  if (planState(record, now) === "ended") {
    return { code: "plan_ended", feature, message: `Your ${record.id === "trial" ? "free trial" : `${plan.name} plan`} has ended. Choose a plan in the EwayEasy app to go on with ${many}.` };
  }
  const limit = plan.limits[feature];
  if (limit === null) return null;
  const more = planWithMore(plan.id, feature)?.name;
  if (limit === 0) {
    return { code: "plan_feature", feature, message: `${capital(many)} are not in the ${plan.name} plan.${more ? ` You get them from the ${more} plan.` : ""}` };
  }
  if (feature === "catalogue" || usageOf(record, now)[feature] < limit) return null;
  return {
    code: "plan_limit",
    feature,
    message: record.id === "trial"
      ? `All ${limit} ${many} of the free trial are used. To go on, choose ${more ? `the ${more} plan or a bigger one` : "a plan"}.`
      : `All ${limit} ${many} of this month in the ${plan.name} plan are used. ${more ? `Take the ${more} plan, or wait for the 1st` : "They start again on the 1st"}.`,
  };
}

const UNITS: Partial<Record<WalletAction, "ewb" | "einvoice">> = { generate: "ewb", einvoice: "einvoice" };

/**
 * Takes an action out of the account's plan: a new e-way bill or e-invoice is counted at once (returnPlanUnit
 * gives it back if it fails); changes to a bill already made (Part-B, extend, cancel, consolidate) are part of it.
 * Null when the account has no plan: credits pay.
 */
export function takePlanUnit(workspace: Workspace, action: WalletAction): { ok: true; period?: string } | { ok: false; problem: PlanProblem } | null {
  const record = workspace.plan;
  if (!record) return null;
  const unit = UNITS[action];
  if (!unit) return { ok: true };
  const problem = planProblem(record, unit);
  if (problem) return { ok: false, problem };
  // The free trial's bills are for a GSTIN's first account only, so new sign-ups do not bring free bills again.
  if (record.id === "trial" && workspace.trialGstinUsed && !workspace.welcomeGstin) {
    return { ok: false, problem: { code: "plan_limit", feature: unit, message: `GSTIN ${workspace.trialGstinUsed} already had its free ${NAMES[unit].many} in another account. Choose a plan to make more.` } };
  }
  const usage = usageOf(record);
  usage[unit] += 1;
  return { ok: true, period: usage.period };
}

export function returnPlanUnit(workspace: Workspace, action: WalletAction, period: string) {
  const unit = UNITS[action];
  const usage = workspace.plan?.usage;
  if (unit && usage?.period === period) usage[unit] = Math.max(0, usage[unit] - 1);
}

/** What is left of the credits the account paid for (or support added); free credits are not counted, the trial replaced them. */
export function boughtCredits(workspace: Workspace) {
  const paid = Object.values(workspace.purchases).reduce((sum, purchase) => sum + (purchase.status === "paid" ? purchase.credits : 0), 0);
  const added = workspace.wallet.ledger.reduce((sum, entry) => sum + (entry.kind === "adjust" && entry.credits > 0 ? entry.credits : 0), 0);
  return Math.max(0, Math.min(workspace.wallet.balance, paid + added));
}

/** Starts the free trial of an account that has no plan yet. What it already had saved does not count against the trial's limits. */
async function startTrial(workspaceId: string) {
  const before = await peekWorkspace(workspaceId, { syncNames: ["parties", "products"] });
  const count = (name: string) => Object.values(before?.sync[name] ?? {}).filter((record) => !record.deleted).length;
  const had = { parties: count("parties"), products: count("products") };
  await withWorkspace(workspaceId, (workspace) => {
    if (workspace.plan) return;
    const startedAt = new Date().toISOString();
    const endsAt = addMonths(startedAt, TRIAL_MONTHS);
    workspace.plan = { id: "trial", startedAt, endsAt, trial: { startedAt, endsAt, had }, usage: { period: "trial", ewb: 0, einvoice: 0, orders: 0 }, history: [] };
  });
}

const HISTORY_KEPT = 60;

/** Puts the account on a paid plan. The month's count goes on when it changes from one paid plan to another. */
function setPlan(workspace: Workspace, next: { id: Plan["id"]; period: PlanPeriod; endsAt: string; source: NonNullable<AccountPlan["source"]>; play?: AccountPlan["play"]; startedAt?: string }) {
  const now = new Date().toISOString();
  const before = workspace.plan;
  workspace.plan = {
    id: next.id,
    startedAt: next.startedAt ?? now,
    endsAt: next.endsAt,
    period: next.period,
    source: next.source,
    ...(next.play ? { play: next.play } : {}),
    trial: before?.trial ?? { startedAt: now, endsAt: now, had: { parties: 0, products: 0 } },
    usage: before?.usage ?? { period: "", ewb: 0, einvoice: 0, orders: 0 },
    history: before?.history ?? [],
  };
  return workspace.plan;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

function addHistory(record: AccountPlan, item: AccountPlan["history"][number]) {
  record.history = [item, ...record.history.filter((old) => old.reference !== item.reference)].slice(0, HISTORY_KEPT);
}

/** A plan without a payment: a test server's purchase, or one given by an administrator. */
export function givePlan(workspace: Workspace, id: Plan["id"], period: PlanPeriod, source: "sandbox" | "admin", reference: string, endsAt?: string) {
  const now = new Date().toISOString();
  const record = setPlan(workspace, { id, period, source, endsAt: endsAt ?? addMonths(now, PERIOD_MONTHS[period]) });
  addHistory(record, { at: now, planId: id, period, amountPaise: 0, reference });
  return record;
}

/* ---------- Google Play ---------- */

/** States in which Google says the subscriber has access until the expiry time. */
const OPEN_STATES = new Set(["SUBSCRIPTION_STATE_ACTIVE", "SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "SUBSCRIPTION_STATE_CANCELED"]);

/** What a Play subscription is worth now: its best line that is one of our plans. Null when it has none. */
export function readPlaySubscription(subscription: PlaySubscription, now = Date.now()) {
  const lines = (subscription.lineItems ?? []).flatMap((line) => {
    const plan = planOfPlayProduct(line.productId);
    const period = periodOfBasePlan(line.offerDetails?.basePlanId);
    const expires = Date.parse(line.expiryTime ?? "");
    return plan && period ? [{ line, plan, period, expires: Number.isNaN(expires) ? 0 : expires }] : [];
  });
  const open = OPEN_STATES.has(subscription.subscriptionState ?? "");
  const rank = (item: (typeof lines)[number]) => (item.expires > now ? 100 : 0) + PLANS.indexOf(item.plan);
  const best = lines.sort((a, b) => rank(b) - rank(a))[0];
  if (!best) return null;
  return {
    plan: best.plan,
    period: best.period,
    productId: best.line.productId!,
    endsAt: new Date(best.expires).toISOString(),
    active: open && best.expires > now,
    pending: subscription.subscriptionState === "SUBSCRIPTION_STATE_PENDING",
    renews: open && subscription.subscriptionState !== "SUBSCRIPTION_STATE_CANCELED" && best.line.autoRenewingPlan?.autoRenewEnabled !== false,
    orderId: (best.line.latestSuccessfulOrderId ?? subscription.latestOrderId ?? "").trim() || null,
    acknowledged: subscription.acknowledgementState !== "ACKNOWLEDGEMENT_STATE_PENDING",
    test: Boolean(subscription.testPurchase),
    startedAt: subscription.startTime && !Number.isNaN(Date.parse(subscription.startTime)) ? new Date(subscription.startTime).toISOString() : undefined,
  };
}

/** `paidPurchaseIds`: payments found just now, to be invoiced, oldest first. */
type PlayResult = { ok: true; paidPurchaseIds: string[] } | { ok: false; status: number; error: string; message: string; pending?: boolean };

/**
 * Applies what Google says about a subscription to the account. Safe to repeat: a payment (order) is recorded once.
 * A subscription that is over ends the plan only if the plan came from it.
 */
async function applyPlay(workspaceId: string, token: string, subscription: PlaySubscription): Promise<PlayResult> {
  const read = readPlaySubscription(subscription);
  if (!read) return { ok: false, status: 400, error: "unknown_product", message: "This Google Play subscription is not one of the plans." };
  const owner = subscription.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  const taken = { ok: false as const, status: 409, error: "purchase_used", message: "This Google Play subscription belongs to another EwayEasy account. Sign in to that account to use it." };
  if (owner && owner !== workspaceId) return taken;
  if (read.pending) return { ok: false, status: 202, error: "pending", pending: true, message: "Payment pending. The plan starts when Google confirms the payment." };
  const { claim } = await claimPlayPurchase({ purchaseToken: token, uid: workspaceId, productId: read.productId, orderId: read.orderId, credits: 0, purchaseId: `play_${tokenHash(token)}`, createdAt: new Date().toISOString() });
  if (claim.uid !== workspaceId) return taken;

  const hash = tokenHash(token);
  // What was really paid, for each payment we do not have yet (asked here: Google cannot be asked inside the transaction).
  const known = (await peekWorkspace(workspaceId))?.plan?.play;
  const lastKnown = known?.tokenHash === hash ? known.orderId : null;
  const orderIds = read.active && !read.test && read.orderId && read.orderId !== lastKnown ? ordersSince(lastKnown, read.orderId) : [];
  const orders = (await Promise.all(orderIds.map(paidOrder))).flatMap((order) => (order ? [order] : []));

  const result = await withWorkspace<PlayResult>(workspaceId, (workspace) => {
    const now = new Date().toISOString();
    const current = workspace.plan;
    const same = current?.play?.tokenHash === hash;
    const play = { token, tokenHash: hash, productId: read.productId, orderId: read.orderId, renews: read.renews, state: subscription.subscriptionState ?? "", acknowledged: read.acknowledged, checkedAt: now, ...(read.test ? { test: true } : {}) };
    if (!read.active) {
      if (same) {
        current.play = play;
        if (read.endsAt < now) current.endsAt = read.endsAt;
        else current.endsAt = now;
      }
      return { ok: false, status: 409, error: "plan_inactive", message: "This Google Play subscription is not active any more." };
    }
    // An older subscription still running (another Google account's) does not replace the one bought after it.
    if (current?.play && !same && planState(current) !== "ended" && (read.startedAt ?? now) < current.startedAt) return { ok: true, paidPurchaseIds: [] };
    const paidBefore = same ? current.play!.orderId : undefined;
    const endedBefore = same ? current.endsAt : undefined;
    const record = setPlan(workspace, { id: read.plan.id, period: read.period, endsAt: read.endsAt, source: "play", play, startedAt: read.startedAt });
    if (same && paidBefore === read.orderId) return { ok: true, paidPurchaseIds: [] };

    const paidPurchaseIds: string[] = [];
    const pay = (order: PaidOrder | undefined, item: { plan: Plan; period: PlanPeriod; from?: string; to?: string }) => {
      const listPaise = item.plan.prices![item.period];
      const amountPaise = read.test ? listPaise : order?.amountPaise ?? listPaise;
      const paidAt = order?.paidAt && order.paidAt < now ? order.paidAt : now;
      const orderId = order?.orderId ?? read.orderId;
      addHistory(record, { at: paidAt, planId: item.plan.id, period: item.period, amountPaise, reference: orderId ?? hash, ...(read.test ? { test: true } : {}) });
      const id = `play_${orderId?.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 100) || hash}`;
      // A tester's purchase, and one that cost nothing (an offer), take no money: no payment and no invoice of ours.
      if (read.test || !amountPaise || workspace.purchases[id]) return amountPaise;
      workspace.purchases[id] = {
        id, provider: "play", credits: 0,
        plan: { id: item.plan.id, name: item.plan.name, period: item.period, ...(item.from ? { from: item.from } : {}), ...(item.to ? { to: item.to } : {}) },
        amountPaise, ...(order && order.amountPaise !== null ? {} : { amountSource: "list" as const }),
        status: "paid", createdAt: paidAt, paidAt, ...(orderId ? { paymentId: orderId } : {}),
      };
      bump(workspace, "paymentsPaid");
      bump(workspace, "paidPaise", amountPaise);
      paidPurchaseIds.push(id);
      return amountPaise;
    };
    // Renewals paid while nobody opened the app: each has its own invoice. Only the ones Google itself says were paid.
    for (const order of orders) {
      if (order.orderId === read.orderId || !order.paid) continue;
      const plan = planOfPlayProduct(order.productId) ?? read.plan;
      pay(order, { plan, period: periodOfBasePlan(order.basePlanId) ?? read.period, from: order.from, to: order.to });
    }
    const newest = orders.find((order) => order.orderId === read.orderId);
    const amountPaise = pay(newest, { plan: read.plan, period: read.period, from: newest?.from ?? endedBefore ?? read.startedAt ?? now, to: read.endsAt });
    addNotice(workspace, {
      kind: "payment", route: "wallet",
      title: `${read.plan.name} plan ${same ? "renewed" : "is on"}`,
      body: `${PERIOD_NAMES[read.period]}, until ${day(read.endsAt)}.${read.test ? " Test purchase: no money was taken." : amountPaise ? ` ${rupees(amountPaise)} paid.` : ""}`,
    });
    return { ok: true, paidPurchaseIds };
  });

  // For the admin panel's list of the latest payments.
  if (result.ok && result.paidPurchaseIds.length) {
    const purchases = (await peekWorkspace(workspaceId))?.purchases ?? {};
    for (const id of result.paidPurchaseIds) {
      const purchase = purchases[id];
      if (purchase) await appendLog("payment_events", { at: purchase.paidAt!, provider: "play", event: "plan.paid", linkId: id, paymentId: purchase.paymentId, workspaceId, amountPaid: purchase.amountPaise, plan: purchase.plan }).catch(() => undefined);
    }
  }

  // Google refunds a purchase nobody acknowledges in 3 days: tried again at every check until it is done.
  if (result.ok && !read.acknowledged) {
    try {
      await playApi().acknowledgeSubscription(playPackageName, read.productId, token);
      await withWorkspace(workspaceId, (workspace) => { if (workspace.plan?.play?.tokenHash === hash) workspace.plan.play.acknowledged = true; });
    } catch (error) {
      logger.warn({ err: (error as Error).message, workspaceId }, "Google Play subscription not acknowledged yet");
    }
  }
  return result;
}

/** Google does not know the token (any more): not a purchase of this app, or one that ended over 60 days ago. */
const unknownToken = (error: unknown) => [400, 404, 410].includes((error as { status?: number }).status ?? 0);

/** A subscription the app bought or found on the phone: checked with Google, then the account is on that plan. */
export async function claimPlaySubscription(workspaceId: string, token: string): Promise<PlayResult> {
  let subscription: PlaySubscription;
  try {
    subscription = await playApi().getSubscription(playPackageName, token);
  } catch (error) {
    logger.error({ err: (error as Error).message }, "Google Play subscription check failed");
    if (unknownToken(error)) return { ok: false, status: 400, error: "bad_purchase", message: "Google Play does not know this purchase." };
    return { ok: false, status: 502, error: "play_unavailable", message: "Could not check the payment with Google Play. It is checked again when you open the app." };
  }
  return applyPlay(workspaceId, token, subscription);
}

/** Asks Google again when the plan's end has come, once a day, or while the purchase is not acknowledged. Returns the payments to invoice. */
export async function refreshPlan(workspaceId: string, known?: Workspace | null): Promise<string[]> {
  const record = (known ?? (await peekWorkspace(workspaceId)))?.plan;
  const play = record?.play;
  if (!record || !play) return [];
  const now = Date.now();
  const asked = now - Date.parse(play.checkedAt);
  const due = now >= Date.parse(record.endsAt) ? asked > 10 * 60_000 || play.checkedAt < record.endsAt : asked > DAY || !play.acknowledged;
  if (!due) return [];
  try {
    const result = await applyPlay(workspaceId, play.token, await playApi().getSubscription(playPackageName, play.token));
    return result.ok ? result.paidPurchaseIds : [];
  } catch (error) {
    logger.warn({ err: (error as Error).message, workspaceId }, "Google Play subscription not re-checked");
    if (unknownToken(error)) {
      await withWorkspace(workspaceId, (workspace) => {
        if (workspace.plan?.play?.tokenHash !== play.tokenHash) return;
        workspace.plan.play.checkedAt = new Date().toISOString();
        workspace.plan.play.renews = false;
      });
    }
    return [];
  }
}

/** A plan over for longer than this is not asked about any more (Google keeps a failed renewal open for up to 60 days). */
const FORGET_ENDED_MS = 65 * DAY;

/**
 * Every hour (functions.ts: nudges): the accounts that pay through Google Play whose plan's end has come. So a renewal
 * gets its invoice, and the admin panel and the emails its new end date, also when nobody opens the app.
 */
export async function runPlanChecks(now = Date.now()) {
  const buyers = [...new Set((await listDocs<PlayClaim>("play_purchases")).filter((claim) => planOfPlayProduct(claim.productId)).map((claim) => claim.uid))];
  let paid = 0;
  for (const id of buyers) {
    try {
      const workspace = await peekWorkspace(id);
      const ends = Date.parse(workspace?.plan?.endsAt ?? "");
      if (!workspace?.plan?.play || !(ends <= now) || now - ends > FORGET_ENDED_MS) continue;
      // The first day after the end every hour, then once a day.
      if (now - ends > DAY && now - Date.parse(workspace.plan.play.checkedAt) < DAY) continue;
      const purchases = await refreshPlan(id, workspace);
      for (const purchaseId of purchases) await issueBillingInvoice(id, purchaseId);
      if (purchases.length) await pushNotices(id);
      paid += purchases.length;
    } catch (error) {
      logger.warn({ err: (error as Error).message, workspaceId: id }, "Plan not checked");
    }
  }
  logger.info({ buyers: buyers.length, paid }, "Plan checks");
  return paid;
}

/* ---------- What the app sees ---------- */

/** The account's plan for the app, its trial started if it had no plan. */
export async function openPlan(workspaceId: string) {
  let workspace = await peekWorkspace(workspaceId);
  if (!workspace?.plan) await startTrial(workspaceId);
  const paidPurchaseIds = await refreshPlan(workspaceId, workspace?.plan ? workspace : undefined);
  workspace = (await peekWorkspace(workspaceId))!;
  return { view: planView(workspace), paidPurchaseIds };
}

export function planView(workspace: Workspace) {
  const record = structuredClone(workspace.plan!);
  const now = Date.now();
  const usage = usageOf(record, now);
  return {
    plan: planOf(record),
    state: planState(record, now),
    startedAt: record.startedAt,
    endsAt: record.endsAt,
    period: record.period ?? null,
    source: record.source ?? null,
    renews: record.play?.renews ?? false,
    /** The Google Play product paying for the plan. */
    playProduct: record.source === "play" ? record.play?.productId ?? null : null,
    paymentProblem: hasPaymentProblem(record),
    usage: { ewb: usage.ewb, einvoice: usage.einvoice, orders: usage.orders },
    /** What `usage` counts: "trial", or a month (YYYY-MM, India). */
    usagePeriod: usage.period,
    trial: record.trial,
    /** Credits bought before plans came: they pay for e-way bills and e-invoices once the plan's are used. */
    oldCredits: boughtCredits(workspace),
    history: record.history,
  };
}

/** Whether customers may order through the account's link now. An account without a plan: as before plans. */
export async function linkIsOpen(workspaceId: string, workspace: Workspace) {
  let record = workspace.plan;
  if (record?.play && planState(record) === "ended") {
    // The app may not have been opened since the plan was renewed.
    for (const purchaseId of await refreshPlan(workspaceId, workspace)) await issueBillingInvoice(workspaceId, purchaseId);
    record = (await peekWorkspace(workspaceId))?.plan ?? record;
    workspace.plan = record;
  }
  if (!record) return true;
  const problem = planProblem(record, "orders");
  return !problem || problem.code === "plan_limit";
}

/** Counts an order against the plan; false when the plan has no room for it. */
export function takeOrder(workspace: Workspace) {
  const record = workspace.plan;
  if (!record) return { ok: true as const, left: null };
  if (planProblem(record, "orders")) return { ok: false as const };
  const usage = usageOf(record);
  usage.orders += 1;
  const limit = planOf(record).limits.orders;
  return { ok: true as const, left: limit === null ? null : limit - usage.orders };
}

/** Products the plan lets into the catalogue; null for no limit. */
export const catalogueLimit = (workspace: Pick<Workspace, "plan">) => (workspace.plan ? planOf(workspace.plan).limits.catalogue : null);
