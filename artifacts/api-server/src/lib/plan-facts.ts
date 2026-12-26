import type { PlanPeriod } from "./plans";
import type { AccountPlan, Workspace } from "./store";

/**
 * An account's plan in plain fields, for the admin panel: in each row of the Users page and in the user index
 * (lib/metrics.ts). Only facts that stay true by themselves are kept there: whether a plan is over depends on the
 * day it is looked at, so that is worked out when it is read.
 */

export type PlanState = "trial" | "active" | "ended";

const DAY = 86_400_000;
/** A renewing plan stays open this long after its end while Google has not been asked again: the renewal is usually paid. */
const RENEWAL_GRACE_MS = 2 * DAY;

export function planState(record: { id: string; endsAt: string; play?: { renews: boolean; checkedAt: string } }, now = Date.now()): PlanState {
  const end = Date.parse(record.endsAt);
  if (record.id === "trial") return now < end ? "trial" : "ended";
  const unasked = record.play?.renews && Date.parse(record.play.checkedAt) < end;
  return now < end + (unasked ? RENEWAL_GRACE_MS : 0) ? "active" : "ended";
}

/** Google Play could not take the renewal payment: the user has to fix it in Google Play. */
export const hasPaymentProblem = (record: AccountPlan) => ["SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "SUBSCRIPTION_STATE_ON_HOLD"].includes(record.play?.state ?? "");

/** No plan yet: the account was used only from the website or an app from before plans, and pays with credits. */
export const NO_PLAN = "none";

export type PlanFacts = {
  /** "none", "trial", or a plan's id. */
  planId: string;
  planPeriod: PlanPeriod | null;
  /** Who gave the plan: Google Play, an administrator, or a test server. Null for the trial. */
  planSource: AccountPlan["source"] | null;
  planStartedAt: string | null;
  planEndsAt: string | null;
  /** Autopay: Google Play charges again at the end. */
  planRenews: boolean;
  planCheckedAt: string | null;
  planProblem: boolean;
  /** A license tester's purchase: no money was taken. */
  planTest: boolean;
  /*
   * The same end date, only for its own kind of plan, so that the index can count and list each kind with one
   * filter (more than one would need an index of its own in Firestore).
   */
  trialUntil: string | null;
  paidUntil: string | null;
  renewsOn: string | null;
};

export function planFactsOf(workspace: Pick<Workspace, "plan"> | undefined): PlanFacts {
  const record = workspace?.plan;
  if (!record) return { planId: NO_PLAN, planPeriod: null, planSource: null, planStartedAt: null, planEndsAt: null, planRenews: false, planCheckedAt: null, planProblem: false, planTest: false, trialUntil: null, paidUntil: null, renewsOn: null };
  const trial = record.id === "trial";
  const renews = Boolean(record.play?.renews);
  return {
    planId: record.id,
    planPeriod: record.period ?? null,
    planSource: record.source ?? null,
    planStartedAt: record.startedAt,
    planEndsAt: record.endsAt,
    planRenews: renews,
    planCheckedAt: record.play?.checkedAt ?? null,
    planProblem: hasPaymentProblem(record),
    planTest: Boolean(record.play?.test) || record.source === "sandbox",
    trialUntil: trial ? record.endsAt : null,
    paidUntil: trial ? null : record.endsAt,
    renewsOn: !trial && renews ? record.endsAt : null,
  };
}

/** "none" without a plan; "unknown" for an index row from before plans were kept there. */
export function planStateOf(facts: Partial<PlanFacts>, now = Date.now()): PlanState | "none" | "unknown" {
  if (!facts.planId) return "unknown";
  if (facts.planId === NO_PLAN || !facts.planEndsAt) return "none";
  return planState({ id: facts.planId, endsAt: facts.planEndsAt, ...(facts.planCheckedAt ? { play: { renews: Boolean(facts.planRenews), checkedAt: facts.planCheckedAt } } : {}) }, now);
}
