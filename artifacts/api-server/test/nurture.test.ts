import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import type { DirectoryUser } from "../src/lib/admin-directory";
import type { NurtureMessage } from "../src/lib/smtp-mailer";
import type { AccountPlan } from "../src/lib/store";

process.env["DATA_DIR"] = mkdtempSync(path.join(tmpdir(), "ewb-nurture-"));
process.env["EWB_CREDENTIALS_SECRET"] = "test-secret-0123456789";
process.env["CREDIT_COSTS_JSON"] = '{"generate":5}';
process.env["WELCOME_CREDITS"] = "5";
process.env["TUTORIAL_VIDEO_URL"] = "https://youtu.be/example";
process.env["SMTP_PASSWORD"] = "test-password";
process.env["NURTURE_SEND_GAP_MS"] = "0";
process.env["SMTP_RETRY_DELAY_MS"] = "0";

const store = await import("../src/lib/store");
const nurture = await import("../src/lib/nurture");
const templates = await import("../src/lib/nurture-templates");
const smtp = await import("../src/lib/smtp-mailer");
const loginChecks = await import("../src/lib/login-checks");
const { setDirectory } = await import("../src/lib/admin-directory");

const DAY = 86_400_000;
// 09:30 IST on 11 Dec 2026: inside the send window.
const NOW = Date.UTC(2026, 11, 11, 4, 0);

const outbox: NurtureMessage[] = [];
let refuse = false;
/** Errors the next sends throw, in order (then sends work again). */
const failNext: unknown[] = [];
const mailbox = { calls: 0, resets: 0, closes: 0 };
// Shaped like nodemailer's errors: an SMTP answer has a responseCode; a dropped connection does not.
const smtpError = (message: string, code: string, responseCode?: number) => Object.assign(new Error(message), { code, ...(responseCode ? { responseCode } : {}) });
const rejected = () => smtpError("Can't send mail - all recipients were rejected: 550 5.1.1 <x@example.com>: Recipient address rejected: User unknown", "EENVELOPE", 550);
const tlsDrop = () => smtpError("Client network socket disconnected before secure TLS connection was established", "ESOCKET");
const closed = () => smtpError("Connection closed unexpectedly", "ECONNECTION");
smtp.setLogoBytes(Buffer.from("png"));
const fakeMailer = {
  configured: () => true,
  sender: () => "Meet Akabari <meet.akabari@ewayeasy.in>",
  async send(message: NurtureMessage) {
    mailbox.calls++;
    if (failNext.length) throw failNext.shift();
    if (refuse) throw rejected();
    outbox.push(message);
    return { messageId: `m${outbox.length}` };
  },
  reset() { mailbox.resets++; },
  close() { mailbox.closes++; },
};
smtp.setNurtureMailer(fakeMailer);

const users = new Map<string, DirectoryUser>();
const person = (uid: string, name: string | null = "ramesh patel"): DirectoryUser => {
  const user = { uid, email: `${uid}@example.com`, name, emailVerified: true, disabled: false, createdAt: null, lastSignInAt: null, providers: ["password"], adminRole: null };
  users.set(uid, user);
  return user;
};
setDirectory({
  async list() { return [...users.values()]; },
  async get(uid) { return users.get(uid) ?? null; },
  async getByEmail() { return null; },
  async setDisabled() {},
  async setAdminRole() {},
});

type Shape = { ageDays: number; invoices?: number; ewbs?: number; lastInvoiceDaysAgo?: number; verified?: boolean; balance?: number; paid?: boolean; plan?: PlanShape };
/** A plan that started and ends so many days from NOW (negative: ago). */
type PlanShape = { id?: string; from: number; to: number; renews?: boolean; state?: string; ewb?: number; einvoice?: number };
const at = (days: number) => new Date(NOW + days * DAY).toISOString();
const planRecord = ({ id = "trial", from, to, renews, state, ewb = 0, einvoice = 0 }: PlanShape): AccountPlan => ({
  id, startedAt: at(from), endsAt: at(to), trial: { startedAt: at(from), endsAt: at(to), had: { parties: 0, products: 0 } },
  usage: { period: id === "trial" ? "trial" : "2026-12", ewb, einvoice, orders: 0 }, history: [],
  ...(id === "trial" ? {} : { period: "month" as const, source: "play" as const, play: { token: "t", tokenHash: "h", productId: `plan_${id}`, orderId: "o", renews: renews ?? true, state: state ?? "SUBSCRIPTION_STATE_ACTIVE", acknowledged: true, checkedAt: at(0) } }),
});
async function account(uid: string, shape: Shape) {
  person(uid);
  await store.withWorkspace(uid, (workspace) => {
    workspace.createdAt = new Date(NOW - shape.ageDays * DAY).toISOString();
    workspace.counts = { ewbs: shape.ewbs ?? 0, ewbsCancelled: 0, invoices: shape.invoices ?? 0, purchaseBills: 0, paidPayments: 0, paidPaise: 0, lastInvoiceAt: shape.lastInvoiceDaysAgo === undefined ? null : new Date(NOW - shape.lastInvoiceDaysAgo * DAY).toISOString(), lastEwbAt: null, lastActivityAt: null };
    workspace.wallet.balance = shape.balance ?? 0;
    if (shape.verified) workspace.ewbCredentials["24AAACC1206D1ZM"] = { gstin: "24AAACC1206D1ZM", username: "u", passwordEnc: "x", updatedAt: workspace.createdAt, status: "verified", verifiedAt: workspace.createdAt };
    if (shape.paid) workspace.purchases["p1"] = { id: "p1", provider: "upi", credits: 100, amountPaise: 10_000, status: "paid", createdAt: workspace.createdAt, paidAt: workspace.createdAt };
    if (shape.plan) workspace.plan = planRecord(shape.plan);
  });
}

const allOn = Object.fromEntries(templates.NURTURE_CAMPAIGN_IDS.map((id) => [id, true])) as Record<(typeof templates.NURTURE_CAMPAIGN_IDS)[number], boolean>;
const signals = (shape: Shape) => ({
  createdAt: NOW - shape.ageDays * DAY,
  apiLogin: shape.verified ? ("verified" as const) : ("none" as const),
  invoices: shape.invoices ?? 0,
  ewbs: shape.ewbs ?? 0,
  lastInvoiceAt: shape.lastInvoiceDaysAgo === undefined ? null : NOW - shape.lastInvoiceDaysAgo * DAY,
  plan: null,
});
/** The signals of an account as it is saved, plan and bought credits included. */
const savedSignals = (shape: Shape) => nurture.signalsOf({
  createdAt: at(-shape.ageDays), counts: { invoices: shape.invoices ?? 0, ewbs: shape.ewbs ?? 0, lastInvoiceAt: null }, ewbCredentials: {},
  wallet: { balance: shape.balance ?? 0, ledger: [] }, purchases: shape.paid ? { p1: { id: "p1", provider: "upi", credits: 100, amountPaise: 10_000, status: "paid", createdAt: at(-60), paidAt: at(-60) } } : {},
  ...(shape.plan ? { plan: planRecord(shape.plan) } : {}),
} as never, NOW);
const stateWith = (sent: Record<string, number[]>, extra: object = {}) => {
  const times = Object.entries(sent).flatMap(([campaign, days]) => days.map((d) => ({ campaign, at: new Date(NOW - d * DAY).toISOString() }))).sort((a, b) => a.at.localeCompare(b.at));
  return { workspaceId: "x", email: "x@example.com", sent: Object.fromEntries(Object.entries(sent).map(([c, days]) => [c, days.map((d) => new Date(NOW - d * DAY).toISOString())])), lastSentAt: times.at(-1)?.at ?? null, lastCampaign: (times.at(-1)?.campaign ?? null) as never, ...extra };
};

describe("onboarding email templates", () => {
  it("renders every email with the unsubscribe link at the top and bottom, a preheader and a text part", () => {
    for (const id of templates.NURTURE_CAMPAIGN_IDS) {
      const email = templates.renderNurtureEmail(id, {
        firstName: "Ramesh", email: "r@example.com", ctaUrl: "https://x/cta", guideUrl: "https://x/guide", videoUrl: "https://x/video",
        websiteUrl: "https://x/site", whatsappUrl: "https://x/wa", unsubscribeUrl: "https://x/unsub", logoSrc: "cid:logo@ewayeasy.in", pixelUrl: "https://x/o.gif",
      });
      assert.equal(email.html.split('href="https://x/unsub"').length - 1, 2, `${id}: unsubscribe in header and footer`);
      assert.match(email.html, /https:\/\/x\/cta/, id);
      assert.match(email.html, /Meet Akabari/, id);
      assert.match(email.html, /\+91 92655 07206/, id);
      assert.match(email.html, /<img src="https:\/\/x\/o\.gif"/, id);
      assert.match(email.text, /Unsubscribe: https:\/\/x\/unsub/, id);
      assert.ok(email.subject.length > 10 && email.preheader.length > 10, id);
    }
  });

  it("never puts an unsafe name in the subject or body", () => {
    assert.equal(templates.firstNameFrom("meet akabari"), "Meet");
    assert.equal(templates.firstNameFrom("<script>alert(1)</script>"), "");
    assert.equal(templates.firstNameFrom("www.spam.com"), "");
    assert.equal(templates.firstNameFrom("मीत पटेल"), "मीत");
    assert.equal(templates.firstNameFrom(null), "");
  });

  it("says nothing about credits, a wallet or a recharge in any email", async () => {
    for (const id of templates.NURTURE_CAMPAIGN_IDS) {
      const email = await nurture.previewEmail(id, { name: "Ramesh", email: "r@example.com" });
      assert.doesNotMatch(`${email.subject} ${email.preheader} ${email.html} ${email.text}`, /credit|wallet|recharge/i, id);
      assert.doesNotMatch(`${email.subject} ${email.html} ${email.text}`, /undefined|null|NaN|Invalid Date/, id);
    }
  });

  it("names the plan, its last day and every plan's price", () => {
    const vars = { firstName: "Ramesh", email: "r@example.com", ctaUrl: "c", guideUrl: "g", videoUrl: null, websiteUrl: "w", whatsappUrl: "wa", unsubscribeUrl: "u", logoSrc: "l", pixelUrl: null };
    const trial = { name: "Free trial", trial: true, startedAt: "2026-12-26T06:00:00.000Z", endsAt: "2027-01-26T06:00:00.000Z" };
    const ending = templates.renderNurtureEmail("trial_ending", { ...vars, plan: trial });
    assert.equal(ending.subject, "Ramesh, आपका Free Trial 26 Jan 2027 को पूरा हो रहा है");
    assert.match(ending.preheader, /₹49 महीने से शुरू/);
    assert.match(ending.text, /आपका plan: Free trial, 26 Dec 2026 से 26 Jan 2027 तक/);
    for (const line of [/Basic: ₹49 \/ महीना \(E-Way Bill –, E-Invoice –/, /Basic\+: ₹149 \/ महीना \(E-Way Bill 20/, /Pro: ₹399 \/ महीना \(E-Way Bill 50, E-Invoice 50/, /Enterprise: ₹999/]) assert.match(ending.text, line);
    const full = templates.renderNurtureEmail("plan_limit", { ...vars, plan: { ...trial, name: "Standard", trial: false, full: { unit: "ewb", limit: 20, next: { name: "Pro", limit: 50, monthPaise: 39_900 } } } });
    assert.equal(full.subject, "Standard Plan के इस महीने के सभी 20 E-Way Bill पूरे हो गए");
    assert.match(full.text, /Pro plan में हर महीने 50 E-Way Bill मिलते हैं, ₹399 महीने में/);
    assert.match(full.text, /1 तारीख/);
    const welcome = (trialOn: boolean) => templates.renderNurtureEmail("welcome", { ...vars, trial: trialOn }).text;
    assert.match(welcome(true), /1 महीने का free trial चालू है: 20 GST Invoices, 5 E-Way Bills और 5 E-Invoices/);
    assert.doesNotMatch(welcome(false), /trial|₹/);
  });

  it("shows the API username format and that the app verifies the login", () => {
    const email = templates.renderNurtureEmail("api_setup", { firstName: "", email: "r@example.com", ctaUrl: "c", guideUrl: "g", videoUrl: null, websiteUrl: "w", whatsappUrl: "wa", unsubscribeUrl: "u", logoSrc: "l", pixelUrl: null });
    assert.match(email.text, /API Username का format \(example\): ABC@2020_API_XYZ/);
    assert.match(email.text, /बिल्कुल वैसा ही डालें/);
    assert.doesNotMatch(email.text, /सिर्फ letters/);
    assert.match(email.text, /✓ Verified/);
    assert.match(email.html, /ABC@2020_API_<\/span><span[^>]*>XYZ<\/span>/);
  });

  it("puts one business tip and the brand line in every email, and promises no setup time", () => {
    for (const id of templates.NURTURE_CAMPAIGN_IDS) {
      const email = templates.renderNurtureEmail(id, { firstName: "Ramesh", email: "r@example.com", ctaUrl: "c", guideUrl: "g", videoUrl: null, websiteUrl: "w", whatsappUrl: "wa", unsubscribeUrl: "u", logoSrc: "l", pixelUrl: null });
      assert.equal((email.text.match(/^💡 /gm) ?? []).length, 1, `${id}: one tip`);
      assert.match(email.text, /E-Way Easy – GST Invoice & E-Way Bill Made Simple\. Website: ewayeasy\.in/, id);
      assert.doesNotMatch(`${email.subject} ${email.text}`, /\d+ मिनट/, `${id}: no minutes promised`);
    }
  });
});

describe("who gets which email", () => {
  it("follows the onboarding steps in order, one at a time", () => {
    assert.equal(nurture.nextCampaign(signals({ ageDays: 0 }), null, NOW, allOn), "welcome");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 0.5 }), stateWith({ welcome: [0.5] }), NOW, allOn), null, "API setup waits a day");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 1 }), stateWith({ welcome: [1] }), NOW, allOn), "api_setup");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 3 }), stateWith({ welcome: [3], api_setup: [1] }), NOW, allOn), null, "two days between emails");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 4 }), stateWith({ welcome: [4], api_setup: [2] }), NOW, allOn), "first_invoice");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 9, invoices: 2, lastInvoiceDaysAgo: 2 }), stateWith({ first_invoice: [5] }), NOW, allOn), "api_setup");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 9, invoices: 2, lastInvoiceDaysAgo: 2, verified: true }), stateWith({ first_invoice: [5] }), NOW, allOn), "first_ewb");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 9, invoices: 2, ewbs: 1, verified: true }), stateWith({ first_ewb: [3] }), NOW, allOn), null, "nothing left to say");
  });

  it("existing accounts start at the step that fits them, with no welcome", () => {
    assert.equal(nurture.nextCampaign(signals({ ageDays: 60 }), null, NOW, allOn), "api_setup");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 60, verified: true }), null, NOW, allOn), "first_invoice");
  });

  it("tells about the end of the free trial 5 days before it, and once after it", () => {
    const next = (plan: PlanShape, sent: Record<string, number[]> = {}, extra: Partial<Shape> = {}) => nurture.nextCampaign(savedSignals({ ageDays: 40, invoices: 3, ewbs: 1, plan, ...extra }), stateWith(sent), NOW, allOn);
    assert.equal(next({ from: -20, to: 10 }, { api_setup: [10] }), null);
    assert.equal(next({ from: -26, to: 5 }, { api_setup: [3] }), "trial_ending");
    assert.equal(next({ from: -26, to: 5 }, { api_setup: [0.5] }), null, "not on the day of another email");
    assert.equal(next({ from: -27, to: 4 }, { trial_ending: [1], api_setup: [9] }), null);
    assert.equal(next({ from: -31, to: -0.2 }, { trial_ending: [5] }), "trial_ended");
    assert.equal(next({ from: -40, to: -10 }, { trial_ended: [9] }), null, "said once; no email asks to make a bill after the trial");
    assert.equal(next({ from: -100, to: -70 }), null, "too long ago");
    // Credits bought before plans still pay for bills: told when they are used up.
    assert.equal(next({ from: -31, to: -1 }, { api_setup: [9] }, { paid: true, balance: 40 }), null);
    assert.equal(next({ from: -31, to: -1 }, { api_setup: [9] }, { paid: true, balance: 4 }), "trial_ended");
  });

  it("tells about a paid plan: limit used up, ending without renewal, over, payment failed", () => {
    const next = (plan: PlanShape, sent: Record<string, number[]> = {}, enabled = allOn) => nurture.nextCampaign(savedSignals({ ageDays: 90, invoices: 50, ewbs: 40, plan: { id: "standard", ...plan } }), stateWith({ api_setup: [0.1], ...sent }), NOW, enabled);
    assert.equal(next({ from: -20, to: 10, ewb: 19 }), null);
    assert.equal(next({ from: -20, to: 10, ewb: 20 }), "plan_limit", "not held back by another email");
    assert.equal(next({ from: -40, to: 10, ewb: 20 }, { plan_limit: [9] }), null, "said this month (it is 11 December)");
    assert.equal(next({ from: -40, to: 10, ewb: 20 }, { plan_limit: [12] }), "plan_limit", "that was November");
    assert.equal(next({ from: -20, to: 2 }, { api_setup: [9] }), null, "renews by itself");
    assert.equal(next({ from: -28, to: 2, renews: false }, { api_setup: [9] }), "plan_ending");
    assert.equal(next({ from: -28, to: 2, renews: false }, { plan_ending: [1], api_setup: [9] }), null);
    assert.equal(next({ from: -31, to: -1, renews: false }, { plan_ending: [4], api_setup: [9] }), "plan_ended");
    assert.equal(next({ from: -31, to: -2, renews: false }, { plan_ended: [1], api_setup: [9] }), null);
    assert.equal(next({ from: -31, to: 1, state: "SUBSCRIPTION_STATE_IN_GRACE_PERIOD" }), "payment_problem");
    assert.equal(next({ from: -31, to: -1, state: "SUBSCRIPTION_STATE_ON_HOLD" }, { payment_problem: [2] }), null);
    assert.equal(next({ from: -31, to: -1, renews: false }, { api_setup: [9] }, { ...allOn, plan_ended: false }), null, "not approved");
    // Basic has no e-way bills: nothing about the portal login or a first e-way bill.
    assert.equal(nurture.nextCampaign(savedSignals({ ageDays: 9, invoices: 2, plan: { id: "basic", from: -5, to: 25 } }), null, NOW, allOn), null);
  });

  it("skips emails that are not approved, and everyone who unsubscribed", () => {
    assert.equal(nurture.nextCampaign(signals({ ageDays: 60 }), null, NOW, { ...allOn, api_setup: false }), "first_invoice");
    assert.equal(nurture.nextCampaign(signals({ ageDays: 60 }), stateWith({}, { unsubscribedAt: new Date(NOW).toISOString() }), NOW, allOn), null);
  });
});

describe("signed links", () => {
  it("accepts its own tokens and refuses changed ones", () => {
    const token = nurture.signLink({ w: "ws1", s: "send1", c: "welcome" });
    assert.deepEqual(nurture.readLink(token), { w: "ws1", s: "send1", c: "welcome" });
    assert.deepEqual(nurture.readLink(`${token}.gif`), { w: "ws1", s: "send1", c: "welcome" });
    const [body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ w: "ws2", s: "send1", c: "welcome" })).toString("base64url");
    assert.equal(nurture.readLink(`${forged}.${sig}`), null);
    assert.equal(nurture.readLink(`${body}.AAAA`), null);
    assert.equal(nurture.readLink("nonsense"), null);
    // Emails about credits are not sent any more, but unsubscribing from an old one still works.
    assert.equal(nurture.readLink(nurture.signLink({ w: "ws1", s: "send1", c: "low_credits" as never }))?.w, "ws1");
    assert.equal(nurture.readLink(nurture.signLink({ w: "ws1", s: "send1", c: "made_up" as never })), null);
  });

  it("redirects only to fixed destinations", () => {
    assert.match(nurture.destination("wallet", "low_credits"), /^https:\/\/ewayeasy\.in\/open\/wallet\?src=email_low_credits&utm_source=email/);
    assert.match(nurture.destination("subscription", "trial_ended"), /^https:\/\/ewayeasy\.in\/open\/subscription\?src=email_trial_ended&utm_source=email/);
    assert.match(nurture.destination("website", "welcome"), /^https:\/\/ewayeasy\.in\/login\?src=email_welcome/);
    assert.equal(nurture.destination("video", "api_setup"), "https://youtu.be/example");
    assert.match(nurture.destination("whatsapp", "welcome"), /^https:\/\/wa\.me\/919265507206\?text=/);
    assert.equal(nurture.destination("https://evil.example", "welcome"), "https://ewayeasy.in");
  });
});

describe("sending", () => {
  let server: Server;
  let base = "";
  before(async () => {
    const { default: app } = await import("../src/app");
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/api/email`;
  });
  after(() => server.close());

  it("sends nothing until sending is on and the email is approved", async () => {
    await account("new-1", { ageDays: 0 });
    assert.deepEqual(await nurture.sendWelcome("new-1"), { ok: false, reason: "disabled" });
    await nurture.updateEmailSettings({ enabled: true, campaigns: { welcome: false } }, "admin@example.com");
    assert.deepEqual(await nurture.sendWelcome("new-1"), { ok: false, reason: "disabled" });
    assert.equal(outbox.length, 0);
  });

  it("sends the welcome once, with the one-click unsubscribe header and the inline logo", async () => {
    await nurture.updateEmailSettings({ enabled: true, dailyCap: 50, campaigns: allOn }, "admin@example.com");
    const first = await nurture.sendWelcome("new-1");
    assert.equal(first.ok, true);
    assert.deepEqual(await nurture.sendWelcome("new-1"), { ok: false, reason: "already_sent" });
    assert.equal(outbox.length, 1);
    const message = outbox[0]!;
    assert.equal(message.to, "new-1@example.com");
    assert.equal(message.subject, "Ramesh, Welcome to E-Way Easy! 🎉");
    assert.match(message.headers["List-Unsubscribe"]!, /^<https:\/\/ewb---generator\.web\.app\/api\/email\/u\/.+>$/);
    assert.equal(message.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.ok(message.inlineLogo);
    assert.match(message.html, /src="cid:logo@ewayeasy\.in"/);
  });

  it("tracks opens and clicks, and unsubscribes with one tap, after which nothing is sent", async () => {
    const message = outbox[0]!;
    const token = /\/api\/email\/u\/([^>"]+)/.exec(message.headers["List-Unsubscribe"]!)![1]!;

    const pixel = await fetch(`${base}/o/${token}.gif`);
    assert.equal(pixel.status, 200);
    assert.equal(pixel.headers.get("content-type"), "image/gif");

    const click = await fetch(`${base}/c/${token}?to=home`, { redirect: "manual" });
    assert.equal(click.status, 302);
    assert.match(click.headers.get("location")!, /^https:\/\/ewayeasy\.in\/open\/home\?src=email_welcome/);
    const odd = await fetch(`${base}/c/${token}?to=https://evil.example`, { redirect: "manual" });
    assert.equal(odd.headers.get("location"), "https://ewayeasy.in/");

    // The link opens one dialog with one button; it unsubscribes nobody by itself.
    const dialog = await fetch(`${base}/u/${token}`);
    const html = await dialog.text();
    assert.equal(dialog.status, 200);
    assert.equal((html.match(/<form method="post"/g) ?? []).length, 1);
    assert.equal((await nurture.readEmailState("new-1"))?.unsubscribedAt ?? null, null);

    const done = await fetch(`${base}/u/${token}`, { method: "POST" });
    assert.equal(done.status, 200);
    assert.match(await done.text(), /Emails बंद कर दिए गए/);
    assert.ok((await nurture.readEmailState("new-1"))?.unsubscribedAt);

    // Nothing more goes to this person: not by the schedule, not directly.
    await store.withWorkspace("new-1", (workspace) => { workspace.createdAt = new Date(NOW - 2 * DAY).toISOString(); });
    const settings = await nurture.emailSettings();
    assert.equal((await nurture.findCandidates(NOW, settings)).some((c) => c.workspaceId === "new-1"), false);
    assert.deepEqual(await nurture.sendCampaign("new-1", "api_setup", { user: users.get("new-1")!, settings }), { ok: false, reason: "unsubscribed" });

    const report = await nurture.emailReport({ from: new Date(Date.now() - DAY).toISOString(), to: new Date(Date.now() + DAY).toISOString() });
    const row = report.rows.find((r) => r.workspaceId === "new-1")!;
    assert.equal(row.opens, 1);
    assert.equal(row.clicks, 1);
    assert.equal(row.unsubscribed, true);
    assert.equal(report.kpis.unsubscribed, 1);
    assert.equal(report.campaigns.find((c) => c.id === "welcome")!.opened, 1);

    // Subscribing again works from the confirmation page.
    const again = await fetch(`${base}/r/${token}`, { method: "POST" });
    assert.equal(again.status, 200);
    assert.equal((await nurture.readEmailState("new-1"))?.unsubscribedAt, null);
  });

  it("accepts the mail app's one-click unsubscribe (RFC 8058)", async () => {
    await account("new-2", { ageDays: 0 });
    assert.equal((await nurture.sendWelcome("new-2")).ok, true);
    const token = /\/api\/email\/u\/([^>"]+)/.exec(outbox.at(-1)!.headers["List-Unsubscribe"]!)![1]!;
    const response = await fetch(`${base}/u/${token}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    assert.equal(response.status, 200);
    assert.equal((await nurture.readEmailState("new-2"))?.unsubscribedVia, "header");
  });

  it("a test email carries the same unsubscribe headers, and its unsubscribe changes nobody", async () => {
    const before = outbox.length;
    await nurture.sendTestEmail("api_setup", { email: "admin@example.com", name: "Meet Akabari" });
    assert.equal(outbox.length, before + 1);
    const message = outbox.at(-1)!;
    assert.match(message.subject, /^\[Test\] /);
    assert.match(message.headers["List-Unsubscribe"]!, /^<https:\/\/ewb---generator\.web\.app\/api\/email\/u\/.+>$/);
    assert.equal(message.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    const token = /\/api\/email\/u\/([^>"]+)/.exec(message.headers["List-Unsubscribe"]!)![1]!;
    const response = await fetch(`${base}/u/${token}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    assert.equal(response.status, 200);
    assert.equal(await nurture.readEmailState("test"), null);
  });

  it("gives a refused send back, so it is tried again later", async () => {
    await account("new-3", { ageDays: 0 });
    refuse = true;
    const result = await nurture.sendWelcome("new-3");
    refuse = false;
    assert.equal(result.ok, false);
    const state = await nurture.readEmailState("new-3");
    assert.equal(state?.sent.welcome, undefined);
    assert.equal(state?.bounces, 1, "the receiving server refused the address");
    assert.equal((await nurture.sendWelcome("new-3")).ok, true);
    assert.equal((await nurture.readEmailState("new-3"))?.bounces, 0);
  });

  it("the schedule keeps to the daily limit and the 9–11 window", async () => {
    for (let i = 0; i < 6; i++) await account(`old-${i}`, { ageDays: 30 + i });
    const outside = await nurture.runNurtureBatch(Date.UTC(2026, 11, 11, 7, 0)); // 12:30 IST
    assert.equal(outside.skipped, "outside_window");

    const before = outbox.length;
    const today = await nurture.sentToday(NOW);
    await nurture.updateEmailSettings({ dailyCap: today + 4 }, "admin@example.com");
    // 09:30 IST: 6 runs left today, so this run sends ceil(4 / 6) = 1.
    const run = await nurture.runNurtureBatch(NOW);
    assert.equal(run.sent, 1);
    // 10:45 IST, the last run: everything left under the cap.
    const last = await nurture.runNurtureBatch(Date.UTC(2026, 11, 11, 5, 15));
    assert.equal(last.sent, 3);
    assert.equal(outbox.length - before, 4);
    assert.equal((await nurture.runNurtureBatch(Date.UTC(2026, 11, 11, 5, 15))).skipped, "cap_reached");
    assert.ok(outbox.slice(before).every((m) => /API Setup/.test(m.subject)), "existing accounts get the API-setup email, not the welcome");
  });

  it("a run stops after three refused sends in a row, and they are tried again later", async () => {
    for (let i = 6; i < 10; i++) await account(`old-${i}`, { ageDays: 30 + i });
    const cap = (await nurture.emailSettings()).dailyCap;
    await nurture.updateEmailSettings({ dailyCap: (await nurture.sentToday(NOW)) + 10 }, "admin@example.com");
    refuse = true;
    const run = await nurture.runNurtureBatch(Date.UTC(2026, 11, 11, 5, 15)); // 10:45 IST, the last run
    refuse = false;
    assert.equal(run.sent, 0);
    assert.equal(run.outcomes?.["failed"], 3);
    assert.ok((run.candidates ?? 0) > 3, "more people were due, but the run stopped");
    await nurture.updateEmailSettings({ dailyCap: cap }, "admin@example.com");
  });

  it("sends the limit email the moment the last e-way bill of the trial is made", async () => {
    await account("trial-1", { ageDays: 9, invoices: 6, ewbs: 5, verified: true, plan: { from: -9, to: 21, ewb: 5 } });
    const doc = (ewb: number) => JSON.stringify({ plan: planRecord({ from: -9, to: 21, ewb }) });
    const before = outbox.length;
    assert.equal(await nurture.onPlanLimit("trial-1", doc(3), doc(4), NOW), null, "one left");
    assert.equal(await nurture.onPlanLimit("trial-1", doc(5), doc(5), NOW), null, "was already used up");
    assert.equal(await nurture.onPlanLimit("trial-1", undefined, "not json \"usage\"", NOW), null);
    assert.equal(await nurture.onPlanLimit("trial-1", doc(4), doc(5), Date.UTC(2026, 11, 11, 17, 0)), null, "22:30 IST: waits for the morning run");
    assert.equal((await nurture.onPlanLimit("trial-1", doc(4), doc(5), NOW))?.ok, true);
    assert.equal(outbox.length - before, 1);
    assert.equal(outbox.at(-1)!.subject, "Free Trial के सभी 5 E-Way Bill पूरे हो गए");
    assert.match(outbox.at(-1)!.text, /Basic\+ plan में हर महीने 20 E-Way Bill/);
    assert.equal(await nurture.onPlanLimit("trial-1", doc(4), doc(5), NOW + 3_600_000), null, "once");
  });

  it("counts what each email led to", async () => {
    const sentAt = NOW - 2 * DAY;
    const workspace = await store.peekWorkspace("trial-1");
    assert.ok(workspace);
    assert.equal(nurture.reachedGoal("first_invoice", { ...workspace, counts: { ...workspace.counts!, lastInvoiceAt: new Date(NOW - DAY).toISOString() } }, sentAt), true);
    assert.equal(nurture.reachedGoal("first_invoice", { ...workspace, counts: { ...workspace.counts!, lastInvoiceAt: new Date(NOW - 3 * DAY).toISOString() } }, sentAt), false);
    const paid = (day: number) => ({ ...workspace, purchases: { p: { id: "p", provider: "play" as const, credits: 0, plan: { id: "pro", name: "Pro", period: "month" as const }, amountPaise: 39_900, status: "paid" as const, createdAt: at(day), paidAt: at(day) } } });
    assert.equal(nurture.reachedGoal("plan_limit", paid(-3), sentAt), false, "paid before the email");
    assert.equal(nurture.reachedGoal("plan_limit", paid(-1), sentAt), true);
    // The plan-limit email above was sent at NOW (11 Dec 2026): the range must include it on any day the tests run.
    const results = await nurture.emailResults({ from: new Date(Math.min(NOW, Date.now()) - DAY).toISOString(), to: new Date(Math.max(NOW, Date.now()) + DAY).toISOString() });
    assert.equal(results.campaigns.find((c) => c.id === "plan_limit")!.sent, 1);
  });

  it("a welcome is never held back by the daily limit", async () => {
    await account("new-4", { ageDays: 0 });
    assert.equal((await nurture.sendWelcome("new-4")).ok, true);
  });
});

describe("API login help email", () => {
  const HOUR = 3_600_000;
  const T0 = Date.now();
  const G1 = "24AAACC1206D1ZM";
  const G2 = "27AAPFU0939F1ZV";
  const vars = { firstName: "Ramesh", email: "r@example.com", ctaUrl: "https://x/cta", guideUrl: "https://x/guide", videoUrl: null, websiteUrl: "https://x/site", whatsappUrl: "https://x/wa", unsubscribeUrl: "https://x/unsub", logoSrc: "l", pixelUrl: null };
  // A login attempt as routes/ewb.ts keeps it: the username and the password's shape, never the password.
  const attempt = (gstin: string, outcome: string, at: number, username = "SHREE2020") => ({
    at: new Date(at).toISOString(), gstin, username, userHash: "u", passHash: "p",
    password: { length: 9, upper: true, lower: true, digit: true, special: true }, outcome, portal: "Invalid login credentials. (code 108)",
  });
  const doc = (attempts: object[], extra: object = {}) => JSON.stringify({ ewbCredentials: {}, wallet: { balance: 0, ledger: [] }, loginAttempts: attempts, ...extra });

  it("works out what a refused login most likely got wrong", () => {
    assert.deepEqual(loginChecks.loginIssuesOf({ username: "24AAACC1206D1ZM" }), ["username_gstin"]);
    assert.deepEqual(loginChecks.loginIssuesOf({ username: "ramesh@gmail.com" }), ["username_email"]);
    assert.deepEqual(loginChecks.loginIssuesOf({ username: "SHREE2020", password: { length: 9, special: true } }), ["username_no_api"]);
    assert.deepEqual(loginChecks.loginIssuesOf({ username: "ABC@2020_API_XYZ", password: { length: 10, special: true } }), ["portal_refused"]);
    assert.deepEqual(loginChecks.loginIssuesOf({ username: "ABC@2020_API_XYZ", password: { length: 18, special: false } }), ["password_long"]);
    assert.deepEqual(loginChecks.loginIssuesOf({ username: "ABC@2020_API_XYZ", password: { length: 10, special: false } }), ["portal_refused"]);
  });

  it("explains how to create the API login, with the likely mistake, the guide and the setup screen", () => {
    const email = templates.renderNurtureEmail("api_login_help", { ...vars, gstin: G1, loginIssues: ["username_no_api"] });
    for (const words of ["normal portal login से अलग", "ewaybillgst.gov.in", "Registration → For GSP", "OTP", "Add/New", "Chartered Information Systems Private Limited", "ABC@2020_API_XYZ", "15 characters", "Add दबाएं", "E-Way Easy में डालें", G1, "_API_ नहीं था", "बिल्कुल वैसा ही", "ये गलतियां सबसे ज़्यादा होती हैं", "password नहीं मांगेंगे"]) {
      assert.ok(email.text.includes(words), `text has: ${words}`);
    }
    assert.match(email.text, /API Login दोबारा डालें: https:\/\/x\/cta/);
    assert.match(email.text, /हर step screenshot के साथ देखें: https:\/\/x\/guide/);
    assert.match(email.html, /&#10007;/, "mistakes are crossed out");
    // Nothing specific found: says the portal refused it, and why that happens.
    const refused = templates.renderNurtureEmail("api_login_help", { ...vars, gstin: G1, loginIssues: ["portal_refused"] });
    assert.match(refused.text, /password गलत/);
    // The admin preview has an example GSTIN and mistake, never a real person's.
    assert.match(templates.renderNurtureEmail("api_login_help", vars).subject, /API Login verify नहीं हुआ/);
  });

  it("is sent right away on a refused login, not on a provider error, and never contains the login", async () => {
    person("help-1");
    await nurture.updateEmailSettings({ enabled: true, dailyCap: 50, campaigns: allOn }, "admin@example.com");
    const before = outbox.length;
    // Provider down, timed out or rate limited: the attempt is saved as unchecked. No email.
    for (const outcome of ["unchecked", "unchecked_rate_limited", "valid"]) {
      assert.equal(await nurture.onLoginRefused("help-1", doc([]), doc([attempt(G1, outcome, T0)]), T0), null, outcome);
    }
    assert.equal(outbox.length, before);

    const sent = await nurture.onLoginRefused("help-1", doc([]), doc([attempt(G1, "refused", T0)]), T0);
    assert.equal(sent?.ok, true);
    assert.equal(outbox.length, before + 1);
    const message = outbox.at(-1)!;
    assert.equal(message.to, "help-1@example.com");
    assert.match(message.subject, /^Ramesh, आपका API Login verify नहीं हुआ/);
    assert.match(message.html, new RegExp(G1));
    assert.match(message.text, /_API_ नहीं था/);
    assert.match(message.headers["List-Unsubscribe"]!, /\/api\/email\/u\//);
    assert.doesNotMatch(`${message.subject} ${message.html} ${message.text}`, /SHREE2020/, "the attempted username is never echoed");
  });

  it("goes at most once a day and 3 times per GSTIN, and never once the login works", async () => {
    const first = [attempt(G1, "refused", T0)];
    const before = outbox.length;
    // The same change delivered twice, and another refusal an hour later: no second email.
    assert.deepEqual(await nurture.onLoginRefused("help-1", doc([]), doc(first), T0), { ok: false, reason: "already_sent" });
    const second = [...first, attempt(G1, "refused_again_skipped", T0 + HOUR)];
    assert.deepEqual(await nurture.onLoginRefused("help-1", doc(first), doc(second), T0 + HOUR), { ok: false, reason: "already_sent" });
    // Another GSTIN of the same person has its own allowance.
    assert.equal((await nurture.onLoginRefused("help-1", doc(second), doc([...second, attempt(G2, "refused", T0 + HOUR + 1000)]), T0 + HOUR + 1000))?.ok, true);
    // A day later, and the day after: again; a fourth time: no.
    for (const [hours, ok] of [[25, true], [50, true], [75, false]] as const) {
      const result = await nurture.onLoginRefused("help-1", doc(second), doc([...second, attempt(G1, "refused", T0 + hours * HOUR)]), T0 + hours * HOUR);
      assert.equal(result?.ok, ok, `${hours} h later`);
    }
    assert.equal(outbox.length - before, 3);
    assert.equal((await nurture.readEmailState("help-1"))?.loginHelp?.[G1]?.length, 3);

    // Verified: the saved login works, or a later check passed. No email.
    const G3 = "24ABIFR9607F1Z2";
    const verified = { ewbCredentials: { [G3]: { gstin: G3, username: "u", passwordEnc: "x", updatedAt: new Date(T0).toISOString(), status: "verified", verifiedAt: new Date(T0).toISOString() } } };
    assert.equal(await nurture.onLoginRefused("help-1", doc([]), doc([attempt(G3, "refused", T0)], verified), T0), null);
    assert.equal(await nurture.onLoginRefused("help-1", doc([]), doc([attempt(G3, "refused", T0), attempt(G3, "valid", T0 + 1000)]), T0 + 1000), null);
    // A late trigger for an old refusal, a sandbox account, or the email not approved: no email.
    assert.equal(await nurture.onLoginRefused("help-1", doc([]), doc([attempt(G3, "refused", T0 - 2 * HOUR)]), T0), null);
    assert.equal(await nurture.onLoginRefused("sbx_help-1", doc([]), doc([attempt(G3, "refused", T0)]), T0), null);
    await nurture.updateEmailSettings({ campaigns: { api_login_help: false } }, "admin@example.com");
    assert.deepEqual(await nurture.onLoginRefused("help-1", doc([]), doc([attempt(G3, "refused", T0)]), T0), { ok: false, reason: "disabled" });
    await nurture.updateEmailSettings({ campaigns: { api_login_help: true } }, "admin@example.com");
    assert.equal(outbox.length - before, 3);
  });

  it("gives a refused send back, so the next refusal can still bring the email", async () => {
    const G4 = "24AAGCP5430N1Z8";
    refuse = true;
    const failed = await nurture.onLoginRefused("help-1", doc([]), doc([attempt(G4, "refused", T0)]), T0);
    refuse = false;
    assert.equal(failed?.ok, false);
    assert.equal((await nurture.readEmailState("help-1"))?.loginHelp?.[G4], undefined);
    assert.equal((await nurture.onLoginRefused("help-1", doc([]), doc([attempt(G4, "refused", T0 + 1000)]), T0 + 1000))?.ok, true);
  });

  it("logs each send with the GSTIN and the reason for the admin panel", async () => {
    const report = await nurture.emailReport({ from: new Date(T0 - DAY).toISOString(), to: new Date(T0 + 5 * DAY).toISOString() });
    const rows = report.rows.filter((row) => row.campaign === "api_login_help" && row.workspaceId === "help-1");
    assert.equal(rows.filter((row) => row.status === "sent").length, 5);
    assert.equal(rows.filter((row) => row.status === "failed").length, 1);
    const first = rows.find((row) => row.gstin === G1 && row.status === "sent")!;
    assert.deepEqual(first.reason, ["username_no_api"]);
    assert.equal(first.email, "help-1@example.com");
    assert.equal(report.campaigns.find((c) => c.id === "api_login_help")!.sent, 5);
  });
});

describe("dropped SMTP connections (Hostinger)", () => {
  const rowsOf = async (uid: string) => (await nurture.emailReport({ from: new Date(Date.now() - DAY).toISOString(), to: new Date(Date.now() + DAY).toISOString() })).rows.filter((row) => row.workspaceId === uid);
  const newcomer = (now: number) => ({ createdAt: now, apiLogin: "none" as const, invoices: 0, ewbs: 0, lastInvoiceAt: null, balance: 0, paid: false });
  before(async () => {
    await nurture.updateEmailSettings({ enabled: true, dailyCap: 500, campaigns: allOn }, "admin@example.com");
  });

  it("tells a dropped connection from a refused address", () => {
    for (const error of [tlsDrop(), closed(), smtpError("Greeting never received", "ETIMEDOUT"), smtpError("read ECONNRESET", "ECONNRESET"), new Error("socket hang up")]) {
      assert.equal(smtp.isConnectionError(error), true, String(error));
    }
    for (const error of [rejected(), smtpError("Invalid login: 535 5.7.8 Error: authentication failed", "EAUTH", 535), smtpError("421 Too many connections", "EPROTOCOL", 421), smtpError('Missing credentials for "PLAIN"', "EAUTH")]) {
      assert.equal(smtp.isConnectionError(error), false, String(error));
    }
    for (const error of [rejected(), smtpError("551 User not local", "EENVELOPE", 551), smtpError("552 5.2.2 Mailbox full: over quota", "EENVELOPE", 552)]) {
      assert.equal(smtp.isRecipientRejection(error), true, String(error));
    }
    for (const error of [tlsDrop(), closed(), smtpError("Invalid login: 535 5.7.8 Error: authentication failed", "EAUTH", 535), smtpError("550 5.7.1 Message rejected as spam", "EMESSAGE", 550), smtpError("451 Try again later", "EENVELOPE", 451)]) {
      assert.equal(smtp.isRecipientRejection(error), false, String(error));
    }
  });

  it("a dropped connection, then success: sent once on a fresh connection, logged as sent, nothing counted", async () => {
    await account("drop-1", { ageDays: 0 });
    const calls = mailbox.calls;
    const resets = mailbox.resets;
    const sent = outbox.length;
    failNext.push(tlsDrop());
    assert.equal((await nurture.sendWelcome("drop-1")).ok, true);
    assert.equal(mailbox.calls - calls, 2);
    assert.equal(mailbox.resets - resets, 1, "the repeat gets a fresh connection");
    assert.equal(outbox.length - sent, 1, "one email");
    assert.equal((await nurture.readEmailState("drop-1"))?.bounces ?? 0, 0);
    assert.deepEqual((await rowsOf("drop-1")).map((row) => row.status), ["sent"]);
  });

  it("two drops in a row: logged as failed, given back for a later run, nothing counted", async () => {
    await account("drop-2", { ageDays: 0 });
    const calls = mailbox.calls;
    failNext.push(closed(), tlsDrop());
    assert.equal((await nurture.sendWelcome("drop-2")).ok, false);
    assert.equal(mailbox.calls - calls, 2, "tried once more, not again");
    const state = await nurture.readEmailState("drop-2");
    assert.equal(state?.bounces ?? 0, 0);
    assert.equal(state?.sent.welcome, undefined, "a later run sends it");
    const rows = await rowsOf("drop-2");
    assert.deepEqual(rows.map((row) => row.status), ["failed"]);
    assert.match(rows[0]!.error ?? "", /socket disconnected before secure TLS/);
  });

  it("an address the receiving server refuses (550) counts, and that answer is never repeated", async () => {
    await account("drop-3", { ageDays: 0 });
    const calls = mailbox.calls;
    failNext.push(rejected());
    assert.equal((await nurture.sendWelcome("drop-3")).ok, false);
    assert.equal(mailbox.calls - calls, 1);
    assert.equal((await nurture.readEmailState("drop-3"))?.bounces, 1);
    assert.deepEqual((await rowsOf("drop-3")).map((row) => row.status), ["failed"]);
  });

  it("three dropped connections in a row never silence a person; three refusals of the address do", async () => {
    await account("drop-4", { ageDays: 0 });
    await account("drop-5", { ageDays: 0 });
    for (let i = 0; i < 3; i++) {
      failNext.push(tlsDrop(), closed());
      assert.equal((await nurture.sendWelcome("drop-4")).ok, false);
      failNext.push(rejected());
      assert.equal((await nurture.sendWelcome("drop-5")).ok, false);
    }
    const now = Date.now();
    assert.equal(nurture.nextCampaign(newcomer(now), await nurture.readEmailState("drop-4"), now, allOn), "welcome", "still due");
    assert.equal(nurture.nextCampaign(newcomer(now), await nurture.readEmailState("drop-5"), now, allOn), null, "bad address: stopped");
    assert.equal((await nurture.sendWelcome("drop-4")).ok, true);
  });

  it("closes the run's pooled connection when a scheduled run ends", async () => {
    await account("drop-6", { ageDays: 30 });
    const closes = mailbox.closes;
    const run = await nurture.runNurtureBatch(Date.UTC(2026, 11, 11, 5, 15)); // 10:45 IST, the last run
    assert.equal(run.skipped, null);
    assert.ok(run.sent >= 1);
    assert.equal(mailbox.closes - closes, 1);
  });

  it("the real mailer reuses one SMTP connection, reconnects after a drop, and closes it", async () => {
    // A tiny SMTP server: drops the first connection at once (like Hostinger), then accepts mail.
    const sockets: Socket[] = [];
    let connections = 0;
    let delivered = 0;
    const server = createTcpServer((socket) => {
      sockets.push(socket);
      if (++connections === 1) return socket.destroy();
      let buffer = "";
      let inData = false;
      const say = (line: string) => socket.write(`${line}\r\n`);
      say("220 test ESMTP");
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let end: number;
        while ((end = buffer.indexOf("\r\n")) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (inData) {
            if (line === ".") { inData = false; delivered++; say("250 2.0.0 queued"); }
            continue;
          }
          const command = line.slice(0, 4).toUpperCase();
          if (command === "EHLO") say("250-test\r\n250-AUTH PLAIN\r\n250 8BITMIME");
          else if (command === "AUTH") say("235 2.7.0 accepted");
          else if (command === "DATA") { inData = true; say("354 go ahead"); }
          else if (command === "QUIT") { say("221 bye"); socket.end(); }
          else say("250 ok");
        }
      });
      socket.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    Object.assign(process.env, { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(port), SMTP_USER: "meet@example.com" });
    smtp.setNurtureMailer(null);
    try {
      const message = { to: "someone@example.com", subject: "Hello", html: "<p>Hi</p>", text: "Hi", headers: {}, inlineLogo: null };
      assert.equal((await smtp.deliver(message)).attempts, 2, "the dropped first connection was tried again");
      assert.equal((await smtp.deliver(message)).attempts, 1);
      assert.equal((await smtp.deliver(message)).attempts, 1);
      assert.equal(delivered, 3);
      assert.equal(connections, 2, "the second and third emails reused the open connection");
      smtp.nurtureMailer().close?.();
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.ok(sockets.every((socket) => socket.destroyed || socket.readableEnded), "closed: nothing left open");
    } finally {
      smtp.setNurtureMailer(fakeMailer);
      for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER"]) delete process.env[key];
      for (const socket of sockets) socket.destroy();
      server.close();
    }
  });
});
