/**
 * Onboarding ("nurture") emails from the founder's mailbox (docs/EMAIL.md).
 *
 * - Welcome: right after sign-up (the emailWelcome function, on the account's first write).
 * - API login help: right after the portal refuses an API login (emailAccountEvents sees the refused
 *   attempt in the account), at most once a day and 3 times per GSTIN, never once that login works.
 * - The rest: by a schedule between 9 and 11 AM IST (emailNurture, every 15 minutes),
 *   each person getting the next email that fits what they have done so far.
 * - Emails about the plan (trial ending or over, limit used up, plan ending or over, renewal payment failed):
 *   only to accounts that have a plan, that is, that opened an app with plans (lib/account-plan.ts).
 * - At most `dailyCap` emails a day (welcomes count, but are never held back).
 * - Nothing goes out until an admin turns sending on and approves each email (settings below).
 * - Unsubscribe stops every onboarding email; codes, password resets and receipts are not affected.
 *
 * State lives in three small shared documents: settings/email-nurture, email_state/<account>
 * (what each person got, and whether they unsubscribed) and email_quota/<IST day>. Every send,
 * open, click and unsubscribe is also appended to the email_events log for the admin panel.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { boughtCredits, planFull, planOf } from "./account-plan";
import { hasPaymentProblem, planState } from "./plan-facts";
import { directory, type DirectoryUser } from "./admin-directory";
import { logger } from "./logger";
import { apiLoginOf, firstVerifiedAtOf, isRevenuePurchase, istDay } from "./metrics";
import { planWithMore, type PlanId } from "./plans";
import { appendLog, currentPeriod, listDocs, peekWorkspace, queryLogs, readDoc, withDoc, type LogRecord, type Workspace } from "./store";
import { isSuspended, suspendedAccounts } from "./suspensions";
import { creditCosts } from "./wallet";
import { loginIssuesOf, type LoginAttempt, type LoginIssue } from "./login-checks";
import { deliver, isConnectionError, isRecipientRejection, LOGO_CID, LOGO_URL, logoBytes, nurtureMailer } from "./smtp-mailer";
import { firstNameFrom, NURTURE_CAMPAIGN_IDS, NURTURE_CAMPAIGNS, renderNurtureEmail, RETIRED_CAMPAIGNS, type NurtureCampaignId, type NurtureVars, type OpenTarget, type PlanFacts, type RenderedEmail } from "./nurture-templates";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Send window, IST hours [start, end). The schedule runs every 15 minutes inside it. */
export const WINDOW = { start: 9, end: 11 } as const;
/** How long before the end of the free trial, and of a plan that does not renew, its email goes out. */
const TRIAL_ENDING_DAYS = 5;
const PLAN_ENDING_DAYS = 3;
/** Nobody is told of an end longer ago than this. */
const ENDED_MAX_AGE = 45 * DAY;
/** Emails that may be sent again (a new month, a new end), and the days between two at the least. */
const REPEAT_DAYS: Partial<Record<NurtureCampaignId, number>> = { plan_limit: 5, plan_ending: 20, plan_ended: 20, payment_problem: 20 };
/** Emails about the plan wait only this long after another email, and those that cannot wait not at all. */
const GAP_PLAN = 20 * HOUR;
const NO_GAP: readonly NurtureCampaignId[] = ["plan_limit", "payment_problem"];
/** Gap after the welcome email before the next one (the API-setup email goes out the next day). */
const GAP_AFTER_WELCOME = 20 * HOUR;
/** Gap between any other two onboarding emails to the same person. */
const GAP = 44 * HOUR;
/** Welcome emails the schedule may still send (if the instant one did not go out). */
const WELCOME_FALLBACK_AGE = 2 * DAY;
/**
 * Stop writing to an address after the receiving server refused it this many times in a row (no such
 * user, mailbox unavailable). Dropped connections, timeouts and our own mailbox's errors never count.
 */
const MAX_BOUNCES = 3;
/** API login help: at most one email per GSTIN in this long, and at most this many per GSTIN in all. */
export const LOGIN_HELP_REPEAT = 24 * HOUR;
export const LOGIN_HELP_MAX_PER_GSTIN = 3;
/** A refused attempt older than this (a late or repeated trigger) gets no email: the moment has passed. */
const LOGIN_HELP_MAX_AGE = HOUR;

const SITE = "https://ewayeasy.in";
const WHATSAPP = "https://wa.me/919265507206";

/* ---------- Settings (admin panel) ---------- */

export type EmailSettings = {
  /** Master switch: nothing is sent while false. */
  enabled: boolean;
  dailyCap: number;
  /** Each email must be approved (turned on) on its own. */
  campaigns: Record<NurtureCampaignId, boolean>;
  updatedAt: string | null;
  updatedBy: string | null;
};

const SETTINGS: [string, string] = ["settings", "email-nurture"];

function withDefaults(saved: Partial<EmailSettings> | null): EmailSettings {
  const campaigns = Object.fromEntries(NURTURE_CAMPAIGN_IDS.map((id) => [id, saved?.campaigns?.[id] === true])) as Record<NurtureCampaignId, boolean>;
  const cap = Number(saved?.dailyCap);
  return {
    enabled: saved?.enabled === true,
    dailyCap: Number.isFinite(cap) && cap >= 0 ? Math.min(500, Math.floor(cap)) : 50,
    campaigns,
    updatedAt: saved?.updatedAt ?? null,
    updatedBy: saved?.updatedBy ?? null,
  };
}

export async function emailSettings(): Promise<EmailSettings> {
  return withDefaults(await readDoc<Partial<EmailSettings>>(...SETTINGS).catch(() => null));
}

export type SettingsPatch = { enabled?: boolean; dailyCap?: number; campaigns?: Partial<Record<NurtureCampaignId, boolean>> };

export async function updateEmailSettings(patch: SettingsPatch, by: string): Promise<{ before: EmailSettings; after: EmailSettings }> {
  return withDoc<Partial<EmailSettings>, { before: EmailSettings; after: EmailSettings }>(...SETTINGS, (current) => {
    const before = withDefaults(current);
    const after = withDefaults({
      ...before,
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      ...(patch.dailyCap === undefined ? {} : { dailyCap: patch.dailyCap }),
      campaigns: { ...before.campaigns, ...(patch.campaigns ?? {}) },
      updatedAt: new Date().toISOString(),
      updatedBy: by,
    });
    return { next: after, result: { before, after } };
  });
}

/* ---------- Per-person state ---------- */

export type EmailState = {
  workspaceId: string;
  email: string | null;
  /** When each email was sent (ISO), oldest first. */
  sent: Partial<Record<NurtureCampaignId, string[]>>;
  lastSentAt?: string | null;
  lastCampaign?: NurtureCampaignId | null;
  unsubscribedAt?: string | null;
  /** The email whose link was used, or "header" for the mail app's own unsubscribe button. */
  unsubscribedVia?: string | null;
  /** Sends in a row the receiving server refused because of the address (no such user, mailbox unavailable or full). */
  bounces?: number;
  /**
   * No longer read. Until 12 Dec 2026 it counted every failed send, dropped connections included, so it
   * could silence people whose address is fine; `bounces` replaces it and starts again from zero.
   */
  failures?: number;
  /** API login help emails sent, by GSTIN (ISO times, oldest first). */
  loginHelp?: Record<string, string[]>;
};

const STATE = "email_state";
const QUOTA = "email_quota";

export const readEmailState = (workspaceId: string) => readDoc<EmailState>(STATE, workspaceId);

const fresh = (workspaceId: string, email: string | null): EmailState => ({ workspaceId, email, sent: {} });
const last = (list: string[] | undefined) => (list?.length ? Date.parse(list[list.length - 1]!) : 0);

/* ---------- Who gets what ---------- */

export type PlanSignals = {
  trial: boolean;
  startedAt: number;
  endsAt: number;
  ended: boolean;
  /** Google Play takes the next payment by itself. */
  renews: boolean;
  /** Google Play could not take the renewal payment. */
  problem: boolean;
  /** All e-way bills or e-invoices of the trial or the month are used. */
  full: boolean;
  /** Whether the plan has e-way bills at all (Basic has none). */
  hasEwb: boolean;
  /** Credits bought before plans still pay for a bill, so nothing is blocked yet. */
  credits: boolean;
};

export type Signals = {
  createdAt: number;
  apiLogin: ReturnType<typeof apiLoginOf>;
  invoices: number | null;
  ewbs: number | null;
  lastInvoiceAt: number | null;
  /** The plan; null for an account that never opened an app with plans. */
  plan: PlanSignals | null;
};

export function signalsOf(workspace: Workspace, now: number): Signals {
  const counts = workspace.counts;
  return {
    createdAt: Date.parse(workspace.createdAt) || now,
    apiLogin: apiLoginOf(workspace),
    // Accounts from before counts were kept have none: invoice-based emails are skipped for them.
    invoices: counts ? counts.invoices : null,
    ewbs: counts ? counts.ewbs : null,
    lastInvoiceAt: counts?.lastInvoiceAt ? Date.parse(counts.lastInvoiceAt) : null,
    plan: planSignals(workspace, now),
  };
}

function planSignals(workspace: Workspace, now: number): PlanSignals | null {
  const record = workspace.plan;
  if (!record) return null;
  return {
    trial: record.id === "trial",
    startedAt: Date.parse(record.startedAt),
    endsAt: Date.parse(record.endsAt),
    ended: planState(record, now) === "ended",
    renews: record.play?.renews ?? false,
    problem: hasPaymentProblem(record),
    full: planFull(record, now) !== null,
    hasEwb: planOf(record).limits.ewb !== 0,
    credits: boughtCredits(workspace) >= creditCosts.generate,
  };
}

/** What the emails say about the plan. */
function planFacts(workspace: Pick<Workspace, "plan"> | null, now: number): PlanFacts | null {
  const record = workspace?.plan;
  if (!record) return null;
  const plan = planOf(record);
  const unit = planFull(record, now);
  const next = unit ? planWithMore(record.id as PlanId, unit) : undefined;
  return {
    name: plan.name,
    trial: record.id === "trial",
    startedAt: record.startedAt,
    endsAt: record.endsAt,
    full: unit ? { unit, limit: plan.limits[unit]!, next: next ? { name: next.name, limit: next.limits[unit], monthPaise: next.prices!.month } : null } : null,
  };
}

/** Start of the time a plan's bills are counted in: the trial, or the calendar month (India). */
const countedSince = (plan: PlanSignals, now: number) => (plan.trial ? plan.startedAt : Math.max(plan.startedAt, Date.parse(`${currentPeriod(new Date(now))}-01T00:00:00+05:30`)));

/** The email about the plan this person should get now, or null. */
function planCampaign(plan: PlanSignals, sent: EmailState["sent"], now: number, enabled: Record<NurtureCampaignId, boolean>): NurtureCampaignId | null {
  const left = plan.endsAt - now;
  const recentEnd = plan.ended && now >= plan.endsAt && -left <= ENDED_MAX_AGE;
  const wants: [NurtureCampaignId, boolean][] = [
    ["payment_problem", !plan.trial && plan.problem && now - last(sent.payment_problem) >= REPEAT_DAYS.payment_problem! * DAY],
    ["plan_ended", !plan.trial && !plan.problem && recentEnd && last(sent.plan_ended) < plan.endsAt],
    ["plan_limit", plan.full && !plan.credits && last(sent.plan_limit) < countedSince(plan, now)],
    ["plan_ending", !plan.trial && !plan.renews && !plan.ended && left <= PLAN_ENDING_DAYS * DAY && last(sent.plan_ending) < plan.endsAt - 2 * PLAN_ENDING_DAYS * DAY],
    // Bought credits go on paying for bills after the trial: these people are told once the credits are used.
    ["trial_ended", plan.trial && recentEnd && !plan.credits && !sent.trial_ended?.length],
    ["trial_ending", plan.trial && !plan.ended && !plan.credits && left <= TRIAL_ENDING_DAYS * DAY && !sent.trial_ending?.length],
  ];
  return wants.find(([id, wanted]) => wanted && enabled[id])?.[0] ?? null;
}

/**
 * The email this person should get now, or null. `enabled` leaves out emails that are not approved.
 * Order: what the plan needs first, then the onboarding steps in order.
 */
export function nextCampaign(s: Signals, state: EmailState | null, now: number, enabled: Record<NurtureCampaignId, boolean>): NurtureCampaignId | null {
  if (state?.unsubscribedAt || (state?.bounces ?? 0) >= MAX_BOUNCES) return null;
  const sent = state?.sent ?? {};
  const age = now - s.createdAt;
  const sinceLast = state?.lastSentAt ? now - Date.parse(state.lastSentAt) : Infinity;
  const gap = state?.lastCampaign === "welcome" ? GAP_AFTER_WELCOME : GAP;
  const { plan } = s;

  const about = plan ? planCampaign(plan, sent, now, enabled) : null;
  if (about) return NO_GAP.includes(about) || sinceLast >= GAP_PLAN ? about : null;

  // Nothing new can be made after the end of the trial or plan: no email asks for it. Basic has no e-way bills.
  const canMake = !plan || !plan.ended || plan.credits;
  const canEwb = !plan || plan.credits || (!plan.ended && plan.hasEwb);
  const wants: [NurtureCampaignId, boolean][] = [
    ["welcome", !sent.welcome?.length && age <= WELCOME_FALLBACK_AGE],
    ["api_setup", canEwb && !sent.api_setup?.length && s.apiLogin !== "verified" && age >= DAY],
    ["first_invoice", canMake && !sent.first_invoice?.length && s.invoices === 0 && age >= 3 * DAY],
    ["first_ewb", canEwb && !sent.first_ewb?.length && (s.invoices ?? 0) > 0 && s.ewbs === 0 && s.lastInvoiceAt !== null && now - s.lastInvoiceAt >= DAY],
  ];
  for (const [id, wanted] of wants) {
    if (!wanted || !enabled[id]) continue;
    if (sinceLast < gap) return null;
    return id;
  }
  return null;
}

/* ---------- Signed links ---------- */

/** `c` may be a campaign no longer sent: the links in its emails still work. */
type LinkData = { w: string; s: string; c: NurtureCampaignId | "test" };

function linkKey(): Buffer {
  const secret = process.env["EWB_CREDENTIALS_SECRET"] || process.env["OTP_PEPPER"] || (process.env["NODE_ENV"] === "production" ? "" : "dev-email-links");
  if (!secret) throw new Error("EWB_CREDENTIALS_SECRET is not set: email links cannot be signed.");
  return createHmac("sha256", secret).update("email-links:v1").digest();
}

export function signLink(data: LinkData): string {
  const body = Buffer.from(JSON.stringify(data)).toString("base64url");
  const sig = createHmac("sha256", linkKey()).update(body).digest().subarray(0, 16).toString("base64url");
  return `${body}.${sig}`;
}

export function readLink(token: string): LinkData | null {
  const [body, sig] = token.replace(/\.gif$/, "").split(".");
  if (!body || !sig || body.length > 400) return null;
  const expected = createHmac("sha256", linkKey()).update(body).digest().subarray(0, 16);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LinkData;
    if (typeof data.w !== "string" || typeof data.s !== "string" || (data.c !== "test" && !NURTURE_CAMPAIGN_IDS.includes(data.c) && !(data.c in RETIRED_CAMPAIGNS))) return null;
    return data;
  } catch {
    return null;
  }
}

const linkBase = () => (process.env["EMAIL_LINK_BASE"]?.trim() || "https://ewb---generator.web.app/api/email").replace(/\/+$/, "");

/** "wallet": in the credit emails sent before plans; the app opens the plans there now. */
export const CLICK_TARGETS = ["home", "subscription", "wallet", "invoice", "ewaybill", "api-setup", "guide", "video", "website", "whatsapp"] as const;
export type ClickTarget = (typeof CLICK_TARGETS)[number];

/** Where a tracked link goes. Only these destinations exist, so the redirect cannot be abused. */
export function destination(to: string, campaign: string): string {
  const src = `email_${campaign}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  const utm = `utm_source=email&utm_medium=onboarding&utm_campaign=${encodeURIComponent(campaign)}`;
  switch (to) {
    case "home":
    case "subscription":
    case "wallet":
    case "invoice":
    case "ewaybill":
    case "api-setup":
      return `${SITE}/open/${to}?src=${src}&${utm}`;
    case "guide":
      return `${SITE}/eway-bill-api-setup?${utm}`;
    case "video":
      return process.env["TUTORIAL_VIDEO_URL"]?.trim() || `${SITE}/eway-bill-api-setup?${utm}`;
    case "website":
      return `${SITE}/login?src=${src}&${utm}`;
    case "whatsapp":
      return `${WHATSAPP}?text=${encodeURIComponent("नमस्ते, मुझे E-Way Easy में मदद चाहिए।")}`;
    default:
      return SITE;
  }
}

function links(token: string, target: OpenTarget, track: boolean) {
  const base = linkBase();
  const click = (to: ClickTarget) => `${base}/c/${token}?to=${to}`;
  return {
    ctaUrl: click(target),
    guideUrl: click("guide"),
    videoUrl: process.env["TUTORIAL_VIDEO_URL"]?.trim() ? click("video") : null,
    websiteUrl: click("website"),
    whatsappUrl: click("whatsapp"),
    unsubscribeUrl: `${base}/u/${token}`,
    pixelUrl: track ? `${base}/o/${token}.gif` : null,
  };
}

/* ---------- Rendering one email ---------- */

/** api_login_help: which GSTIN was refused and why. */
export type LoginHelpDetails = { gstin: string; issues: LoginIssue[] };

async function compose(campaign: NurtureCampaignId, user: { name: string | null; email: string }, token: string, track: boolean, inline: boolean, about: { help?: LoginHelpDetails; plan?: PlanFacts | null } = {}) {
  const { help, plan } = about;
  const logo = inline ? await logoBytes() : null;
  const vars: NurtureVars = {
    firstName: firstNameFrom(user.name),
    email: user.email,
    ...links(token, NURTURE_CAMPAIGNS[campaign].target, track),
    logoSrc: logo ? `cid:${LOGO_CID}` : LOGO_URL,
    trial: plan?.trial ?? false,
    plan,
    ...(help ? { gstin: help.gstin, loginIssues: help.issues } : {}),
  };
  return { rendered: renderNurtureEmail(campaign, vars), logo };
}

/** What previews and test sends of the API login help email show: an example GSTIN and a common mistake. */
const SAMPLE_LOGIN_HELP: LoginHelpDetails = { gstin: "27ABCDE1234F1Z5", issues: ["username_no_api"] };

/** What previews and test sends of the emails about the plan show: an example trial, or an example plan. */
function samplePlan(campaign: NurtureCampaignId, now = Date.now()): PlanFacts | null {
  const at = (days: number) => new Date(now + days * DAY).toISOString();
  const trial = campaign === "trial_ending" || campaign === "trial_ended" || campaign === "welcome";
  const ends = campaign === "trial_ending" ? TRIAL_ENDING_DAYS : campaign === "plan_ending" ? PLAN_ENDING_DAYS : campaign === "welcome" || campaign === "plan_limit" ? 20 : -1;
  const record = { id: trial ? "trial" : "basic_plus", startedAt: at(ends - 30), endsAt: at(ends) };
  const plan = planOf(record);
  const next = planWithMore(record.id as PlanId, "ewb")!;
  return { name: plan.name, trial, startedAt: record.startedAt, endsAt: record.endsAt, full: campaign === "plan_limit" ? { unit: "ewb", limit: plan.limits.ewb!, next: { name: next.name, limit: next.limits.ewb, monthPaise: next.prices!.month } } : null };
}
const sample = (campaign: NurtureCampaignId) => ({ help: campaign === "api_login_help" ? SAMPLE_LOGIN_HELP : undefined, plan: samplePlan(campaign) });

/** A sample for the admin panel's preview (no tracking, logo from the website). */
export async function previewEmail(campaign: NurtureCampaignId, user: { name: string | null; email: string }): Promise<RenderedEmail> {
  return (await compose(campaign, user, signLink({ w: "preview", s: "preview", c: "test" }), false, false, sample(campaign))).rendered;
}

/* ---------- Sending ---------- */

export type SendResult = { ok: true; sendId: string } | { ok: false; reason: "disabled" | "not_configured" | "no_email" | "unsubscribed" | "already_sent" | "cap" | "failed"; error?: string };

async function claimQuota(day: string, cap: number, force: boolean): Promise<boolean> {
  return withDoc<{ count: number }, boolean>(QUOTA, day, (current) => {
    const count = current?.count ?? 0;
    if (!force && count >= cap) return { next: current, result: false };
    return { next: { count: count + 1 }, result: true };
  });
}

async function releaseQuota(day: string) {
  await withDoc<{ count: number }, null>(QUOTA, day, (current) => ({ next: current ? { count: Math.max(0, current.count - 1) } : null, result: null })).catch(() => undefined);
}

export async function sentToday(now = Date.now()): Promise<number> {
  return (await readDoc<{ count: number }>(QUOTA, istDay(new Date(now).toISOString())))?.count ?? 0;
}

/**
 * Sends one onboarding email to one account, at most once per campaign (about the plan: again after REPEAT_DAYS;
 * API login help: once a day and 3 times per GSTIN, with `help` naming the GSTIN).
 * The send is claimed in email_state before it goes out, so a retried trigger or an
 * overlapping schedule run cannot send it twice; a refused send gives the claim back.
 */
export async function sendCampaign(workspaceId: string, campaign: NurtureCampaignId, opts: { user: DirectoryUser; force?: boolean; settings: EmailSettings; now?: number; help?: LoginHelpDetails & { portal?: string } }): Promise<SendResult> {
  const now = opts.now ?? Date.now();
  const at = new Date(now).toISOString();
  const email = opts.user.email?.toLowerCase() ?? null;
  const helpGstin = campaign === "api_login_help" ? opts.help?.gstin ?? null : null;
  if (!opts.settings.enabled || !opts.settings.campaigns[campaign]) return { ok: false, reason: "disabled" };
  if (!nurtureMailer().configured()) return { ok: false, reason: "not_configured" };
  if (!email || !opts.user.emailVerified || opts.user.disabled) return { ok: false, reason: "no_email" };
  if (campaign === "api_login_help" && !helpGstin) return { ok: false, reason: "failed", error: "No GSTIN for the API login help email." };

  const claim = await withDoc<EmailState, SendResult | null>(STATE, workspaceId, (current) => {
    const state = current ?? fresh(workspaceId, email);
    if (state.unsubscribedAt) return { next: current, result: { ok: false, reason: "unsubscribed" } };
    const list = state.sent[campaign] ?? [];
    if (helpGstin) {
      // Per GSTIN: once a day at most, and only a few times in all, however often the login is refused.
      const times = state.loginHelp?.[helpGstin] ?? [];
      if (times.length >= LOGIN_HELP_MAX_PER_GSTIN || now - last(times) < LOGIN_HELP_REPEAT) return { next: current, result: { ok: false, reason: "already_sent" } };
      const next: EmailState = { ...state, email, sent: { ...state.sent, [campaign]: [...list, at].slice(-20) }, loginHelp: { ...state.loginHelp, [helpGstin]: [...times, at] }, lastSentAt: at, lastCampaign: campaign };
      return { next, result: null };
    }
    const again = REPEAT_DAYS[campaign];
    const repeatable = again !== undefined && now - last(list) >= again * DAY;
    if (list.length && !repeatable) return { next: current, result: { ok: false, reason: "already_sent" } };
    const next: EmailState = { ...state, email, sent: { ...state.sent, [campaign]: [...list, at].slice(-20) }, lastSentAt: at, lastCampaign: campaign };
    return { next, result: null };
  });
  if (claim) return claim;

  // Gives the claim back: removes this send and points lastSentAt/lastCampaign at the one before it.
  const undo = () =>
    withDoc<EmailState, null>(STATE, workspaceId, (current) => {
      if (!current) return { next: null, result: null };
      const sent: EmailState["sent"] = {};
      let latest: { at: string; campaign: NurtureCampaignId } | null = null;
      // Also the campaigns no longer sent, so their dates stay.
      for (const id of Object.keys(current.sent) as NurtureCampaignId[]) {
        const list = (current.sent[id] ?? []).filter((time) => !(id === campaign && time === at));
        if (!list.length) continue;
        sent[id] = list;
        const newest = list[list.length - 1]!;
        if (!latest || newest > latest.at) latest = { at: newest, campaign: id };
      }
      const loginHelp = { ...current.loginHelp };
      if (helpGstin) {
        const times = (loginHelp[helpGstin] ?? []).filter((time) => time !== at);
        if (times.length) loginHelp[helpGstin] = times;
        else delete loginHelp[helpGstin];
      }
      return { next: { ...current, sent, ...(current.loginHelp ? { loginHelp } : {}), lastSentAt: latest?.at ?? null, lastCampaign: latest?.campaign ?? null }, result: null };
    }).catch(() => undefined);

  const day = istDay(at);
  if (!(await claimQuota(day, opts.settings.dailyCap, opts.force === true))) {
    await undo();
    return { ok: false, reason: "cap" };
  }

  const sendId = randomBytes(9).toString("base64url");
  const token = signLink({ w: workspaceId, s: sendId, c: campaign });
  const help = helpGstin && opts.help ? { gstin: helpGstin, issues: opts.help.issues } : undefined;
  // Which GSTIN and what went wrong, for the admin panel (never the username or password).
  const about = help ? { gstin: help.gstin, reason: help.issues, ...(opts.help?.portal ? { portal: opts.help.portal.slice(0, 120) } : {}) } : {};
  const plan = planFacts(await peekWorkspace(workspaceId).catch(() => null), now);
  const { rendered, logo } = await compose(campaign, { name: opts.user.name, email }, token, true, true, { help, plan });
  const unsubscribe = `${linkBase()}/u/${token}`;
  let attempts = 1;
  try {
    // A dropped connection is tried once more on a fresh one (smtp-mailer.ts: deliver).
    ({ attempts } = await deliver({
      to: email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      inlineLogo: logo,
      headers: {
        "List-Unsubscribe": `<${unsubscribe}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        "X-Entity-Ref-ID": sendId,
      },
    }));
  } catch (error) {
    const message = String((error as Error).message ?? error).slice(0, 300);
    // Only the receiving server refusing the address counts toward MAX_BOUNCES; a dropped
    // connection or our mailbox's own trouble does not. Every failure is logged and tried again by a later run.
    const cause = isRecipientRejection(error) ? "recipient" : isConnectionError(error) ? "connection" : "smtp";
    await undo();
    await releaseQuota(day);
    if (cause === "recipient") await withDoc<EmailState, null>(STATE, workspaceId, (current) => ({ next: { ...(current ?? fresh(workspaceId, email)), bounces: (current?.bounces ?? 0) + 1 }, result: null })).catch(() => undefined);
    await appendLog("email_events", { at, kind: "failed", sendId, workspaceId, campaign, email, name: opts.user.name, subject: rendered.subject, error: message, cause, ...about }).catch(() => undefined);
    return { ok: false, reason: "failed", error: message };
  }
  await withDoc<EmailState, null>(STATE, workspaceId, (current) => ({ next: current?.bounces ? { ...current, bounces: 0 } : current, result: null })).catch(() => undefined);
  await appendLog("email_events", { at, kind: "sent", sendId, workspaceId, campaign, email, name: opts.user.name, subject: rendered.subject, ...(attempts > 1 ? { attempts } : {}), ...about }).catch((error) => logger.warn({ err: (error as Error).message }, "Could not log an email send"));
  return { ok: true, sendId };
}

/** The welcome email, right after the account's first write (functions.ts: emailWelcome). */
export async function sendWelcome(workspaceId: string): Promise<SendResult> {
  if (workspaceId.startsWith("sbx_")) return { ok: false, reason: "no_email" };
  const settings = await emailSettings();
  if (!settings.enabled || !settings.campaigns.welcome) return { ok: false, reason: "disabled" };
  const user = await directory().get(workspaceId);
  if (!user) return { ok: false, reason: "no_email" };
  const result = await sendCampaign(workspaceId, "welcome", { user, force: true, settings });
  logger.info({ workspaceId, result: result.ok ? "sent" : result.reason }, "Welcome email");
  return result;
}

/** Hours (IST) when the email about a used-up limit may go out at once; outside them the 9 AM run sends it. */
export const LIMIT_HOURS = { start: 8, end: 21 } as const;

/**
 * Called on every change to an account (functions.ts: emailAccountEvents). When the last e-way bill or e-invoice of
 * the trial or the month has just been used, the email goes out right away (daytime only).
 */
export async function onPlanLimit(workspaceId: string, beforeData: unknown, afterData: unknown, now = Date.now()): Promise<SendResult | null> {
  // Cheap test first: this runs on every account write.
  if (typeof afterData !== "string" || !afterData.includes('"usage"') || workspaceId.startsWith("sbx_")) return null;
  const full = (core: AccountCore | null) => (core?.plan ? planFull(core.plan, now) : null);
  const unit = full(parseCore(afterData));
  if (!unit || unit === full(parseCore(beforeData))) return null;
  const { hour } = istParts(now);
  if (hour < LIMIT_HOURS.start || hour >= LIMIT_HOURS.end) return null;
  const settings = await emailSettings();
  if (!settings.enabled || !settings.campaigns.plan_limit) return null;
  if (await isSuspended(workspaceId).catch(() => false)) return null;
  const [user, workspace, state] = await Promise.all([directory().get(workspaceId), peekWorkspace(workspaceId), readEmailState(workspaceId)]);
  if (!user || !workspace || workspace.deletionRequest) return null;
  const only = Object.fromEntries(NURTURE_CAMPAIGN_IDS.map((id) => [id, id === "plan_limit"])) as Record<NurtureCampaignId, boolean>;
  if (nextCampaign(signalsOf(workspace, now), state, now, only) !== "plan_limit") return null;
  // Counted in the daily limit, but never held back by it: the person is about to be stuck.
  const result = await sendCampaign(workspaceId, "plan_limit", { user, force: true, settings, now });
  logger.info({ workspaceId, unit, result: result.ok ? "sent" : result.reason }, "Plan limit email");
  return result;
}

/**
 * Login-check outcomes that mean the login cannot work: the portal refused it, or (blocked_input) the
 * username can never be an API user, so it was not even sent (routes/ewb.ts, lib/login-checks.ts).
 */
const REFUSED_OUTCOMES = new Set(["refused", "refused_again_skipped", "blocked_input"]);

type AccountCore = Pick<Workspace, "ewbCredentials" | "loginAttempts" | "deletionRequest" | "plan">;

function parseCore(data: unknown): AccountCore | null {
  if (typeof data !== "string") return null;
  try {
    return JSON.parse(data) as AccountCore;
  } catch {
    return null;
  }
}

/**
 * The newest login attempt in `after` that the portal refused and that `before` did not have yet.
 * Provider trouble (down, timeout, rate limit, not configured) is saved as "unchecked", never as a refusal.
 */
export function newRefusal(before: AccountCore | null, after: AccountCore): LoginAttempt | null {
  const seen = (before?.loginAttempts ?? []).reduce((max, attempt) => (attempt.at > max ? attempt.at : max), "");
  const attempts = after.loginAttempts ?? [];
  const refused = attempts.filter((attempt) => attempt.at > seen && REFUSED_OUTCOMES.has(attempt.outcome)).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (!refused) return null;
  // That GSTIN's login works after all (saved earlier, or a later check passed): nothing to help with.
  if (after.ewbCredentials?.[refused.gstin]?.status === "verified") return null;
  if (attempts.some((attempt) => attempt.gstin === refused.gstin && attempt.outcome === "valid" && attempt.at > refused.at)) return null;
  return refused;
}

/**
 * Called on every change to an account (functions.ts: emailAccountEvents), with the stored account
 * document before and after. When the change adds a login attempt the portal refused (wrong username
 * or password, API user not made or not linked to our GSP), the API login help email goes out right
 * away: from the web app and the Android app alike, since both save the login through PUT /ewb-credentials.
 * null when there is nothing to send (no new refusal, the login works, a sandbox or suspended account).
 */
export async function onLoginRefused(workspaceId: string, beforeData: unknown, afterData: unknown, now = Date.now()): Promise<SendResult | null> {
  // Cheap test first: this runs on every account write.
  if (typeof afterData !== "string" || !(afterData.includes('"refused') || afterData.includes('"blocked_input'))) return null;
  if (workspaceId.startsWith("sbx_")) return null;
  const after = parseCore(afterData);
  if (!after || after.deletionRequest) return null;
  const attempt = newRefusal(parseCore(beforeData), after);
  if (!attempt || now - Date.parse(attempt.at) > LOGIN_HELP_MAX_AGE) return null;
  const settings = await emailSettings();
  if (!settings.enabled || !settings.campaigns.api_login_help) return { ok: false, reason: "disabled" };
  if (await isSuspended(workspaceId).catch(() => false)) return null;
  // Most refusals come in a row: answer those from the email state alone (sendCampaign's claim still decides for sure).
  const state = await readEmailState(workspaceId);
  if (state?.unsubscribedAt) return { ok: false, reason: "unsubscribed" };
  if ((state?.bounces ?? 0) >= MAX_BOUNCES) return { ok: false, reason: "failed", error: "This address refused the last emails." };
  const times = state?.loginHelp?.[attempt.gstin] ?? [];
  if (times.length >= LOGIN_HELP_MAX_PER_GSTIN || now - last(times) < LOGIN_HELP_REPEAT) return { ok: false, reason: "already_sent" };
  const user = await directory().get(workspaceId);
  if (!user) return { ok: false, reason: "no_email" };
  const help = { gstin: attempt.gstin, issues: loginIssuesOf(attempt), portal: attempt.portal };
  // Counted in the daily limit, but never held back by it: the person is stuck right now.
  const result = await sendCampaign(workspaceId, "api_login_help", { user, force: true, settings, now, help });
  logger.info({ workspaceId, gstin: attempt.gstin, reason: help.issues, result: result.ok ? "sent" : result.reason }, "API login help email");
  return result;
}

/** A test send to an admin: not counted, not tracked, never marks anyone as sent. */
export async function sendTestEmail(campaign: NurtureCampaignId, to: { email: string; name: string | null }): Promise<{ subject: string }> {
  if (!nurtureMailer().configured()) throw new Error("SMTP_PASSWORD is not set, so emails cannot be sent yet.");
  const token = signLink({ w: "test", s: "test", c: "test" });
  const { rendered, logo } = await compose(campaign, to, token, false, true, sample(campaign));
  const subject = `[Test] ${rendered.subject}`;
  // Same unsubscribe headers as a real send, so the test shows what the inbox will show; a test token unsubscribes nobody.
  const headers = { "List-Unsubscribe": `<${linkBase()}/u/${token}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
  try {
    await deliver({ to: to.email, subject, html: rendered.html, text: rendered.text, inlineLogo: logo, headers });
  } finally {
    nurtureMailer().close?.();
  }
  return { subject };
}

/* ---------- The schedule ---------- */

const istParts = (now: number) => {
  const ist = new Date(now + 5.5 * HOUR);
  return { hour: ist.getUTCHours(), minute: ist.getUTCMinutes() };
};

export type Candidate = { workspaceId: string; campaign: NurtureCampaignId; user: DirectoryUser; createdAt: number };

/** Everyone who should get an email now, most urgent first (about the plan, then the newest accounts). */
export async function findCandidates(now: number, settings: EmailSettings): Promise<Candidate[]> {
  const [users, states, suspended] = await Promise.all([directory().list(), listDocs<EmailState>(STATE), suspendedAccounts().catch(() => ({}))]);
  const stateOf = new Map(states.map((state) => [state.workspaceId, state]));
  const people = users.filter((user) => user.email && user.emailVerified && !user.disabled && !(user.uid in suspended) && !stateOf.get(user.uid)?.unsubscribedAt);
  const out: Candidate[] = [];
  // A few accounts at a time: a full pass is one read per account.
  for (let i = 0; i < people.length; i += 10) {
    const batch = people.slice(i, i + 10);
    const workspaces = await Promise.all(batch.map((user) => peekWorkspace(user.uid).catch(() => null)));
    batch.forEach((user, index) => {
      const workspace = workspaces[index];
      if (!workspace || workspace.deletionRequest) return;
      const signals = signalsOf(workspace, now);
      const campaign = nextCampaign(signals, stateOf.get(user.uid) ?? null, now, settings.campaigns);
      if (campaign) out.push({ workspaceId: user.uid, campaign, user, createdAt: signals.createdAt });
    });
  }
  const rank = (c: Candidate) => (NURTURE_CAMPAIGNS[c.campaign].target === "subscription" ? 0 : c.campaign === "welcome" ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || b.createdAt - a.createdAt);
}

/**
 * One schedule run (every 15 minutes, 9:00–10:45 IST). Spreads what is left of today's cap
 * over the runs that remain, so the emails go out across the two hours, not all at 9:00.
 */
/** Pause between two emails of a scheduled run (NURTURE_SEND_GAP_MS, default 4 s). */
const sendGapMs = () => {
  const ms = Number(process.env["NURTURE_SEND_GAP_MS"] ?? 4_000);
  return Number.isFinite(ms) && ms >= 0 ? ms : 4_000;
};

export async function runNurtureBatch(now = Date.now()) {
  const settings = await emailSettings();
  if (!settings.enabled) return { skipped: "disabled" as const, sent: 0 };
  if (!nurtureMailer().configured()) return { skipped: "not_configured" as const, sent: 0 };
  const { hour, minute } = istParts(now);
  if (hour < WINDOW.start || hour >= WINDOW.end) return { skipped: "outside_window" as const, sent: 0 };
  const remaining = settings.dailyCap - (await sentToday(now));
  if (remaining <= 0) return { skipped: "cap_reached" as const, sent: 0 };
  const runsLeft = Math.max(1, Math.ceil((WINDOW.end * 60 - (hour * 60 + minute)) / 15));
  const budget = Math.ceil(remaining / runsLeft);

  const candidates = await findCandidates(now, settings);
  let sent = 0;
  let failedInARow = 0;
  let tried = 0;
  const outcomes: Record<string, number> = {};
  try {
    for (const candidate of candidates) {
      if (sent >= budget) break;
      // Hostinger drops the connection when emails go out back to back; a short pause between sends avoids it.
      if (tried++ > 0) await new Promise((resolve) => setTimeout(resolve, sendGapMs()));
      const result = await sendCampaign(candidate.workspaceId, candidate.campaign, { user: candidate.user, settings, now });
      const key = result.ok ? `sent:${candidate.campaign}` : result.reason;
      outcomes[key] = (outcomes[key] ?? 0) + 1;
      if (result.ok) sent++;
      else if (result.reason === "cap" || result.reason === "not_configured") break;
      // A refused send is retried by a later run; after three in a row the mailbox is struggling, so stop for now.
      failedInARow = result.ok ? 0 : result.reason === "failed" ? failedInARow + 1 : failedInARow;
      if (failedInARow >= 3) break;
    }
  } finally {
    // The run's one pooled connection: closed, so nothing stays open after the function returns.
    nurtureMailer().close?.();
  }
  logger.info({ budget, candidates: candidates.length, sent, outcomes }, "Onboarding emails");
  return { skipped: null, sent, budget, candidates: candidates.length, outcomes };
}

/* ---------- Opens, clicks, unsubscribes (public routes) ---------- */

export async function recordEvent(kind: "open" | "click", data: LinkData, extra: Record<string, unknown> = {}) {
  if (data.c === "test") return;
  await appendLog("email_events", { at: new Date().toISOString(), kind, sendId: data.s, workspaceId: data.w, campaign: data.c, ...extra }).catch(() => undefined);
}

export async function setSubscribed(data: LinkData, subscribed: boolean, via: string) {
  if (data.c === "test" || data.w === "preview" || data.w === "test") return;
  const at = new Date().toISOString();
  const changed = await withDoc<EmailState, boolean>(STATE, data.w, (current) => {
    const state = current ?? fresh(data.w, null);
    if (subscribed === !state.unsubscribedAt) return { next: current, result: false };
    return { next: subscribed ? { ...state, unsubscribedAt: null, unsubscribedVia: null } : { ...state, unsubscribedAt: at, unsubscribedVia: via }, result: true };
  });
  if (changed) await appendLog("email_events", { at, kind: subscribed ? "resubscribe" : "unsubscribe", sendId: data.s, workspaceId: data.w, campaign: data.c, via }).catch(() => undefined);
}

/* ---------- Admin panel report ---------- */

export type SendRow = {
  sendId: string;
  at: string;
  day: string;
  workspaceId: string;
  campaign: NurtureCampaignId;
  subject: string;
  email: string | null;
  name: string | null;
  status: "sent" | "failed";
  error: string | null;
  opens: number;
  firstOpenAt: string | null;
  clicks: number;
  firstClickAt: string | null;
  unsubscribed: boolean;
  /** API login help: the refused GSTIN and what the login most likely got wrong. */
  gstin: string | null;
  reason: LoginIssue[] | null;
};

export type DayRow = { day: string; sent: number; opened: number; clicked: number; unsubscribed: number; failed: number };

export async function emailReport(range: { from: string; to: string }) {
  // Opens and clicks come after the send, so they are read up to now.
  const events = await queryLogs("email_events", { from: range.from, limit: 50_000 });
  const inRange = (event: LogRecord) => event.at <= range.to;
  const sends = new Map<string, SendRow>();
  for (const event of events) {
    if ((event["kind"] !== "sent" && event["kind"] !== "failed") || !inRange(event)) continue;
    const campaign = event["campaign"] as NurtureCampaignId;
    sends.set(String(event["sendId"]), {
      sendId: String(event["sendId"]),
      at: event.at,
      day: istDay(event.at),
      workspaceId: String(event["workspaceId"]),
      campaign,
      subject: String(event["subject"] ?? NURTURE_CAMPAIGNS[campaign]?.subjectLabel ?? RETIRED_CAMPAIGNS[campaign] ?? campaign),
      email: (event["email"] as string) ?? null,
      name: (event["name"] as string) ?? null,
      status: event["kind"] === "sent" ? "sent" : "failed",
      error: (event["error"] as string) ?? null,
      opens: 0,
      firstOpenAt: null,
      clicks: 0,
      firstClickAt: null,
      unsubscribed: false,
      gstin: typeof event["gstin"] === "string" ? event["gstin"] : null,
      reason: Array.isArray(event["reason"]) ? (event["reason"] as LoginIssue[]) : null,
    });
  }
  const unsubscribesByDay = new Map<string, number>();
  for (const event of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    const row = sends.get(String(event["sendId"]));
    if (event["kind"] === "open" && row) {
      row.opens++;
      row.firstOpenAt ??= event.at;
    } else if (event["kind"] === "click" && row) {
      row.clicks++;
      row.firstClickAt ??= event.at;
      // A click proves the email was opened, even when images were off.
      row.firstOpenAt ??= event.at;
    } else if (event["kind"] === "unsubscribe") {
      if (row) row.unsubscribed = true;
      if (inRange(event)) unsubscribesByDay.set(istDay(event.at), (unsubscribesByDay.get(istDay(event.at)) ?? 0) + 1);
    }
  }
  const rows = [...sends.values()].sort((a, b) => b.at.localeCompare(a.at));
  const sentRows = rows.filter((row) => row.status === "sent");

  const days = new Map<string, DayRow>();
  const dayRow = (day: string) => days.get(day) ?? days.set(day, { day, sent: 0, opened: 0, clicked: 0, unsubscribed: 0, failed: 0 }).get(day)!;
  for (let t = Date.parse(range.from); t <= Date.parse(range.to); t += DAY) dayRow(istDay(new Date(t).toISOString()));
  dayRow(istDay(range.to));
  for (const row of rows) {
    const d = dayRow(row.day);
    if (row.status === "failed") d.failed++;
    else {
      d.sent++;
      if (row.firstOpenAt) d.opened++;
      if (row.clicks) d.clicked++;
    }
  }
  for (const [day, n] of unsubscribesByDay) dayRow(day).unsubscribed += n;

  const campaigns = NURTURE_CAMPAIGN_IDS.map((id) => {
    const list = sentRows.filter((row) => row.campaign === id);
    const opened = list.filter((row) => row.firstOpenAt).length;
    const clicked = list.filter((row) => row.clicks).length;
    return {
      id,
      name: NURTURE_CAMPAIGNS[id].name,
      subject: NURTURE_CAMPAIGNS[id].subjectLabel,
      when: NURTURE_CAMPAIGNS[id].when,
      sent: list.length,
      opened,
      clicked,
      unsubscribed: list.filter((row) => row.unsubscribed).length,
      failed: rows.filter((row) => row.campaign === id && row.status === "failed").length,
      openRate: list.length ? opened / list.length : null,
      clickRate: list.length ? clicked / list.length : null,
    };
  });
  const opened = sentRows.filter((row) => row.firstOpenAt).length;
  const clicked = sentRows.filter((row) => row.clicks).length;
  const unsubscribed = [...unsubscribesByDay.values()].reduce((a, b) => a + b, 0);
  return {
    kpis: {
      sent: sentRows.length,
      opened,
      openRate: sentRows.length ? opened / sentRows.length : null,
      clicked,
      clickRate: sentRows.length ? clicked / sentRows.length : null,
      unsubscribed,
      failed: rows.length - sentRows.length,
    },
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    campaigns,
    rows,
  };
}

/* ---------- What each email led to ---------- */

/** The action each email asks for. "Reached" means the person did it after getting the email. */
export const GOALS: Record<NurtureCampaignId, string> = {
  welcome: "Used E-Way Easy again",
  api_setup: "Verified the API login",
  api_login_help: "Verified the API login of that GSTIN",
  first_invoice: "Made an invoice",
  first_ewb: "Generated an e-way bill",
  trial_ending: "Took a plan",
  trial_ended: "Took a plan",
  plan_limit: "Took a plan",
  plan_ending: "Paid for a plan again",
  plan_ended: "Paid for a plan again",
  payment_problem: "The payment went through",
};

export function reachedGoal(campaign: NurtureCampaignId, workspace: Workspace, sentAt: number, gstin?: string | null): boolean {
  const after = (iso: string | null | undefined) => Boolean(iso) && Date.parse(iso!) > sentAt;
  switch (campaign) {
    case "welcome":
      return after(workspace.counts?.lastActivityAt);
    case "api_setup":
      return after(firstVerifiedAtOf(workspace));
    case "api_login_help": {
      // The refused GSTIN's login was accepted after the email (saved verified, or a check passed).
      const login = gstin ? workspace.ewbCredentials?.[gstin] : undefined;
      if (login?.status === "verified" && after(login.verifiedAt)) return true;
      return (workspace.loginAttempts ?? []).some((attempt) => attempt.gstin === gstin && attempt.outcome === "valid" && after(attempt.at));
    }
    case "first_invoice":
      return after(workspace.counts?.lastInvoiceAt);
    case "first_ewb":
      return after(workspace.counts?.lastEwbAt);
    case "trial_ending":
    case "trial_ended":
    case "plan_limit":
    case "plan_ending":
    case "plan_ended":
    case "payment_problem":
      return Object.values(workspace.purchases ?? {}).some((purchase) => isRevenuePurchase(purchase) && after(purchase.paidAt));
  }
}

/** For each email sent in the range: how many people then did what it asked (one read per person). */
export async function emailResults(range: { from: string; to: string }) {
  const sent = (await emailReport(range)).rows.filter((row) => row.status === "sent");
  const all = [...new Set(sent.map((row) => row.workspaceId))];
  const ids = all.slice(0, 1500);
  const workspaces = new Map<string, Workspace | null>();
  for (let i = 0; i < ids.length; i += 10) {
    const batch = ids.slice(i, i + 10);
    const found = await Promise.all(batch.map((id) => peekWorkspace(id).catch(() => null)));
    batch.forEach((id, index) => workspaces.set(id, found[index] ?? null));
  }
  const campaigns = NURTURE_CAMPAIGN_IDS.map((id) => {
    const list = sent.filter((row) => row.campaign === id && workspaces.get(row.workspaceId));
    const reached = list.filter((row) => reachedGoal(id, workspaces.get(row.workspaceId)!, Date.parse(row.at), row.gstin));
    return {
      id,
      name: NURTURE_CAMPAIGNS[id].name,
      subject: NURTURE_CAMPAIGNS[id].subjectLabel,
      goal: GOALS[id],
      sent: list.length,
      reached: reached.length,
      rate: list.length ? reached.length / list.length : null,
      reachedAfterClick: reached.filter((row) => row.clicks > 0).length,
    };
  });
  return { campaigns, people: ids.length, capped: all.length > ids.length };
}

export async function unsubscribedList(): Promise<EmailState[]> {
  return (await listDocs<EmailState>(STATE)).filter((state) => state.unsubscribedAt).sort((a, b) => String(b.unsubscribedAt).localeCompare(String(a.unsubscribedAt)));
}
