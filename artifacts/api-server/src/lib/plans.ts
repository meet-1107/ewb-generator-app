/**
 * The subscription plans, exactly as the owner's third sheet of 26 Dec 2026 sets them (but a catalogue of 50 in
 * Basic and Basic+, said after it, and 1 company in every plan, said the same day): prices, and how much each one holds. Change a number here only when the owner
 * says so, and change the price in Google Play Console with it (Google charges its own price; this one is shown
 * until Google's is known, and is used in our own records).
 */

export type PlanPeriod = "month" | "half" | "year";
export const PLAN_PERIODS: PlanPeriod[] = ["month", "half", "year"];
export const PERIOD_MONTHS: Record<PlanPeriod, number> = { month: 1, half: 6, year: 12 };
export const PERIOD_NAMES: Record<PlanPeriod, string> = { month: "1 month", half: "6 months", year: "1 year" };

/** null: no limit. 0: not in the plan. */
export type PlanLimits = {
  /** GST invoices (sales): the trial's month. */
  invoices: number | null;
  /** Customers and suppliers saved. */
  parties: number | null;
  /** Companies (GSTINs): one in every plan. The app keeps to it itself (MAX_GST_REGISTRATIONS). */
  companies: number;
  products: number | null;
  /** New e-way bills in a calendar month (the whole trial, for the trial). */
  ewb: number | null;
  /** New e-invoices, counted like e-way bills. */
  einvoice: number | null;
  /** Products in the catalogue. */
  catalogue: number | null;
  /** Orders from customers through the catalogue link. */
  orders: number | null;
  stock: boolean;
};

export type PlanId = "trial" | "basic" | "basic_plus" | "standard" | "pro" | "enterprise";
export type Plan = {
  id: PlanId;
  name: string;
  /** Paise, for the whole period; null for the trial, which is free. */
  prices: Record<PlanPeriod, number> | null;
  limits: PlanLimits;
};

const rupees = (month: number, half: number, year: number) => ({ month: month * 100, half: half * 100, year: year * 100 });
const OPEN = { invoices: null, parties: null, products: null } as const;

export const TRIAL: Plan = {
  id: "trial",
  name: "Free trial",
  prices: null,
  limits: { invoices: 20, parties: 20, companies: 1, products: 50, ewb: 5, einvoice: 5, catalogue: 10, orders: 10, stock: false },
};
export const TRIAL_MONTHS = 1;

/** Cheapest first: the order shown. A dearer plan may have just as much of something: Basic+ and Standard both have 20 e-way bills. */
export const PLANS: Plan[] = [
  { id: "basic", name: "Basic", prices: rupees(49, 249, 499), limits: { ...OPEN, companies: 1, ewb: 0, einvoice: 0, catalogue: 50, orders: 0, stock: false } },
  { id: "basic_plus", name: "Basic+", prices: rupees(149, 799, 1499), limits: { ...OPEN, companies: 1, ewb: 20, einvoice: 0, catalogue: 50, orders: 0, stock: false } },
  { id: "standard", name: "Standard", prices: rupees(299, 1499, 2999), limits: { ...OPEN, companies: 1, ewb: 20, einvoice: 20, catalogue: 300, orders: null, stock: true } },
  { id: "pro", name: "Pro", prices: rupees(399, 1999, 3999), limits: { ...OPEN, companies: 1, ewb: 50, einvoice: 50, catalogue: 500, orders: null, stock: true } },
  { id: "enterprise", name: "Enterprise", prices: rupees(999, 4999, 9999), limits: { ...OPEN, companies: 1, ewb: 200, einvoice: 200, catalogue: null, orders: null, stock: true } },
];

/** The next dearer plan with more of `feature` than plan `id` has. */
export function planWithMore(id: PlanId, feature: "ewb" | "einvoice" | "orders" | "catalogue"): Plan | undefined {
  const has = (planById(id) ?? TRIAL).limits[feature];
  if (has === null) return undefined;
  return PLANS.slice(PLANS.findIndex((plan) => plan.id === id) + 1).find((plan) => plan.limits[feature] === null || plan.limits[feature]! > has);
}

export const planById = (id: string): Plan | undefined => (id === "trial" ? TRIAL : PLANS.find((plan) => plan.id === id));

/** Google Play: one subscription for each plan, with a base plan for each period. These ids must be made exactly so in Play Console. */
export const playProductOf = (id: PlanId) => `plan_${id}`;
export const PLAY_BASE_PLANS: Record<PlanPeriod, string> = { month: "monthly", half: "six-months", year: "yearly" };
export const planOfPlayProduct = (productId: string | undefined) => PLANS.find((plan) => playProductOf(plan.id) === productId);
export const periodOfBasePlan = (basePlanId: string | undefined) => PLAN_PERIODS.find((period) => PLAY_BASE_PLANS[period] === basePlanId);
