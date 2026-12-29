import type { Snapshot } from "./admin-data";
import { daysOf } from "./admin-counters";
import { isRevenuePurchase, istDay } from "./metrics";
import { isLoginRefusal } from "../providers/gstinapi-ewb-provider";
import { PERIOD_NAMES } from "./plans";
import { queryLogs, readDoc, withDoc, type LogRecord } from "./store";

/**
 * Money in and out, day by day (India time), for the admin panel's Analysis page: the gstinapi.in credits the
 * server's calls used, what they cost, what customers paid, and the difference.
 *
 * gstinapi.in does not say what a call cost, so credits are worked out from the log of calls (`api_calls`) with
 * its published prices (gstinapi.in, read on 29 Dec 2026). A finished day's count is kept in `api_days`, so a
 * month's page reads 30 small documents instead of every call, and stays after the log's own 120 days.
 */

/** What one of our credits at gstinapi.in costs us, in paise. */
export const API_CREDIT_PAISE = (() => {
  const value = Number(process.env["API_CREDIT_COST_PAISE"] ?? 50);
  return Number.isFinite(value) && value >= 0 ? value : 50;
})();

/** gstinapi.in's credits for each successful call. Login checks are free. */
export const API_PRICES: Record<string, { label: string; credits: number }> = {
  ewb_generate: { label: "E-way bill generated", credits: 3 },
  ewb_part_b: { label: "Part-B / vehicle updated", credits: 3 },
  ewb_extend: { label: "Validity extended", credits: 3 },
  ewb_consolidate: { label: "Consolidated e-way bill", credits: 3 },
  ewb_cancel: { label: "E-way bill cancelled", credits: 2 },
  einv_generate: { label: "E-invoice (IRN) generated", credits: 3 },
  einv_cancel: { label: "E-invoice (IRN) cancelled", credits: 2 },
  gstin_lookup: { label: "GSTIN lookup", credits: 1 },
};
/** A document the government portal refuses costs 1 credit from this day; before it, nothing. */
const REFUSED_COSTS_FROM = "2026-12-26";
const REFUSED_CREDITS = 1;

/** Successful paid calls, and calls the portal refused that cost a credit, by operation. */
export type DayUse = { day: string; calls: number; test: number; paid: Record<string, number>; refused: Record<string, number>; balance: number | null; balanceAt: string | null; capped: boolean };

const add = (map: Record<string, number>, key: string) => { map[key] = (map[key] ?? 0) + 1; };

export function useOfDay(day: string, records: LogRecord[], capped = false): DayUse {
  const use: DayUse = { day, calls: 0, test: 0, paid: {}, refused: {}, balance: null, balanceAt: null, capped };
  // A generate sent again returns the bill already made, for free.
  const bills = new Set<string>();
  for (const record of [...records].sort((a, b) => a.at.localeCompare(b.at))) {
    if (record["provider"] !== "gstinapi") continue;
    use.calls += 1;
    if (typeof record["creditsRemaining"] === "number") {
      use.balance = record["creditsRemaining"];
      use.balanceAt = record.at;
    }
    if (record["testMode"] === true) { use.test += 1; continue; }
    const operation = String(record["operation"] ?? "");
    if (!API_PRICES[operation]) continue;
    const outcome = record["outcome"];
    if (outcome === "ok") {
      const bill = operation === "ewb_generate" && record["ewbNumber"] ? String(record["ewbNumber"]) : null;
      if (bill && bills.has(bill)) continue;
      if (bill) bills.add(bill);
      add(use.paid, operation);
    } else if (operation === "gstin_lookup") {
      // A GSTIN that is not on record uses the credit too.
      if (outcome === "not_found") add(use.paid, operation);
    } else if (outcome === "rejected" && record["errorCode"] && day >= REFUSED_COSTS_FROM && !isLoginRefusal(String(record["errorMessage"] ?? ""), String(record["errorCode"])) && record["errorCode"] !== "INVALID_LOGIN") {
      add(use.refused, operation);
    }
  }
  return use;
}

export const creditsOf = (use: Pick<DayUse, "paid" | "refused">) =>
  Object.entries(use.paid).reduce((sum, [operation, count]) => sum + count * (API_PRICES[operation]?.credits ?? 0), 0) + Object.values(use.refused).reduce((sum, count) => sum + count * REFUSED_CREDITS, 0);

const DAY_CAP = 20_000;
/** How long the log keeps calls (lib/store.ts); an older day not counted while it was there is unknown. */
const LOG_DAYS = 120;
/** Raised when the way a day is counted changes, so days already kept are counted again. */
const VERSION = 1;
const kept = new Map<string, DayUse>();
let today: { use: DayUse; at: number } | null = null;

/** One day's calls: from memory, from its kept count, or counted from the log (and kept once the day is over). Null: too old to know. */
async function dayUse(day: string, now: number): Promise<DayUse | null> {
  const known = kept.get(day);
  if (known) return known;
  const [from, end] = [new Date(`${day}T00:00:00+05:30`), new Date(`${day}T23:59:59.999+05:30`)];
  const over = now > end.getTime() + 10 * 60_000;
  if (from.getTime() > now) return useOfDay(day, []);
  if (!over && today && today.use.day === day && now - today.at < 60_000) return today.use;
  if (over) {
    const stored = await readDoc<DayUse & { version: number }>("api_days", day);
    if (stored?.version === VERSION) {
      kept.set(day, stored);
      return stored;
    }
  }
  const records = await queryLogs("api_calls", { from: from.toISOString(), to: end.toISOString(), limit: DAY_CAP });
  if (over && !records.length && now - from.getTime() > (LOG_DAYS - 1) * 86_400_000) return null;
  const use = useOfDay(day, records, records.length >= DAY_CAP);
  if (over) {
    await withDoc<DayUse & { version: number }, null>("api_days", day, () => ({ next: { ...use, version: VERSION }, result: null }));
    kept.set(day, use);
  } else {
    today = { use, at: now };
  }
  return use;
}

/** At most this many days at once. */
export const ANALYSIS_DAYS = 186;

export async function analysis(range: { from: string; to: string }, snap: Pick<Snapshot, "workspaces" | "builtAt">, now = Date.now()) {
  const days = daysOf(range).filter((day) => day <= istDay(new Date(now).toISOString())).slice(-ANALYSIS_DAYS);
  const uses = new Map<string, DayUse | null>();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, days.length) }, async () => {
    while (next < days.length) {
      const day = days[next++]!;
      uses.set(day, await dayUse(day, now));
    }
  }));

  type Money = { subscriptions: number; subscriptionPaise: number; creditSales: number; creditSalesPaise: number };
  const money = new Map<string, Money>(days.map((day) => [day, { subscriptions: 0, subscriptionPaise: 0, creditSales: 0, creditSalesPaise: 0 }]));
  const plans = new Map<string, { plan: string; period: string; count: number; paise: number }>();
  let listPriced = 0;
  for (const workspace of snap.workspaces.values()) {
    for (const purchase of Object.values(workspace.purchases ?? {})) {
      const row = isRevenuePurchase(purchase) ? money.get(istDay(purchase.paidAt!)) : undefined;
      if (!row) continue;
      if (purchase.amountSource === "list") listPriced += 1;
      if (!purchase.plan) {
        row.creditSales += 1;
        row.creditSalesPaise += purchase.amountPaise;
        continue;
      }
      row.subscriptions += 1;
      row.subscriptionPaise += purchase.amountPaise;
      const key = `${purchase.plan.id}|${purchase.plan.period}`;
      const sold = plans.get(key) ?? { plan: purchase.plan.name, period: PERIOD_NAMES[purchase.plan.period], count: 0, paise: 0 };
      sold.count += 1;
      sold.paise += purchase.amountPaise;
      plans.set(key, sold);
    }
  }

  const rows = days.map((day) => {
    const use = uses.get(day) ?? null;
    const sales = money.get(day)!;
    const credits = use ? creditsOf(use) : null;
    const costPaise = credits === null ? null : credits * API_CREDIT_PAISE;
    const moneyPaise = sales.subscriptionPaise + sales.creditSalesPaise;
    return { day, credits, costPaise, ...sales, moneyPaise, profitPaise: costPaise === null ? null : moneyPaise - costPaise, calls: use?.calls ?? null, balance: use?.balance ?? null };
  });

  const known = [...uses.values()].filter((use): use is DayUse => Boolean(use));
  const operations = Object.entries(API_PRICES).map(([operation, { label, credits: price }]) => {
    const paid = known.reduce((sum, use) => sum + (use.paid[operation] ?? 0), 0);
    const refused = known.reduce((sum, use) => sum + (use.refused[operation] ?? 0), 0);
    const credits = paid * price + refused * REFUSED_CREDITS;
    return { operation, label, price, paid, refused, credits, costPaise: credits * API_CREDIT_PAISE };
  }).filter((row) => row.credits).sort((a, b) => b.credits - a.credits);
  const total = (value: (row: (typeof rows)[number]) => number | null) => rows.reduce((sum, row) => sum + (value(row) ?? 0), 0);
  return {
    days: rows,
    operations,
    plans: [...plans.values()].sort((a, b) => b.paise - a.paise),
    creditPaise: API_CREDIT_PAISE,
    refusedCredits: REFUSED_CREDITS,
    totals: {
      credits: total((row) => row.credits), costPaise: total((row) => row.costPaise), subscriptions: total((row) => row.subscriptions), subscriptionPaise: total((row) => row.subscriptionPaise),
      creditSales: total((row) => row.creditSales), creditSalesPaise: total((row) => row.creditSalesPaise), moneyPaise: total((row) => row.moneyPaise), profitPaise: total((row) => row.profitPaise),
      unknownDays: rows.filter((row) => row.credits === null).length, testCalls: known.reduce((sum, use) => sum + use.test, 0), listPriced, capped: known.some((use) => use.capped),
    },
    builtAt: snap.builtAt,
  };
}
