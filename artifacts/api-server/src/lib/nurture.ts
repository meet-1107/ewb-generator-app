/**
 * Onboarding ("nurture") emails from the founder's mailbox (docs/EMAIL.md).
 *
 * - Welcome: right after sign-up (the emailWelcome function, on the account's first write).
 * - API login help: right after the portal refuses an API login (emailAccountEvents sees the refused
 *   attempt in the account), at most once a day and 3 times per GSTIN, never once that login works.
 * - The rest: by a schedule between 9 and 11 AM IST (emailNurture, every 15 minutes),
 *   each person getting the next email that fits what they have done so far.
 * - At most `dailyCap` emails a day (welcomes count, but are never held back).
 * - Nothing goes out until an admin turns sending on and approves each email (settings below).
 * - Unsubscribe stops every onboarding email; codes, password resets and receipts are not affected.
 *
 * State lives in three small shared documents: settings/email-nurture, email_state/<account>
 * (what each person got, and whether they unsubscribed) and email_quota/<IST day>. Every send,
 * open, click and unsubscribe is also appended to the email_events log for the admin panel.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { directory, type DirectoryUser } from "./admin-directory";
import { logger } from "./logger";
import { apiLoginOf, firstVerifiedAtOf, isRevenuePurchase, istDay } from "./metrics";
import { creditPricePaise } from "./payments";
import { appendLog, listDocs, peekWorkspace, queryLogs, readDoc, withDoc, type LogRecord, type Workspace } from "./store";
import { isSuspended, suspendedAccounts } from "./suspensions";
import { creditCosts } from "./wallet";
import { welcomeCredits } from "./welcome";
import { loginIssuesOf, type LoginAttempt, type LoginIssue } from "./login-checks";
import { deliver, isConnectionError, isRecipientRejection, LOGO_CID, LOGO_URL, logoBytes, nurtureMailer } from "./smtp-mailer";
import { firstNameFrom, NURTURE_CAMPAIGN_IDS, NURTURE_CAMPAIGNS, renderNurtureEmail, type NurtureCampaignId, type NurtureVars, type OpenTarget, type RenderedEmail } from "./nurture-templates";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Send window, IST hours [start, end). The schedule runs every 15 minutes inside it. */
export const WINDOW = { start: 9, end: 11 } as const;
/** "Low" means fewer credits than this many e-way bills need. */
export const LOW_CREDIT_BILLS = 3;
/** A paid customer gets the low-credits email at most this often while the balance stays low. */
const LOW_CREDITS_REPEAT_DAYS = 7;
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

export type Signals = {
  createdAt: number;
  apiLogin: ReturnType<typeof apiLoginOf>;
  invoices: number | null;
  ewbs: number | null;
  lastInvoiceAt: number | null;
  balance: number;
  paid: boolean;
  /** On a subscription plan (lib/account-plan.ts): no emails about credits. */
  onPlan?: boolean;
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
    balance: workspace.wallet?.balance ?? 0,
    paid: Object.values(workspace.purchases ?? {}).some(isRevenuePurchase),
    onPlan: Boolean(workspace.plan),
  };
}

export const lowBalance = (balance: number) => balance < creditCosts.generate * LOW_CREDIT_BILLS;

/**
 * The email this person should get now, or null. `enabled` leaves out emails that are not approved.
 * Order: low credits (paying customers) first, then the onboarding steps in order.
 */
export function nextCampaign(s: Signals, state: EmailState | null, now: number, enabled: Record<NurtureCampaignId, boolean>): NurtureCampaignId | null {
  if (state?.unsubscribedAt || (state?.bounces ?? 0) >= MAX_BOUNCES) return null;
  const sent = state?.sent ?? {};
  const age = now - s.createdAt;
  const sinceLast = state?.lastSentAt ? now - Date.parse(state.lastSentAt) : Infinity;
  const gap = state?.lastCampaign === "welcome" ? GAP_AFTER_WELCOME : GAP;
  const low = !s.onPlan && lowBalance(s.balance);

  const wants: [NurtureCampaignId, boolean][] = [
    // Paying customers about to run out: not held back by the gap, at most weekly.
    ["low_credits", s.paid && low && now - last(sent.low_credits) >= LOW_CREDITS_REPEAT_DAYS * DAY],
    ["welcome", !sent.welcome?.length && age <= WELCOME_FALLBACK_AGE],
    ["api_setup", !sent.api_setup?.length && s.apiLogin !== "verified" && age >= DAY],
    ["first_invoice", !sent.first_invoice?.length && s.invoices === 0 && age >= 3 * DAY],
    ["first_ewb", !sent.first_ewb?.length && (s.invoices ?? 0) > 0 && s.ewbs === 0 && s.lastInvoiceAt !== null && now - s.lastInvoiceAt >= DAY],
    ["add_credits", !sent.add_credits?.length && !s.paid && s.apiLogin === "verified" && low && age >= 7 * DAY],
  ];
  for (const [id, wanted] of wants) {
    if (!wanted || !enabled[id]) continue;
    if (id !== "low_credits" && sinceLast < gap) return null;
    return id;
  }
  return null;
}

/* ---------- Signed links ---------- */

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
    if (typeof data.w !== "string" || typeof data.s !== "string" || (data.c !== "test" && !NURTURE_CAMPAIGN_IDS.includes(data.c))) return null;
    return data;
  } catch {
    return null;
  }
}

const linkBase = () => (process.env["EMAIL_LINK_BASE"]?.trim() || "https://ewb---generator.web.app/api/email").replace(/\/+$/, "");

export const CLICK_TARGETS = ["home", "wallet", "invoice", "ewaybill", "api-setup", "guide", "video", "website", "whatsapp"] as const;
export type ClickTarget = (typeof CLICK_TARGETS)[number];

/** Where a tracked link goes. Only these destinations exist, so the redirect cannot be abused. */
export function destination(to: string, campaign: string): string {
  const src = `email_${campaign}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  const utm = `utm_source=email&utm_medium=onboarding&utm_campaign=${encodeURIComponent(campaign)}`;
  switch (to) {
    case "home":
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

export const ewbPriceRupees = () => Math.round((creditCosts.generate * creditPricePaise) / 100);

/** api_login_help: which GSTIN was refused and why; the free credits line is left out when they cannot be had. */
export type LoginHelpDetails = { gstin: string; issues: LoginIssue[]; welcomeCredits?: number };

async function compose(campaign: NurtureCampaignId, user: { name: string | null; email: string }, credits: number | null, token: string, track: boolean, inline: boolean, help?: LoginHelpDetails, pays: NurtureVars["pays"] = "credits") {
  const logo = inline ? await logoBytes() : null;
  const vars: NurtureVars = {
    firstName: firstNameFrom(user.name),
    email: user.email,
    credits,
    ...links(token, NURTURE_CAMPAIGNS[campaign].target, track),
    logoSrc: logo ? `cid:${LOGO_CID}` : LOGO_URL,
    ewbPriceRupees: ewbPriceRupees(),
    ewbCostCredits: creditCosts.generate,
    pays,
    // The free trial has e-way bills of its own: no credits to promise.
    welcomeCredits: pays === "credits" ? help?.welcomeCredits ?? welcomeCredits() : 0,
    ...(help ? { gstin: help.gstin, loginIssues: help.issues } : {}),
  };
  return { rendered: renderNurtureEmail(campaign, vars), logo };
}

/** What previews and test sends of the API login help email show: an example GSTIN and a common mistake. */
const SAMPLE_LOGIN_HELP: LoginHelpDetails = { gstin: "27ABCDE1234F1Z5", issues: ["username_no_api"] };
const sampleHelp = (campaign: NurtureCampaignId) => (campaign === "api_login_help" ? SAMPLE_LOGIN_HELP : undefined);

/** A sample for the admin panel's preview (no tracking, logo from the website). */
export async function previewEmail(campaign: NurtureCampaignId, user: { name: string | null; email: string }): Promise<RenderedEmail> {
  const credits = campaign === "add_credits" ? 2 : campaign === "low_credits" ? 4 : null;
  return (await compose(campaign, user, credits, signLink({ w: "preview", s: "preview", c: "test" }), false, false, sampleHelp(campaign))).rendered;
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
 * Sends one onboarding email to one account, at most once per campaign (low credits: weekly;
 * API login help: once a day and 3 times per GSTIN, with `help` naming the GSTIN).
 * The send is claimed in email_state before it goes out, so a retried trigger or an
 * overlapping schedule run cannot send it twice; a refused send gives the claim back.
 */
export async function sendCampaign(workspaceId: string, campaign: NurtureCampaignId, opts: { user: DirectoryUser; credits: number | null; force?: boolean; settings: EmailSettings; now?: number; help?: LoginHelpDetails & { portal?: string } }): Promise<SendResult> {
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
    const repeatable = campaign === "low_credits" && now - last(list) >= LOW_CREDITS_REPEAT_DAYS * DAY;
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
      for (const id of NURTURE_CAMPAIGN_IDS) {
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
  const help = helpGstin && opts.help ? { gstin: helpGstin, issues: opts.help.issues, welcomeCredits: opts.help.welcomeCredits } : undefined;
  // Which GSTIN and what went wrong, for the admin panel (never the username or password).
  const about = help ? { gstin: help.gstin, reason: help.issues, ...(opts.help?.portal ? { portal: opts.help.portal.slice(0, 120) } : {}) } : {};
  // An Android account without a plan yet may be a new one about to get it: nothing is said about the price.
  const account = await peekWorkspace(workspaceId).catch(() => null);
  const pays = account?.plan ? "plan" : account && account.signupClient !== "web" && campaign === "welcome" ? null : "credits";
  const { rendered, logo } = await compose(campaign, { name: opts.user.name, email }, opts.credits, token, true, true, help, pays);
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
  const result = await sendCampaign(workspaceId, "welcome", { user, credits: null, force: true, settings });
  logger.info({ workspaceId, result: result.ok ? "sent" : result.reason }, "Welcome email");
  return result;
}

/** Hours (IST) when a low-credits email may go out the moment the balance drops; outside them the 9 AM run sends it. */
export const LOW_CREDITS_HOURS = { start: 8, end: 21 } as const;

/** The wallet balance inside a stored account document (its "data" field is the JSON of the account). */
export function balanceInDoc(data: unknown): number | null {
  if (typeof data !== "string") return null;
  try {
    const balance = (JSON.parse(data) as { wallet?: { balance?: unknown } }).wallet?.balance;
    return typeof balance === "number" ? balance : null;
  } catch {
    return null;
  }
}

/**
 * Called on every change to an account (functions.ts: emailAccountEvents). When a paying customer's
 * balance drops under the low-credits line, the email goes out right away (daytime only), at most weekly.
 */
export async function onBalanceChange(workspaceId: string, before: number | null, after: number | null, now = Date.now()): Promise<SendResult | null> {
  if (before === null || after === null || lowBalance(before) || !lowBalance(after)) return null;
  const { hour } = istParts(now);
  if (hour < LOW_CREDITS_HOURS.start || hour >= LOW_CREDITS_HOURS.end) return null;
  const settings = await emailSettings();
  if (!settings.enabled || !settings.campaigns.low_credits) return null;
  if (await isSuspended(workspaceId).catch(() => false)) return null;
  const [user, workspace, state] = await Promise.all([directory().get(workspaceId), peekWorkspace(workspaceId), readEmailState(workspaceId)]);
  if (!user || !workspace || workspace.deletionRequest) return null;
  const signals = signalsOf(workspace, now);
  const onlyLow = Object.fromEntries(NURTURE_CAMPAIGN_IDS.map((id) => [id, id === "low_credits"])) as Record<NurtureCampaignId, boolean>;
  if (nextCampaign(signals, state, now, onlyLow) !== "low_credits") return null;
  // Counted in the daily limit, but never held back by it: a paying customer is about to be stuck.
  const result = await sendCampaign(workspaceId, "low_credits", { user, credits: signals.balance, force: true, settings, now });
  logger.info({ workspaceId, result: result.ok ? "sent" : result.reason }, "Low-credits email");
  return result;
}

/**
 * Login-check outcomes that mean the login cannot work: the portal refused it, or (blocked_input) the
 * username can never be an API user, so it was not even sent (routes/ewb.ts, lib/login-checks.ts).
 */
const REFUSED_OUTCOMES = new Set(["refused", "refused_again_skipped", "blocked_input"]);

type AccountCore = Pick<Workspace, "ewbCredentials" | "loginAttempts" | "welcomeGstin" | "deletionRequest" | "plan"> & { wallet?: { ledger?: { kind?: string }[] } };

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

/** Free credits the help email may still promise: none when the account or the GSTIN already had them. */
async function creditsStillOffered(workspaceId: string, core: AccountCore, gstin: string): Promise<number> {
  if (core.plan || core.welcomeGstin || (core.wallet?.ledger ?? []).some((entry) => entry.kind === "grant")) return 0;
  const claim = await readDoc<{ workspaceId: string }>("welcome_grants", gstin).catch(() => null);
  return claim && claim.workspaceId !== workspaceId ? 0 : welcomeCredits();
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
  const help = { gstin: attempt.gstin, issues: loginIssuesOf(attempt), welcomeCredits: await creditsStillOffered(workspaceId, after, attempt.gstin), portal: attempt.portal };
  // Counted in the daily limit, but never held back by it: the person is stuck right now.
  const result = await sendCampaign(workspaceId, "api_login_help", { user, credits: null, force: true, settings, now, help });
  logger.info({ workspaceId, gstin: attempt.gstin, reason: help.issues, result: result.ok ? "sent" : result.reason }, "API login help email");
  return result;
}

/** A test send to an admin: not counted, not tracked, never marks anyone as sent. */
export async function sendTestEmail(campaign: NurtureCampaignId, to: { email: string; name: string | null }): Promise<{ subject: string }> {
  if (!nurtureMailer().configured()) throw new Error("SMTP_PASSWORD is not set, so emails cannot be sent yet.");
  const credits = campaign === "add_credits" ? 2 : campaign === "low_credits" ? 4 : null;
  const token = signLink({ w: "test", s: "test", c: "test" });
  const { rendered, logo } = await compose(campaign, to, credits, token, false, true, sampleHelp(campaign));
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

export type Candidate = { workspaceId: string; campaign: NurtureCampaignId; user: DirectoryUser; credits: number; createdAt: number };

/** Everyone who should get an email now, most urgent first (low credits, then the newest accounts). */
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
      if (campaign) out.push({ workspaceId: user.uid, campaign, user, credits: signals.balance, createdAt: signals.createdAt });
    });
  }
  const rank = (c: Candidate) => (c.campaign === "low_credits" ? 0 : c.campaign === "welcome" ? 1 : 2);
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
      const result = await sendCampaign(candidate.workspaceId, candidate.campaign, { user: candidate.user, credits: candidate.credits, settings, now });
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
      subject: String(event["subject"] ?? NURTURE_CAMPAIGNS[campaign]?.subjectLabel ?? campaign),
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
  add_credits: "Bought credits",
  low_credits: "Bought credits",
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
    case "add_credits":
    case "low_credits":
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
