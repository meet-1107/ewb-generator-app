import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { UserRow } from "../src/lib/admin-data";
import type { AccountPlan, CreditPurchase, LogRecord, Workspace } from "../src/lib/store";
import { trialsToPaid, weekOf } from "../src/lib/admin-trials";

/** The admin panel's Trial to Paid page: pure functions over made-up accounts, at a fixed time. */

const DAY = 86_400_000;
// A Wednesday, noon in India.
const NOW = Date.parse("2027-02-10T12:00:00+05:30");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

type Extra = {
  signedUp?: number; plan?: Partial<AccountPlan>; paid?: { days: number; plan?: string; paise?: number; provider?: string }[]; invoices?: { days: number; type?: string; status?: string; kind?: string }[];
  ewbs?: number[]; phone?: string; user?: Partial<UserRow>; links?: number; verified?: number;
};
/** An account whose trial started `started` days ago; the trial lasts 30 days here. */
function account(uid: string, started: number, extra: Extra = {}): [UserRow, Workspace] {
  const trial = { startedAt: ago(started), endsAt: ago(started - 30), had: { parties: 0, products: 0 } };
  const planOf = { basic: "Basic", standard: "Standard", pro: "Pro" } as Record<string, string>;
  const purchases = Object.fromEntries((extra.paid ?? []).map((item, index) => [`p${index}`, {
    id: `p${index}`, provider: item.provider ?? "play", credits: 0, amountPaise: item.paise ?? 29_900, status: "paid", createdAt: ago(item.days), paidAt: ago(item.days), plan: { id: item.plan ?? "standard", name: planOf[item.plan ?? "standard"], period: "month" },
  } as unknown as CreditPurchase]));
  const paid = extra.paid?.length;
  const workspace = {
    id: uid, createdAt: ago(extra.signedUp ?? started), wallet: { balance: 0, ledger: [] }, purchases, requests: {}, einvoices: {}, audit: [],
    plan: { id: paid ? "standard" : "trial", startedAt: trial.startedAt, endsAt: paid ? ago(-20) : trial.endsAt, trial, usage: { period: paid ? "2027-02" : "trial", ewb: 0, einvoice: 0, orders: 0 }, history: [], ...extra.plan },
    ewbs: Object.fromEntries((extra.ewbs ?? []).map((days, index) => [`e${index}`, { id: `e${index}`, generatedAt: ago(days) }])),
    ...(extra.links === undefined ? {} : { catalogueLinks: [{ token: "T", firmGstin: "", rates: true, createdAt: ago(extra.links), updatedAt: ago(extra.links) }] }),
    ...(extra.verified === undefined ? {} : { loginAttempts: [{ at: ago(extra.verified), gstin: "27AAPFU0939F1ZV", username: "A_API_1", outcome: "valid" }] }),
    sync: {
      business: { profile: { id: "profile", updatedAt: ago(started), data: { name: `Firm ${uid}`, ...(extra.phone ? { phone: extra.phone } : {}) } } },
      invoices: Object.fromEntries((extra.invoices ?? []).map((item, index) => [`i${index}`, { id: `i${index}`, updatedAt: ago(item.days), data: { kind: item.kind ?? "sale", status: item.status ?? "saved", documentType: item.type ?? "Tax invoice", createdAt: ago(item.days) } }])),
    },
  } as unknown as Workspace;
  const user = { uid, email: `${uid}@example.com`, businessName: `Firm ${uid}`, gstin: null, createdAt: ago(extra.signedUp ?? started), adminRole: null, suspended: false, disabled: false, lastActivityAt: ago(1), ...extra.user } as unknown as UserRow;
  return [user, workspace];
}
const many = (count: number, days: number) => Array.from({ length: count }, () => ({ days }));
const step = (uid: string, name: string, days: number, note = "Google Play plan_standard monthly"): LogRecord => ({ at: ago(days), workspaceId: uid, step: name, note });

function run(accounts: [UserRow, Workspace][], input: Partial<Parameters<typeof trialsToPaid>[1]> = {}) {
  const data = { builtAt: ago(0), users: accounts.map(([user]) => user), ewbs: accounts.flatMap(([user, workspace]) => Object.values(workspace.ewbs).map((ewb) => ({ uid: user.uid, generatedAt: ewb.generatedAt }))), purchases: [], workspaces: new Map(accounts.map(([user, workspace]) => [user.uid, workspace])) };
  return trialsToPaid(data as unknown as Parameters<typeof trialsToPaid>[0], { range: { from: ago(30), to: ago(0) }, steps: [], opens: [], orders: new Map(), withMoney: true, now: NOW, ...input });
}
const count = (result: ReturnType<typeof run>, key: string) => result.funnel.find((item) => item.key === key)!.count;
const feature = (result: ReturnType<typeof run>, label: RegExp) => result.features.find((item) => label.test(item.label))!;

describe("trial to paid", () => {
  it("counts who became paid, and gives a final rate only for trials whose month is over", () => {
    const result = run([
      account("a", 40, { paid: [{ days: 20 }, { days: 1 }], invoices: many(2, 30) }), // paid twice, month over
      account("b", 40, { invoices: many(1, 35) }), // month over, never paid
      account("c", 5, { paid: [{ days: 3, plan: "basic", paise: 4_900 }] }), // paid early, without any document
      account("d", 5),
    ]);
    assert.deepEqual([result.kpis.trials, result.kpis.running, result.kpis.over, result.kpis.paid], [4, 1, 1, 2]);
    assert.equal(result.kpis.paidRate, 0.5);
    assert.deepEqual([result.kpis.finished, result.kpis.finishedPaid, result.kpis.finishedRate], [2, 1, 0.5]);
    assert.equal(result.kpis.medianDaysToPay, 11, "between 2 and 20 days");
    assert.deepEqual([result.kpis.paidPaise, result.kpis.paisePerTrial], [64_700, 16_175]);
    assert.deepEqual(result.funnel.map((item) => item.count), [4, 3, 2, 2, 1], "who paid is in every step before it");
    assert.deepEqual(result.firstPlans, [{ plan: "Standard", count: 1 }, { plan: "Basic", count: 1 }]);
    const early = run([account("d", 5)]);
    assert.equal(early.kpis.finishedRate, null);
    assert.equal(early.kpis.firstEndsAt, ago(-25));
    assert.equal("paidPaise" in run([account("d", 5)], { withMoney: false }).kpis, false);
  });

  it("leaves out admins, suspended accounts, test purchases, given plans and accounts without a trial", () => {
    const none = account("n", 5);
    delete none[1].plan;
    const result = run([
      account("adm", 5, { user: { adminRole: "support" } }), account("boss", 5), account("sus", 5, { user: { suspended: true } }),
      account("tst", 5, { plan: { id: "pro", source: "play" } }), account("giv", 5, { plan: { id: "pro", source: "admin" } }),
      account("only", 5, { plan: { id: "pro", source: "admin", trial: { startedAt: ago(5), endsAt: ago(5), had: { parties: 0, products: 0 } } } }), none, account("ok", 5),
    ], { adminEmails: new Set(["boss@example.com"]) });
    assert.equal(result.kpis.trials, 1);
    assert.deepEqual(result.excluded, { admins: 2, suspended: 1, testers: 1, given: 1 });
  });

  it("looks at what was done in the trial, not after paying or before it", () => {
    const result = run([
      account("a", 20, { paid: [{ days: 10 }], ewbs: [5], invoices: many(1, 15) }), // the bill came after paying
      account("b", 20, { invoices: [{ days: 25 }, { days: 10, status: "draft" }, { days: 10, kind: "purchase" }] }), // before the trial, a draft, a purchase
      account("c", 20, { invoices: [{ days: 10, type: "Delivery challan" }], links: 12, verified: 14 }),
    ], { orders: new Map([["c", [ago(9)]]]) });
    assert.deepEqual([feature(result, /e-way bill$/).trials, feature(result, /GST invoice/).trials, feature(result, /GST invoice/).rate], [0, 1, 1]);
    assert.deepEqual([feature(result, /nothing/).trials, feature(result, /catalogue link/).trials, feature(result, /customer order/).trials, feature(result, /login works/).trials], [1, 1, 1, 1]);
    assert.equal(count(result, "document"), 2, "a challan is a document too");
  });

  it("lists whom to call today, the most likely buyers first", () => {
    const opens = (uid: string, days: number[]): LogRecord[] => days.map((day) => ({ at: ago(day), workspaceId: uid }));
    const result = run([
      account("over", 38, { invoices: many(1, 30) }), // over for 8 days, had used it
      account("long", 60, { invoices: many(18, 50) }), // over for 30 days: too late
      account("ending", 25, { phone: "9000000003" }), account("quiet", 25), // 5 days left; only the first opens the app
      account("limit", 10, { ewbs: [5, 4, 3, 2], phone: "9000000002" }),
      account("pay", 10, { invoices: many(16, 5), phone: "9000000001" }),
      account("old", 25, {}), // opened the payment 20 days ago
      account("paid", 10, { paid: [{ days: 1 }] }),
    ], {
      steps: [step("pay", "checkout_opened", 4), step("pay", "checkout_opened", 2, "Google Play plan_basic_plus yearly"), step("pay", "payment_error", 2, "Google Play plan_basic_plus: Card declined"), step("old", "checkout_opened", 20), step("paid", "checkout_opened", 1)],
      opens: [...opens("ending", [0, 1, 2, 2]), ...opens("quiet", [0])],
    });
    assert.deepEqual(result.calls.rows.map((row) => [row.uid, row.reasons]), [["pay", ["checkout", "limit"]], ["limit", ["limit"]], ["ending", ["ending"]], ["over", ["ended"]]]);
    const [pay, limit, ending] = result.calls.rows;
    assert.deepEqual([pay!.checkoutPlan, pay!.checkoutTimes, pay!.checkoutError, pay!.phone], ["Basic+", 2, "Card declined", "9000000001"]);
    assert.deepEqual(limit!.used, [{ what: "e-way bills", used: 4, limit: 5 }]);
    assert.deepEqual([ending!.openDays, ending!.daysLeft], [3, 5]);
    assert.deepEqual([result.calls.total, result.calls.withPhone, result.calls.byReason], [4, 3, { checkout: 1, limit: 2, ending: 1, ended: 1 }]);
  });

  it("splits new sign-ups from older accounts, by period and by week, and still lists everybody to call", () => {
    const accounts = [
      account("new", 2, { invoices: many(16, 1) }), account("upd", 2, { signedUp: 200 }),
      account("w1", 16, { paid: [{ days: 12 }] }), account("w2", 16), account("far", 45, { paid: [{ days: 20 }] }),
    ];
    assert.equal(run(accounts, { who: "new" }).kpis.trials, 4);
    const old = run(accounts, { who: "old" });
    assert.deepEqual([old.kpis.trials, old.calls.total], [1, 1]);
    assert.equal(run(accounts, { cohort: "range" }).kpis.trials, 4, "started in the last 30 days");
    const { cohorts } = run(accounts);
    assert.deepEqual(cohorts.map((row) => [row.week, row.trials, row.paid, row.early, row.final]), [["2027-02-08", 2, 0, null, false], ["2027-01-25", 2, 1, 1, false], ["2026-12-21", 1, 1, 0, true]]);
    assert.equal(weekOf("2027-02-07T18:29:00.000Z"), "2027-02-01", "Sunday night in India");
    assert.equal(weekOf("2027-02-07T18:31:00.000Z"), "2027-02-08", "Monday in India");
  });
});
