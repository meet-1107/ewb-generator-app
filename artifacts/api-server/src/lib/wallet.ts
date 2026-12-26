import { randomUUID } from "node:crypto";
import { welcomeCredits } from "./welcome";
import { GST_LOOKUPS_PER_DAY } from "./gst-day";
import { bump } from "./metrics";
import { boughtCredits, returnPlanUnit, takePlanUnit, type PlanProblem } from "./account-plan";
import type { Wallet, WalletAction, WalletEntry, Workspace } from "./store";

/**
 * Credit wallet. Credits are held before a provider call and either charged
 * (success) or refunded (rejection / error), so a failed call never costs the
 * user anything and two parallel calls cannot overspend the balance.
 *
 * Costs default to generate 5, Part-B 5, consolidate 5, cancel 5, extend 5 and a
 * GSTIN lookup 1 (only once GSTIN_FREE_LOOKUPS sets a limit); override with CREDIT_COSTS_JSON, e.g. {"generate":5,"extend":5}.
 */

const defaults: Record<WalletAction, number> = { generate: 5, part_b: 5, consolidate: 5, cancel: 5, extend: 5, gst_verify: 1, einvoice: 5, einvoice_cancel: 5 };

/**
 * New GSTIN lookups on the GST network an account gets free: no limit in all (only a day's, lib/gst-day.ts), so none ever costs credits. Setting
 * GSTIN_FREE_LOOKUPS brings a limit back; each lookup past it then costs gst_verify credits.
 */
const freeLookups = process.env["GSTIN_FREE_LOOKUPS"]?.trim() ? Number(process.env["GSTIN_FREE_LOOKUPS"]) : Infinity;
export const FREE_GST_LOOKUPS = freeLookups >= 0 ? Math.floor(freeLookups) : Infinity;
export const gstLookupsLimited = Number.isFinite(FREE_GST_LOOKUPS);

export const creditCosts: Record<WalletAction, number> = {
  ...defaults,
  ...(process.env["CREDIT_COSTS_JSON"] ? (JSON.parse(process.env["CREDIT_COSTS_JSON"]) as Partial<Record<WalletAction, number>>) : {}),
};

export const ACTION_LABELS: Record<WalletEntry["kind"], string> = {
  generate: "E-way bill generated",
  part_b: "Part-B / vehicle updated",
  consolidate: "Consolidated e-way bill",
  cancel: "E-way bill cancelled",
  extend: "Validity extended",
  gst_verify: "GSTIN verified",
  einvoice: "E-invoice (IRN) generated",
  einvoice_cancel: "E-invoice (IRN) cancelled",
  grant: "Welcome credits",
  topup: "Credits added",
  adjust: "Adjusted by support",
};

const LEDGER_LIMIT = 1000;

type MonthTotals = { count: number; added: number; used: number };
type Trimmed = NonNullable<Wallet["trimmed"]>;

/** Adds one visible (not held) entry to month and all-time totals, the same way historyMonths and walletSummary count it. */
function tally(totals: Trimmed, entry: WalletEntry) {
  if (entry.status === "held") return;
  const month = istMonth(entry.at);
  const row: MonthTotals = (totals.months[month] ??= { count: 0, added: 0, used: 0 });
  row.count++;
  if (entry.credits > 0) row.added += entry.credits;
  else if (entry.status === "charged") {
    row.used -= entry.credits;
    totals.creditsUsed -= entry.credits;
    const kind = entry.kind as WalletAction;
    totals.counts[kind] = (totals.counts[kind] ?? 0) + 1;
  }
}

/**
 * Keeps the last LEDGER_LIMIT entries. Entries dropped off the front are folded
 * into `wallet.trimmed` first, so month totals, action counts and credits used
 * stay right for busy accounts. Older workspaces without `trimmed` are counted
 * from the ledger alone.
 */
function trim(wallet: Wallet) {
  if (wallet.ledger.length <= LEDGER_LIMIT) return;
  const dropped = wallet.ledger.splice(0, wallet.ledger.length - LEDGER_LIMIT);
  const totals = (wallet.trimmed ??= { months: {}, counts: {}, creditsUsed: 0 });
  for (const entry of dropped) tally(totals, entry);
}

/** `plan`: the account is on a plan, which does not allow the action (and no bought credits are left to pay for it). */
export type Hold = { ok: true; entryId: string | null; cost: number } | { ok: false; cost: number; balance: number; plan?: PlanProblem };

/**
 * Reserves the action: from the account's plan when it has one, else its cost in credits. Free actions return a
 * hold with no ledger entry. What is taken from the plan has an entry of 0 credits, so an action already
 * running is found, and a failed one given back, the same way for both. Credits the user bought before plans came
 * pay once the plan has no room.
 */
export function holdCredits(workspace: Workspace, action: WalletAction, targetId?: string): Hold {
  const cost = creditCosts[action];
  const taken = takePlanUnit(workspace, action);
  if (taken?.ok) {
    const entry: WalletEntry = { id: randomUUID(), at: new Date().toISOString(), kind: action, credits: 0, status: "held", targetId, plan: taken.period ?? "included" };
    workspace.wallet.ledger.push(entry);
    trim(workspace.wallet);
    return { ok: true, entryId: entry.id, cost: 0 };
  }
  if (taken && (!cost || boughtCredits(workspace) < cost)) return { ok: false, cost, balance: workspace.wallet.balance, plan: taken.problem };
  if (!cost) return { ok: true, entryId: null, cost: 0 };
  if (workspace.wallet.balance < cost) return { ok: false, cost, balance: workspace.wallet.balance };
  const entry: WalletEntry = { id: randomUUID(), at: new Date().toISOString(), kind: action, credits: -cost, status: "held", targetId };
  workspace.wallet.balance -= cost;
  workspace.wallet.ledger.push(entry);
  trim(workspace.wallet);
  return { ok: true, entryId: entry.id, cost };
}

export function settleCredits(workspace: Workspace, entryId: string | null, details: { ewbNumber?: string; targetId?: string; note?: string }) {
  const entry = entryId ? workspace.wallet.ledger.find((item) => item.id === entryId) : undefined;
  if (!entry || entry.status !== "held") return;
  entry.status = "charged";
  if (entry.credits) bump(workspace, "creditsConsumed", -entry.credits);
  Object.assign(entry, details);
}

export function refundCredits(workspace: Workspace, entryId: string | null, note: string) {
  const entry = entryId ? workspace.wallet.ledger.find((item) => item.id === entryId) : undefined;
  if (!entry || entry.status !== "held") return;
  entry.status = "refunded";
  entry.note = note;
  if (entry.plan) return returnPlanUnit(workspace, entry.kind as WalletAction, entry.plan);
  bump(workspace, "creditsReturned", -entry.credits);
  workspace.wallet.balance += -entry.credits;
}

/**
 * `targetId`: the purchase the credits were bought with, so payments and credits can be reconciled.
 * `id`: a fixed ledger id (e.g. from an idempotency reference); random when left out.
 */
export function addCredits(workspace: Workspace, credits: number, note: string, targetId?: string, id: string = randomUUID()) {
  workspace.wallet.balance += credits;
  workspace.wallet.ledger.push({ id, at: new Date().toISOString(), kind: "topup", credits, status: "credited", note, ...(targetId ? { targetId } : {}) });
  trim(workspace.wallet);
}

export type Adjustment = { ok: true; entry: WalletEntry; replay: boolean; balance: number } | { ok: false; balance: number };

/**
 * A manual credit change by an administrator, applied once per `reference`
 * (a retried request returns the first result). Never takes the balance below zero.
 */
export function adjustCredits(workspace: Workspace, { credits, reason, actor, reference }: { credits: number; reason: string; actor: string; reference: string }): Adjustment {
  const id = `adj_${reference}`;
  const existing = workspace.wallet.ledger.find((entry) => entry.id === id);
  if (existing) return { ok: true, entry: existing, replay: true, balance: workspace.wallet.balance };
  if (workspace.wallet.balance + credits < 0) return { ok: false, balance: workspace.wallet.balance };
  const entry: WalletEntry = { id, at: new Date().toISOString(), kind: "adjust", credits, status: "credited", note: reason, actor };
  bump(workspace, credits > 0 ? "creditsAdjustedIn" : "creditsAdjustedOut", Math.abs(credits));
  workspace.wallet.balance += credits;
  workspace.wallet.ledger.push(entry);
  trim(workspace.wallet);
  return { ok: true, entry, replay: false, balance: workspace.wallet.balance };
}

/** Calendar month (YYYY-MM) of an entry in India time. */
function istMonth(iso: string) {
  return new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 7);
}

const visible = (workspace: Workspace) => workspace.wallet.ledger.filter((entry) => entry.status !== "held");
const labelled = (entry: WalletEntry) => ({ ...entry, label: ACTION_LABELS[entry.kind] });

/** Months that have history, newest first, with credits added and used in each (including entries trimmed off the ledger). */
function historyMonths(entries: WalletEntry[], trimmed?: Wallet["trimmed"]) {
  const months = new Map<string, { month: string; count: number; added: number; used: number }>();
  for (const [month, totals] of Object.entries(trimmed?.months ?? {})) months.set(month, { month, ...totals });
  for (const entry of entries) {
    const month = istMonth(entry.at);
    const row = months.get(month) ?? { month, count: 0, added: 0, used: 0 };
    row.count++;
    if (entry.credits > 0) row.added += entry.credits;
    else if (entry.status === "charged") row.used -= entry.credits;
    months.set(month, row);
  }
  return [...months.values()].sort((a, b) => b.month.localeCompare(a.month));
}

/** Entries shown at first, and per "Show more". */
export const HISTORY_PAGE = 20;

/**
 * History newest first: one month (YYYY-MM, India time) or every month ("").
 * With `page`, one page: the entries after `page.before` (an entry id), and whether more follow.
 * Without it, the whole month (older apps).
 */
export function walletHistory(workspace: Workspace, month: string, page?: { before?: string; limit: number }) {
  const all = visible(workspace).filter((entry) => !month || istMonth(entry.at) === month).reverse();
  if (!page) return { month, entries: all.map(labelled), more: false };
  const start = page.before ? all.findIndex((entry) => entry.id === page.before) + 1 : 0;
  const entries = all.slice(start, start + page.limit);
  return { month, entries: entries.map(labelled), more: start + entries.length < all.length };
}

export function walletSummary(workspace: Workspace) {
  const charged = workspace.wallet.ledger.filter((entry) => entry.status === "charged");
  const trimmed = workspace.wallet.trimmed;
  const count = (kind: WalletAction) => charged.filter((entry) => entry.kind === kind).length + (trimmed?.counts[kind] ?? 0);
  return {
    balance: workspace.wallet.balance,
    costs: creditCosts,
    counts: { generate: count("generate"), part_b: count("part_b"), consolidate: count("consolidate"), cancel: count("cancel"), extend: count("extend"), gst_verify: count("gst_verify") },
    // New parties, and as many new transporters, whose GST details can be fetched in a day.
    gstPerDay: GST_LOOKUPS_PER_DAY,
    // Only while a limit is set: the app shows how many free lookups are left.
    ...(gstLookupsLimited ? { gstLookups: { free: FREE_GST_LOOKUPS, used: Object.keys(workspace.gstLookups ?? {}).length } } : {}),
    creditsUsed: charged.reduce((sum, entry) => sum - entry.credits, trimmed?.creditsUsed ?? 0),
    // The first page only; the rest loads as the user taps Show more.
    ledger: visible(workspace).slice(-HISTORY_PAGE).reverse().map(labelled),
    ledgerMore: visible(workspace).length > HISTORY_PAGE,
    historyMonths: historyMonths(visible(workspace), trimmed),
    // Free trial credits still to come: given when the first GSTIN's portal login is saved.
    // None once a login is saved, even if it brought no credits (GSTIN already used, or not checked).
    // An account on a plan gets none: its trial has free e-way bills instead.
    welcomeCredits: workspace.plan || workspace.welcomeGstin || Object.keys(workspace.ewbCredentials ?? {}).length || workspace.wallet.ledger.some((entry) => entry.kind === "grant") ? 0 : welcomeCredits(),
  };
}
