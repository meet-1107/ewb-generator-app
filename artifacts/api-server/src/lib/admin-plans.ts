import type { PurchaseRow, Snapshot, UserRow } from "./admin-data";
import { hasPaymentProblem, NO_PLAN, planState } from "./plan-facts";
import { currentPeriod, type Workspace } from "./store";
import { PERIOD_MONTHS, PERIOD_NAMES, PLAN_PERIODS, planById, PLANS, type PlanPeriod } from "./plans";

/**
 * The Subscriptions page of the admin panel: who is on which plan, from when to when, whether it renews by itself,
 * and what was paid. Pure functions over the shared snapshot; nothing here reads or writes the store.
 */

const DAY = 86_400_000;
const SOON_DAYS = 7;

export type SubscriptionRow = {
  uid: string;
  email: string | null;
  name: string | null;
  businessName: string | null;
  gstin: string | null;
  planId: string;
  planName: string;
  state: "trial" | "active" | "ended";
  period: PlanPeriod | null;
  source: "play" | "admin" | "sandbox" | null;
  startedAt: string;
  endsAt: string;
  /** Whole days until the end; negative: days since it. */
  daysLeft: number;
  /** Autopay is on: Google Play charges `renewalPaise` at the end. */
  renews: boolean;
  renewalPaise: number | null;
  paymentProblem: boolean;
  /** A license tester's or a test server's purchase: no money. */
  test: boolean;
  /** When Google was last asked about the subscription. */
  checkedAt: string | null;
  lastPaidAt: string | null;
  lastPaidPaise: number | null;
  /** The amount is the plan's price in our list: Google did not tell what was charged. */
  lastPaidIsListPrice: boolean;
  /** All plan payments of the account, and how many. */
  planPaidPaise: number;
  planPayments: number;
  used: { ewb: number; ewbLimit: number | null; einvoice: number; einvoiceLimit: number | null };
};

const byPaidAt = (a: { paidAt?: string; createdAt: string }, b: { paidAt?: string; createdAt: string }) => (b.paidAt ?? b.createdAt).localeCompare(a.paidAt ?? a.createdAt);
/** Real plan payments, newest first. */
export const planPaymentsOf = (workspace: Workspace) => Object.values(workspace.purchases).filter((purchase) => purchase.plan && purchase.status === "paid" && purchase.provider !== "sandbox").sort(byPaidAt);

export function subscriptionRow(user: UserRow, workspace: Workspace, now = Date.now()): SubscriptionRow | null {
  const record = workspace.plan;
  if (!record) return null;
  const plan = planById(record.id);
  const payments = planPaymentsOf(workspace);
  const last = payments[0];
  const current = record.id === "trial" ? "trial" : currentPeriod(new Date(now));
  const used = record.usage.period === current ? record.usage : { ewb: 0, einvoice: 0 };
  const renews = Boolean(record.play?.renews);
  return {
    uid: user.uid, email: user.email, name: user.name, businessName: user.businessName, gstin: user.gstin,
    planId: record.id, planName: plan?.name ?? record.id, state: planState(record, now),
    period: record.period ?? null, source: record.source ?? null,
    startedAt: record.startedAt, endsAt: record.endsAt, daysLeft: Math.ceil((Date.parse(record.endsAt) - now) / DAY),
    renews, renewalPaise: renews && record.period ? plan?.prices?.[record.period] ?? null : null,
    paymentProblem: hasPaymentProblem(record), test: Boolean(record.play?.test) || record.source === "sandbox", checkedAt: record.play?.checkedAt ?? null,
    lastPaidAt: last?.paidAt ?? null, lastPaidPaise: last?.amountPaise ?? null, lastPaidIsListPrice: last?.amountSource === "list",
    planPaidPaise: payments.reduce((sum, purchase) => sum + purchase.amountPaise, 0), planPayments: payments.length,
    used: { ewb: used.ewb, ewbLimit: plan ? plan.limits.ewb : null, einvoice: used.einvoice, einvoiceLimit: plan ? plan.limits.einvoice : null },
  };
}

export function subscriptionRows(snap: Pick<Snapshot, "users" | "workspaces">, now = Date.now()): SubscriptionRow[] {
  return snap.users.flatMap((user) => {
    const workspace = snap.workspaces.get(user.uid);
    const row = workspace ? subscriptionRow(user, workspace, now) : null;
    return row ? [row] : [];
  });
}

type Counted = Pick<SubscriptionRow, "state" | "renews" | "test" | "source" | "period" | "renewalPaise" | "endsAt" | "planId">;
const live = (row: Pick<SubscriptionRow, "state">) => row.state === "active";
/** Brings money by itself: a paid plan through Google Play that renews (not a tester's). */
const autopay = (row: Counted) => live(row) && row.renews && !row.test && row.source === "play";

/** What the plans on autopay bring in a month, at our list prices: a year's plan counts for a twelfth. */
export const monthlyPaise = (rows: Counted[]) => Math.round(rows.filter(autopay).reduce((sum, row) => sum + (row.period && row.renewalPaise ? row.renewalPaise / PERIOD_MONTHS[row.period] : 0), 0));

/** The lists of the Subscriptions page. */
export const SUBSCRIPTION_VIEWS = {
  paid: (row: SubscriptionRow) => live(row),
  trial: (row: SubscriptionRow) => row.state === "trial",
  renewing: (row: SubscriptionRow) => live(row) && row.renews && row.daysLeft <= SOON_DAYS,
  ending: (row: SubscriptionRow) => live(row) && !row.renews && row.daysLeft <= SOON_DAYS,
  trial_ending: (row: SubscriptionRow) => row.state === "trial" && row.daysLeft <= SOON_DAYS,
  autopay_off: (row: SubscriptionRow) => live(row) && row.source === "play" && !row.renews,
  problem: (row: SubscriptionRow) => row.paymentProblem,
  given: (row: SubscriptionRow) => live(row) && row.source === "admin",
  over: (row: SubscriptionRow) => row.state === "ended" && row.planId !== "trial",
  trial_over: (row: SubscriptionRow) => row.state === "ended" && row.planId === "trial",
} satisfies Record<string, (row: SubscriptionRow) => boolean>;
export type SubscriptionView = keyof typeof SUBSCRIPTION_VIEWS;

export function subscriptionSummary(rows: SubscriptionRow[], users: Pick<UserRow, "planId" | "hasWorkspace">[], now = Date.now()) {
  const count = (view: SubscriptionView) => rows.filter(SUBSCRIPTION_VIEWS[view]).length;
  const due = rows.filter((row) => autopay(row) && Date.parse(row.endsAt) <= now + 30 * DAY);
  return {
    views: Object.fromEntries(Object.keys(SUBSCRIPTION_VIEWS).map((view) => [view, count(view as SubscriptionView)])) as Record<SubscriptionView, number>,
    autopay: rows.filter((row) => live(row) && row.renews).length,
    /** Not opened in an app with plans yet: they pay with credits. */
    none: users.filter((user) => user.hasWorkspace && user.planId === NO_PLAN).length,
    monthlyPaise: monthlyPaise(rows),
    /** Autopay payments due in the next 30 days, at our list prices. */
    due30: { count: due.length, paise: due.reduce((sum, row) => sum + (row.renewalPaise ?? 0), 0) },
    byPlan: PLANS.map((plan) => {
      const on = rows.filter((row) => row.planId === plan.id && live(row));
      return {
        planId: plan.id, name: plan.name, prices: plan.prices!, limits: plan.limits,
        accounts: on.length,
        periods: Object.fromEntries(PLAN_PERIODS.map((period) => [period, on.filter((row) => row.period === period).length])) as Record<PlanPeriod, number>,
        autopay: on.filter((row) => row.renews).length,
        monthlyPaise: monthlyPaise(on),
      };
    }),
  };
}

/** The overview's numbers (same shape as from the user index, lib/admin-counters.ts). */
export function planCounts(rows: SubscriptionRow[], users: Pick<UserRow, "planId" | "hasWorkspace">[], now = Date.now()) {
  const { views, autopay: onAutopay, none } = subscriptionSummary(rows, users, now);
  return { active: views.paid, autopay: onAutopay, renewingSoon: views.renewing, endingSoon: views.ending, trial: views.trial, trialOver: views.trial_over, over: views.over, problem: views.problem, none, notCounted: 0 };
}

/** Filtered, and in the order that needs a look: plans on now by their end date, then the ones over, the latest first. */
export function filterSubscriptions(rows: SubscriptionRow[], filter: { q?: string; plan?: string; view?: string }) {
  const q = filter.q?.trim().toLowerCase();
  const wanted = filter.view && Object.hasOwn(SUBSCRIPTION_VIEWS, filter.view) ? SUBSCRIPTION_VIEWS[filter.view as SubscriptionView] : null;
  const rank = { active: 0, trial: 1, ended: 2 } as const;
  return rows
    .filter((row) => (!filter.plan || row.planId === filter.plan) && (!wanted || wanted(row)) && (!q || [row.uid, row.email, row.name, row.businessName, row.gstin].some((value) => value?.toLowerCase().includes(q))))
    .sort((a, b) => rank[a.state] - rank[b.state] || (a.state === "ended" ? b.endsAt.localeCompare(a.endsAt) : a.endsAt.localeCompare(b.endsAt)));
}

/** What a payment was for, in words. */
export const boughtText = (purchase: Pick<PurchaseRow, "plan" | "credits">) => (purchase.plan ? `${purchase.plan.name} plan, ${PERIOD_NAMES[purchase.plan.period]}` : `${purchase.credits} credits`);
