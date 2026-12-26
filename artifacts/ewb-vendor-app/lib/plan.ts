import { formatDate, type Invoice, type Product } from '@/lib/domain';

/**
 * The account's subscription plan: what it holds, and what is used of it. The server decides the plan, checks it
 * with Google Play and counts e-way bills, e-invoices and orders (api-server lib/account-plan.ts); invoices,
 * parties and products are made offline, so they are counted here. Every plan has one company (MAX_GST_REGISTRATIONS).
 *
 * Saved things are never locked: after the trial or a plan ends, everything can still be seen, printed and shared.
 */

export type PlanPeriod = 'month' | 'half' | 'year';
export const PERIODS: { value: PlanPeriod; label: string; months: number }[] = [
  { value: 'month', label: '1 month', months: 1 },
  { value: 'half', label: '6 months', months: 6 },
  { value: 'year', label: '1 year', months: 12 },
];
export const periodName = (period: PlanPeriod) => PERIODS.find((item) => item.value === period)?.label ?? '';

/** null: no limit. 0: not in the plan. */
export type PlanLimits = {
  invoices: number | null;
  parties: number | null;
  companies: number;
  products: number | null;
  ewb: number | null;
  einvoice: number | null;
  catalogue: number | null;
  orders: number | null;
  stock: boolean;
};
export type Plan = { id: string; name: string; prices: Record<PlanPeriod, number> | null; limits: PlanLimits };
export type PlanOnSale = Plan & { prices: Record<PlanPeriod, number>; playProduct: string };

/** GET /plan. */
export type PlanInfo = {
  plan: Plan;
  state: 'trial' | 'active' | 'ended';
  startedAt: string;
  endsAt: string;
  period: PlanPeriod | null;
  source: 'play' | 'sandbox' | 'admin' | null;
  renews: boolean;
  /** The Google Play product paying for the plan. */
  playProduct: string | null;
  paymentProblem: boolean;
  /** Counted in `usagePeriod`: "trial", or a month (YYYY-MM, India). */
  usage: { ewb: number; einvoice: number; orders: number };
  usagePeriod: string;
  /** `had`: parties and products saved before the trial; they do not count against its limits. */
  trial: { startedAt: string; endsAt: string; had: { parties: number; products: number } };
  /** Credits bought before plans came: they pay for e-way bills and e-invoices once the plan's are used. */
  oldCredits: number;
  history: { at: string; planId: string; period: PlanPeriod; amountPaise: number; reference: string; test?: boolean }[];
  /** "play": sold through Google Play. "sandbox": a test server. "off": not sold now. */
  sales: 'play' | 'sandbox' | 'off';
  trialPlan: Plan;
  plans: PlanOnSale[];
  playBasePlans: Record<PlanPeriod, string>;
};

/** What is about to be made. 'document': anything new without a limit of its own (a purchase, a proforma invoice, an entry…). */
export type PlanNeed = 'invoice' | 'document' | 'party' | 'product' | 'ewb' | 'einvoice' | 'orders' | 'catalogue' | 'stock';
export type PlanBlock = { title: string; message: string };
/** The account's own records, counted against the limits. */
export type PlanCounts = { invoices: Invoice[]; parties: unknown[]; products: unknown[] };

const DAY = 86_400_000;
/** A renewing plan stays open this long after its end without internet: the renewal is usually paid. */
const OFFLINE_GRACE_MS = 3 * DAY;

export function planStateNow(info: PlanInfo, now = Date.now()): PlanInfo['state'] {
  if (info.state === 'ended') return 'ended';
  const end = Date.parse(info.endsAt) + (info.renews ? OFFLINE_GRACE_MS : 0);
  return now < end ? info.state : 'ended';
}

/** A phone's clock may run this far behind the server's: a month just started must not show a day too many. */
const CLOCK_SLACK_MS = 10 * 60_000;
/** Whole days left of the plan, today included. */
export const daysLeft = (info: PlanInfo, now = Date.now()) => Math.max(0, Math.ceil((Date.parse(info.endsAt) - now - CLOCK_SLACK_MS) / DAY));

/** Until when the plan runs, in one line. */
export function planLine(info: PlanInfo, now = Date.now()): string {
  const until = formatDate(info.endsAt);
  if (planStateNow(info, now) === 'ended') return `Ended on ${until}`;
  if (info.renews) return `Renews on ${until}`;
  const left = daysLeft(info, now);
  return `${left} day${left === 1 ? '' : 's'} left · until ${until}`;
}

const monthNow = (now: number) => new Date(now + 330 * 60_000).toISOString().slice(0, 7);

/** GST invoices: finished sales on a tax invoice or bill of supply. Drafts, purchases, proforma invoices, challans and notes are not counted. */
export const isGstInvoice = (invoice: Pick<Invoice, 'kind' | 'documentType'>) =>
  invoice.kind !== 'purchase' && ['tax invoice', 'bill of supply'].includes((invoice.documentType || 'Tax invoice').trim().toLowerCase());

/** What is used of a limit now. */
export function planUsed(info: PlanInfo, need: PlanNeed, counts: PlanCounts, now = Date.now()): number {
  const current = info.usagePeriod === 'trial' || info.usagePeriod === monthNow(now);
  switch (need) {
    case 'invoice': return counts.invoices.filter((invoice) => isGstInvoice(invoice) && !invoice.unsaved && invoice.status !== 'draft' && invoice.createdAt >= info.trial.startedAt).length;
    case 'party': return Math.max(0, counts.parties.length - info.trial.had.parties);
    case 'product': return Math.max(0, counts.products.length - info.trial.had.products);
    case 'ewb': return current ? info.usage.ewb : 0;
    case 'einvoice': return current ? info.usage.einvoice : 0;
    case 'orders': return current ? info.usage.orders : 0;
    default: return 0;
  }
}

/** The limit for `need`; null for none. */
export function planLimit(limits: PlanLimits, need: PlanNeed): number | null {
  switch (need) {
    case 'invoice': return limits.invoices;
    case 'party': return limits.parties;
    case 'product': return limits.products;
    case 'ewb': return limits.ewb;
    case 'einvoice': return limits.einvoice;
    case 'orders': return limits.orders;
    case 'catalogue': return limits.catalogue;
    case 'stock': return limits.stock ? null : 0;
    default: return null;
  }
}

/** The next dearer plan with more of `need` than the plan now; one that has just as much is passed over (Basic+ and Standard: 20 e-way bills). */
export function planWithMore(info: PlanInfo | null | undefined, need: PlanNeed): PlanOnSale | undefined {
  if (!info) return undefined;
  const has = planLimit(info.plan.limits, need);
  if (has === null) return undefined;
  return info.plans.slice(info.plans.findIndex((plan) => plan.id === info.plan.id) + 1).find((plan) => {
    const limit = planLimit(plan.limits, need);
    return limit === null || limit > has;
  });
}

/** Said when the plan does not have it at all. */
const NOT_IN_PLAN: Partial<Record<PlanNeed, string>> = {
  ewb: 'E-way bills are not in your plan',
  einvoice: 'E-invoices are not in your plan',
  orders: 'Customer orders are not in your plan',
  catalogue: 'The catalogue is not in your plan',
  stock: 'Stock is not in your plan',
};
const USED_UP: Partial<Record<PlanNeed, (limit: number) => string>> = {
  invoice: (limit) => `All ${limit} GST invoices are used`,
  party: (limit) => `All ${limit} parties are used`,
  product: (limit) => `All ${limit} products are used`,
  orders: (limit) => `All ${limit} customer orders are used`,
  ewb: (limit) => `All ${limit} e-way bills are used`,
  einvoice: (limit) => `All ${limit} e-invoices are used`,
};
/** An e-way bill or e-invoice made on credits bought before plans. */
const CREDITS_EACH = 5;

/**
 * Why the plan does not allow `more` of `need` (one, unless said), or null when it does. Null too while the plan is
 * not known (never loaded): the server still checks what costs money.
 */
export function planBlock(info: PlanInfo | null | undefined, need: PlanNeed, counts: PlanCounts, more = 1, now = Date.now()): PlanBlock | null {
  if (!info) return null;
  if ((need === 'ewb' || need === 'einvoice') && info.oldCredits >= CREDITS_EACH * more) return null;
  const trial = info.plan.id === 'trial';
  // Stock is only shown or not: what the plan had stays in view after its end.
  if (need !== 'stock' && planStateNow(info, now) === 'ended') {
    return {
      title: trial ? 'Your free trial has ended' : `Your ${info.plan.name} plan has ended`,
      message: 'Choose a plan to make new ones. Everything you saved stays here: you can see, print and share it.',
    };
  }
  const limit = planLimit(info.plan.limits, need);
  if (limit === null) return null;
  const bigger = planWithMore(info, need);
  if (limit === 0) return { title: NOT_IN_PLAN[need] ?? 'This is not in your plan', message: bigger ? `You get it from the ${bigger.name} plan.` : 'Choose another plan to use it.' };
  if (need === 'catalogue') return null;
  const used = planUsed(info, need, counts, now);
  if (used + more <= limit) return null;
  const left = Math.max(0, limit - used);
  const title = left ? `Only ${left} left in your plan` : USED_UP[need]?.(limit) ?? 'Your plan is full';
  // Not every plan has more: Basic has no e-way bills.
  if (trial) return { title, message: bigger && bigger.id !== info.plans[0]?.id ? `That is the limit of the free trial. To go on, choose the ${bigger.name} plan or a bigger one.` : 'That is the limit of the free trial. Choose a plan to go on.' };
  return { title, message: bigger ? `They start again next month. To go on now, take the ${bigger.name} plan.` : 'They start again next month.' };
}

/** By name, then id: which products come first when the plan holds fewer than are ticked. The server does the same (routes/catalogue.ts). */
const byName = (a: Product, b: Product) => {
  const [x, y] = [a.name.trim().toLowerCase(), b.name.trim().toLowerCase()];
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : 1;
};

/** The ticked products of one firm that the plan lets into its catalogue. */
export function catalogueProducts(ticked: Product[], info: PlanInfo | null | undefined): Product[] {
  const limit = info?.plan.limits.catalogue ?? null;
  return limit === null || ticked.length <= limit ? ticked : [...ticked].sort(byName).slice(0, limit);
}
