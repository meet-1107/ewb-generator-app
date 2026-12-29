import { boughtCredits } from "./account-plan";
import { accountFacts, LIST_CAP, type AccountFacts, type BiData } from "./admin-bi";
import type { Range } from "./admin-data";
import { einvoicesOf } from "./admin-einvoices";
import { planPaymentsOf } from "./admin-plans";
import { ordersOf } from "./admin-shop";
import { istDay } from "./metrics";
import { planState } from "./plan-facts";
import { planOfPlayProduct, TRIAL } from "./plans";
import { peekWorkspace, type LogRecord } from "./store";
import { linksOf } from "../routes/catalogue";

/**
 * Trial to Paid (admin panel): how many free trials become a paid plan, where the others stop, what the paying
 * ones did in their trial, and whom to call today. `trialsToPaid` is pure: the route loads the logs and orders.
 *
 * What an account did is counted only inside its trial, up to its first payment: what it does after paying must not
 * look like the reason it paid.
 */

const DAY = 86_400_000;
/** From this share of a trial limit on, the account is close to needing a plan. */
const NEAR = 0.8;
const CHECKOUT_DAYS = 14;
const ENDED_DAYS = 14;
const ENDING_DAYS = 7;
/** Opened the app on this many of the last 7 days: in regular use. */
const REGULAR_DAYS = 3;
const WEEKS_SHOWN = 16;
export const OPEN_DAYS = 7;

export type TrialWho = "all" | "new" | "old";
export type TrialReason = "checkout" | "limit" | "ending" | "ended";
const REASONS: TrialReason[] = ["checkout", "limit", "ending", "ended"];

type Used = { what: "GST invoices" | "e-way bills" | "e-invoices" | "customer orders"; used: number; limit: number };
type Trial = {
  fact: AccountFacts;
  startedAt: string;
  /** The day the month of the trial ends, also when it was cut short by a payment. */
  endsAt: string;
  state: "running" | "paid" | "over";
  isNew: boolean;
  payments: { at: string; paise: number; plan: string }[];
  did: { document: boolean; gstInvoice: boolean; ewb: boolean; einvoice: boolean; link: boolean; order: boolean; apiLogin: boolean };
  documents: number;
  used: Used[];
  near: Used[];
  checkout: { at: string; plan: string | null; times: number; error: string | null } | null;
};

export type TrialCall = {
  uid: string; businessName: string | null; gstin: string | null; email: string | null; phone: string | null;
  reasons: TrialReason[]; trialEndsAt: string; daysLeft: number; documents: number; used: Used[];
  checkoutAt: string | null; checkoutPlan: string | null; checkoutTimes: number; checkoutError: string | null;
  openDays: number; lastOpenAt: string | null; credits: number;
};

type Invoice = { kind?: string; status?: string; unsaved?: boolean; createdAt?: string; documentType?: string };
/** As the app counts them against the trial's limit (lib/plan.ts: isGstInvoice). */
const isGstInvoice = (invoice: Invoice) => ["tax invoice", "bill of supply"].includes((invoice.documentType || "Tax invoice").trim().toLowerCase());

/** "Google Play plan_standard monthly" → "Standard". */
function planInNote(note: unknown) {
  const product = /plan_[a-z_]+/.exec(String(note ?? ""))?.[0];
  return product ? planOfPlayProduct(product)?.name ?? null : null;
}

/** Monday of the week (India) a time falls in. */
export function weekOf(iso: string) {
  const day = Date.parse(`${istDay(iso)}T00:00:00Z`);
  return new Date(day - ((new Date(day).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

/** When customers' orders came in, for the trial accounts with a catalogue link (orders come only through one). */
export async function trialOrders(data: Pick<BiData, "workspaces">): Promise<Map<string, string[]>> {
  const ids = [...data.workspaces].filter(([, workspace]) => workspace.plan && linksOf(workspace).length > 0).map(([uid]) => uid);
  const out = new Map<string, string[]>();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(10, ids.length) }, async () => {
    while (next < ids.length) {
      const uid = ids[next++]!;
      const workspace = await peekWorkspace(uid, { syncNames: ["orders"] });
      if (workspace) out.set(uid, ordersOf(uid, workspace).map((order) => order.createdAt));
    }
  }));
  return out;
}

type Input = {
  range: Range;
  /** "range": only trials started in the period. */
  cohort?: "all" | "range";
  who?: TrialWho;
  /** `payment_steps` records, any order. */
  steps: LogRecord[];
  /** `app_opens` records of the last OPEN_DAYS days. */
  opens: LogRecord[];
  orders: Map<string, string[]>;
  withMoney: boolean;
  now?: number;
  adminEmails?: Set<string>;
};

export function trialsToPaid(data: BiData, input: Input) {
  const now = input.now ?? Date.now();
  const nowIso = new Date(now).toISOString();

  const stepsBy = new Map<string, LogRecord[]>();
  for (const record of input.steps) {
    const uid = String(record["workspaceId"] ?? "");
    stepsBy.set(uid, [...(stepsBy.get(uid) ?? []), record]);
  }
  const opensBy = new Map<string, { days: Set<string>; lastAt: string }>();
  for (const record of input.opens) {
    const uid = String(record["workspaceId"] ?? "");
    const entry = opensBy.get(uid) ?? { days: new Set<string>(), lastAt: record.at };
    entry.days.add(istDay(record.at));
    if (record.at > entry.lastAt) entry.lastAt = record.at;
    opensBy.set(uid, entry);
  }

  const excluded = { admins: 0, suspended: 0, testers: 0, given: 0 };
  const trials: Trial[] = [];
  for (const fact of accountFacts(data, { adminEmails: input.adminEmails })) {
    const workspace = fact.workspace;
    const plan = workspace?.plan;
    // A plan given before any trial has a "trial" of no length.
    if (!workspace || !plan || plan.trial.startedAt >= plan.trial.endsAt) continue;
    if (fact.excluded) { excluded[fact.excluded === "admin" ? "admins" : "suspended"] += 1; continue; }
    const { startedAt, endsAt } = plan.trial;
    const payments = planPaymentsOf(workspace).map((purchase) => ({ at: purchase.paidAt ?? purchase.createdAt, paise: purchase.amountPaise, plan: purchase.plan!.name })).sort((a, b) => a.at.localeCompare(b.at));
    if (!payments.length && plan.id !== "trial") { excluded[plan.source === "admin" ? "given" : "testers"] += 1; continue; }

    const paidAt = payments[0]?.at;
    const until = [endsAt, nowIso, ...(paidAt ? [paidAt] : [])].sort()[0]!;
    const during = (iso: string | null | undefined) => Boolean(iso) && iso! >= startedAt && iso! <= until;
    const invoices = Object.values(workspace.sync["invoices"] ?? {}).filter((record) => !record.deleted && record.data).map((record) => ({ ...(record.data as Invoice), at: (record.data as Invoice).createdAt ?? record.updatedAt }))
      .filter((invoice) => !invoice.unsaved && invoice.status !== "draft" && invoice.kind !== "purchase" && during(invoice.at));
    const gst = invoices.filter(isGstInvoice).length;
    const ewbs = Object.values(workspace.ewbs ?? {}).filter((ewb) => during(ewb.generatedAt)).length;
    const einvoices = einvoicesOf(fact.uid, workspace).filter((row) => !row.testMode && (row.state === "generated" || row.state === "cancelled") && during(row.at)).length;
    const orders = (input.orders.get(fact.uid) ?? []).filter(during).length;
    // The server's own count of the trial, while it is still kept.
    const counted = plan.usage.period === "trial" ? plan.usage : { ewb: 0, einvoice: 0, orders: 0 };
    const limits = TRIAL.limits;
    const used: Used[] = [
      { what: "GST invoices" as const, used: gst, limit: limits.invoices ?? 0 },
      { what: "e-way bills" as const, used: Math.max(ewbs, counted.ewb), limit: limits.ewb ?? 0 },
      { what: "e-invoices" as const, used: Math.max(einvoices, counted.einvoice), limit: limits.einvoice ?? 0 },
      { what: "customer orders" as const, used: Math.max(orders, counted.orders), limit: limits.orders ?? 0 },
    ].filter((item) => item.limit > 0);

    const steps = (stepsBy.get(fact.uid) ?? []).filter((record) => record.at >= startedAt).sort((a, b) => a.at.localeCompare(b.at));
    const checkouts = steps.filter((record) => record["step"] === "checkout_opened");
    const last = checkouts.at(-1);
    const error = last ? steps.filter((record) => record["step"] === "payment_error" && record.at >= last.at).at(-1) : undefined;

    trials.push({
      fact, startedAt, endsAt,
      state: payments.length ? "paid" : planState(plan, now) === "ended" ? "over" : "running",
      isNew: Boolean(fact.createdAt) && Date.parse(fact.createdAt!) >= Date.parse(startedAt) - DAY,
      payments,
      did: {
        document: invoices.length + ewbs + einvoices > 0, gstInvoice: gst > 0, ewb: ewbs > 0, einvoice: einvoices > 0,
        link: linksOf(workspace).some((link) => link.createdAt <= until), order: orders > 0,
        apiLogin: Boolean(fact.firstVerifiedAt) && fact.firstVerifiedAt! <= until,
      },
      documents: invoices.length + ewbs + einvoices,
      used: used.filter((item) => item.used > 0),
      near: used.filter((item) => item.used >= item.limit * NEAR),
      checkout: last ? { at: last.at, plan: planInNote(last["note"]), times: checkouts.length, error: error ? String(error["note"] ?? "").replace(/^Google Play \S+: /, "").slice(0, 160) || "Payment error" : null } : null,
    });
  }

  /* ---------- The trials looked at ---------- */

  const who = input.who ?? "all";
  const ranged = input.cohort === "range";
  const chosen = trials.filter((trial) => (who === "all" || trial.isNew === (who === "new")) && (!ranged || (trial.startedAt >= input.range.from && trial.startedAt <= input.range.to)));
  const isPaid = (trial: Trial) => trial.payments.length > 0;
  const rate = (part: number, whole: number) => (whole ? part / whole : null);

  // An account counts at a step when it did that step or any later one, so everybody who paid is in every step before it.
  const steps: { key: string; label: string; test: (trial: Trial) => boolean }[] = [
    { key: "started", label: "Free trial started", test: () => true },
    { key: "document", label: "Made an invoice, challan or bill", test: (trial) => trial.did.document },
    { key: "checkout", label: "Opened the payment for a plan", test: (trial) => Boolean(trial.checkout) },
    { key: "paid", label: "Paid for a plan", test: isPaid },
    { key: "again", label: "Paid again (renewed or changed plan)", test: (trial) => trial.payments.length > 1 },
  ];
  const counts = steps.map((_, index) => chosen.filter((trial) => steps.slice(index).some((step) => step.test(trial))).length);
  const funnel = steps.map((step, index) => ({
    key: step.key, label: step.label, count: counts[index]!,
    fromPrevious: index ? rate(counts[index]!, counts[index - 1]!) : null, dropOff: index ? counts[index - 1]! - counts[index]! : 0,
  }));

  const paid = chosen.filter(isPaid);
  // The rate is final only for trials whose month is over: before that, the quick payers are all that can be seen.
  const finished = chosen.filter((trial) => trial.endsAt <= nowIso);
  const daysToPay = paid.map((trial) => Math.max(0, Date.parse(trial.payments[0]!.at) - Date.parse(trial.startedAt)) / DAY).sort((a, b) => a - b);
  const middle = Math.floor(daysToPay.length / 2);
  const paise = chosen.reduce((sum, trial) => sum + trial.payments.reduce((total, payment) => total + payment.paise, 0), 0);
  const kpis = {
    trials: chosen.length,
    running: chosen.filter((trial) => trial.state === "running").length,
    over: chosen.filter((trial) => trial.state === "over").length,
    paid: paid.length,
    paidRate: rate(paid.length, chosen.length),
    finished: finished.length,
    finishedPaid: finished.filter(isPaid).length,
    finishedRate: rate(finished.filter(isPaid).length, finished.length),
    /** The first trial's end: before it there is no final rate. */
    firstEndsAt: chosen.map((trial) => trial.endsAt).sort()[0] ?? null,
    medianDaysToPay: daysToPay.length ? (daysToPay.length % 2 ? daysToPay[middle]! : (daysToPay[middle - 1]! + daysToPay[middle]!) / 2) : null,
    ...(input.withMoney ? { paidPaise: paise, paisePerTrial: chosen.length ? Math.round(paise / chosen.length) : null } : {}),
  };

  const weeks = [...new Set(chosen.map((trial) => weekOf(trial.startedAt)))].sort().reverse();
  const cohorts = weeks.slice(0, WEEKS_SHOWN).map((week) => {
    const rows = chosen.filter((trial) => weekOf(trial.startedAt) === week);
    const paidRows = rows.filter(isPaid);
    // The same 7 days for every week, so weeks can be compared before their trials are over.
    const sevenDaysSeen = rows.every((trial) => Date.parse(trial.startedAt) + 7 * DAY <= now) && Date.parse(`${week}T00:00:00+05:30`) + 7 * DAY <= now;
    const early = paidRows.filter((trial) => Date.parse(trial.payments[0]!.at) <= Date.parse(trial.startedAt) + 7 * DAY).length;
    return {
      week, trials: rows.length, documents: rows.filter((trial) => trial.did.document).length, checkouts: rows.filter((trial) => trial.checkout || isPaid(trial)).length,
      paid: paidRows.length, rate: rate(paidRows.length, rows.length), early: sevenDaysSeen ? early : null, earlyRate: sevenDaysSeen ? rate(early, rows.length) : null,
      final: rows.every((trial) => trial.endsAt <= nowIso),
    };
  });

  const did = (label: string, test: (trial: Trial) => boolean) => {
    const rows = chosen.filter(test);
    return { label, trials: rows.length, paid: rows.filter(isPaid).length, rate: rate(rows.filter(isPaid).length, rows.length) };
  };
  const features = [
    did("Made a GST invoice", (trial) => trial.did.gstInvoice),
    did("E-way bill API login works", (trial) => trial.did.apiLogin),
    did("Made an e-way bill", (trial) => trial.did.ewb),
    did("Made an e-invoice", (trial) => trial.did.einvoice),
    did("Has a catalogue link", (trial) => trial.did.link),
    did("Got a customer order", (trial) => trial.did.order),
    did("Used 80% or more of a trial limit", (trial) => trial.near.length > 0),
    did("Made nothing in the trial", (trial) => !trial.did.document),
  ];
  const firstPlans = [...paid.reduce((map, trial) => map.set(trial.payments[0]!.plan, (map.get(trial.payments[0]!.plan) ?? 0) + 1), new Map<string, number>())]
    .map(([plan, count]) => ({ plan, count })).sort((a, b) => b.count - a.count);

  /* ---------- Whom to call today: every trial, whatever is chosen above ---------- */

  const calls = trials.filter((trial) => !isPaid(trial)).flatMap((trial): TrialCall[] => {
    const { fact, checkout } = trial;
    const left = Date.parse(trial.endsAt) - now;
    const opens = opensBy.get(fact.uid);
    const openDays = opens?.days.size ?? 0;
    const overLately = trial.state === "over" && -left <= ENDED_DAYS * DAY;
    const reasons = REASONS.filter((reason) => ({
      checkout: Boolean(checkout) && now - Date.parse(checkout!.at) <= CHECKOUT_DAYS * DAY,
      limit: trial.near.length > 0 && (trial.state === "running" || overLately),
      ending: trial.state === "running" && left <= ENDING_DAYS * DAY && openDays >= REGULAR_DAYS,
      ended: overLately && trial.did.document,
    })[reason]);
    if (!reasons.length) return [];
    return [{
      uid: fact.uid, businessName: fact.businessName, gstin: fact.gstin, email: fact.user.email, phone: fact.phone,
      reasons, trialEndsAt: trial.endsAt, daysLeft: Math.ceil(left / DAY), documents: trial.documents, used: trial.used,
      checkoutAt: checkout?.at ?? null, checkoutPlan: checkout?.plan ?? null, checkoutTimes: checkout?.times ?? 0, checkoutError: checkout?.error ?? null,
      openDays, lastOpenAt: opens?.lastAt ?? fact.user.lastActivityAt, credits: boughtCredits(fact.workspace!),
    }];
  }).sort((a, b) => REASONS.indexOf(a.reasons[0]!) - REASONS.indexOf(b.reasons[0]!) || b.reasons.length - a.reasons.length
    || (a.reasons[0] === "checkout" ? b.checkoutAt!.localeCompare(a.checkoutAt!) : 0) || (b.lastOpenAt ?? "").localeCompare(a.lastOpenAt ?? ""));

  return {
    range: input.range,
    builtAt: data.builtAt,
    source: "snapshot + log:payment_steps, app_opens",
    cohort: ranged ? "range" as const : "all" as const,
    who,
    kpis,
    funnel,
    cohorts,
    features,
    firstPlans,
    calls: {
      total: calls.length,
      withPhone: calls.filter((call) => call.phone).length,
      byReason: Object.fromEntries(REASONS.map((reason) => [reason, calls.filter((call) => call.reasons.includes(reason)).length])) as Record<TrialReason, number>,
      rows: calls.slice(0, LIST_CAP),
      capped: calls.length > LIST_CAP,
    },
    excluded,
    limitations: [
      "A trial starts the first time an app with plans opens the account, so older accounts start one too, on the day they update. \"New sign-ups\": the trial started within a day of signing up.",
      "Funnel: an account counts at a step when it did that step or a later one.",
      "Paid = a real plan payment on Google Play. Buying old credits, test purchases and plans given by an admin are not counted.",
      `Left out: ${excluded.admins} admin, ${excluded.suspended} suspended, ${excluded.testers} on test purchases, ${excluded.given} given a plan by an admin.`,
      "What an account did is counted from the start of its trial to its first payment (or the trial's end). Stock is not in the trial, so it cannot be compared here: see which plan was taken first.",
      "\"Opened the payment\" = tapped to buy in the app, from the payment steps the app reports (kept 180 days). The website does not sell plans.",
      "Whom to call ignores the choices at the top: it is always about today. Phone numbers are the ones users wrote in their business details.",
      ...(input.withMoney ? ["Money is what customers paid: Google Play's fee and GST are not taken off."] : []),
    ],
  };
}
