import { Router, type IRouter, type Request } from "express";
import { z } from "zod";
import { adminAudit, allow, can, maskEmail, maskGstin, recentSignIn } from "../lib/admin-auth";
import { directory } from "../lib/admin-directory";
import { istDay } from "../lib/metrics";
import { LOGIN_ISSUE_TEXT, NURTURE_CAMPAIGN_IDS, NURTURE_CAMPAIGNS, RETIRED_CAMPAIGNS, type NurtureCampaignId } from "../lib/nurture-templates";
import { emailReport, emailResults, emailSettings, findCandidates, previewEmail, sendTestEmail, sentToday, unsubscribedList, updateEmailSettings, WINDOW, type SendRow } from "../lib/nurture";
import { nurtureMailer } from "../lib/smtp-mailer";
import { rateLimit } from "../lib/rate-limit";

/**
 * Admin panel: onboarding emails (lib/nurture.ts), under /api/admin/email.
 * Mounted inside the admin router, so every route already has a signed-in admin.
 */
const router: IRouter = Router();
const sensitive = rateLimit({ windowMs: 10 * 60_000, max: 30, by: "workspace" });

function rangeOf(req: Request) {
  const parse = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
  const to = parse(req.query["to"]) ?? new Date().toISOString();
  const from = parse(req.query["from"]) ?? new Date(Date.parse(to) - 30 * 86_400_000).toISOString();
  return { from, to };
}

function paged<T>(req: Request, items: T[]) {
  const size = Math.min(100, Math.max(1, Number(req.query["pageSize"] ?? 25) || 25));
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(pages, Math.max(1, Number(req.query["page"] ?? 1) || 1));
  return { items: items.slice((current - 1) * size, current * size), page: current, pageSize: size, total: items.length, pages };
}

const isCampaign = (value: unknown): value is NurtureCampaignId => typeof value === "string" && (NURTURE_CAMPAIGN_IDS as string[]).includes(value);

router.get("/overview", allow("email"), async (req, res) => {
  const range = rangeOf(req);
  const [settings, report, today] = await Promise.all([emailSettings(), emailReport(range), sentToday()]);
  const mailer = nurtureMailer();
  res.json({
    settings,
    smtp: { configured: mailer.configured(), sender: mailer.sender() },
    today: { day: istDay(new Date().toISOString()), sent: today, cap: settings.dailyCap },
    schedule: { window: `${WINDOW.start}:00–${WINDOW.end}:00 IST` },
    range,
    kpis: report.kpis,
    days: report.days,
    campaigns: report.campaigns.map((campaign) => ({ ...campaign, approved: settings.campaigns[campaign.id] })),
  });
});

router.get("/sends", allow("email"), async (req, res) => {
  const report = await emailReport(rangeOf(req));
  const campaign = typeof req.query["campaign"] === "string" ? req.query["campaign"] : "";
  const status = typeof req.query["status"] === "string" ? req.query["status"] : "";
  const q = typeof req.query["q"] === "string" ? req.query["q"].trim().toLowerCase() : "";
  const pii = can(req.admin!, "pii");
  const matches = (row: SendRow) =>
    (!campaign || row.campaign === campaign) &&
    (!status ||
      (status === "opened" && Boolean(row.firstOpenAt)) ||
      (status === "unopened" && row.status === "sent" && !row.firstOpenAt) ||
      (status === "clicked" && row.clicks > 0) ||
      (status === "unsubscribed" && row.unsubscribed) ||
      (status === "failed" && row.status === "failed")) &&
    (!q || (pii && `${row.email ?? ""} ${row.name ?? ""} ${row.gstin ?? ""}`.toLowerCase().includes(q)));
  const view = (row: SendRow) => ({
    ...row,
    email: pii ? row.email : maskEmail(row.email),
    name: pii ? row.name : row.name ? `${row.name.slice(0, 1)}•••` : null,
    gstin: pii ? row.gstin : maskGstin(row.gstin),
    campaignName: NURTURE_CAMPAIGNS[row.campaign]?.name ?? RETIRED_CAMPAIGNS[row.campaign] ?? row.campaign,
    // API login help: why the portal most likely refused the login, in words.
    reasonText: row.reason?.length ? row.reason.map((issue) => LOGIN_ISSUE_TEXT[issue]?.label ?? issue).join("; ") : null,
  });
  res.json(paged(req, report.rows.filter(matches).map(view)));
});

router.get("/unsubscribes", allow("email"), async (req, res) => {
  const pii = can(req.admin!, "pii");
  const list = (await unsubscribedList()).map((state) => ({
    workspaceId: state.workspaceId,
    email: pii ? state.email : maskEmail(state.email),
    at: state.unsubscribedAt,
    via: state.unsubscribedVia === "header" ? "Mail app's unsubscribe button" : state.unsubscribedVia && isCampaign(state.unsubscribedVia) ? NURTURE_CAMPAIGNS[state.unsubscribedVia].name : state.unsubscribedVia,
    emailsReceived: Object.values(state.sent ?? {}).reduce((n, list) => n + (list?.length ?? 0), 0),
  }));
  res.json(paged(req, list));
});

/** Who the next schedule run would email, by campaign (one read per account: on demand only). */
router.get("/queue", allow("email"), async (req, res) => {
  const settings = await emailSettings();
  // Shows every email as if approved, so the panel can say what turning one on would do.
  const all = { ...settings, campaigns: Object.fromEntries(NURTURE_CAMPAIGN_IDS.map((id) => [id, true])) as Record<NurtureCampaignId, boolean> };
  const candidates = await findCandidates(Date.now(), all);
  const pii = can(req.admin!, "pii");
  // API login help goes out only when a login is refused, never from the schedule: it has no queue.
  const byCampaign = Object.fromEntries(NURTURE_CAMPAIGN_IDS.filter((id) => id !== "api_login_help").map((id) => [id, candidates.filter((c) => c.campaign === id).length]));
  await adminAudit(req, { action: "admin.email.queue", outcome: `${candidates.length} eligible` });
  res.json({
    total: candidates.length,
    byCampaign,
    next: candidates.slice(0, 50).map((c) => ({ email: pii ? c.user.email : maskEmail(c.user.email), name: pii ? c.user.name : null, campaign: c.campaign, campaignName: NURTURE_CAMPAIGNS[c.campaign].name, approved: settings.campaigns[c.campaign], signedUp: new Date(c.createdAt).toISOString() })),
  });
});

/** What each email led to: people who did what it asked after getting it (one read per person: on demand only). */
router.get("/results", allow("email"), async (req, res) => {
  res.json(await emailResults(rangeOf(req)));
});

router.get("/preview/:campaign", allow("email"), async (req, res) => {
  const campaign = req.params["campaign"];
  if (!isCampaign(campaign)) return res.status(404).json({ error: "not_found", message: "Unknown email." });
  const me = await directory().get(req.admin!.uid).catch(() => null);
  const email = await previewEmail(campaign, { name: me?.name ?? "Ramesh", email: req.admin!.email });
  return res.json({ campaign, ...email });
});

const settingsBody = z.object({
  enabled: z.boolean().optional(),
  dailyCap: z.number().int().min(0).max(500).optional(),
  campaigns: z.record(z.string(), z.boolean()).optional(),
});

router.post("/settings", allow("email.manage"), recentSignIn(), sensitive, async (req, res) => {
  const parsed = settingsBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid", message: "Check the settings and try again." });
  const campaigns = Object.fromEntries(Object.entries(parsed.data.campaigns ?? {}).filter(([id]) => isCampaign(id))) as Partial<Record<NurtureCampaignId, boolean>>;
  const { before, after } = await updateEmailSettings({ enabled: parsed.data.enabled, dailyCap: parsed.data.dailyCap, campaigns }, req.admin!.email);
  await adminAudit(req, { action: "admin.email.settings", outcome: "ok", before, after });
  return res.json({ settings: after });
});

router.post("/test", allow("email.manage"), sensitive, async (req, res) => {
  const campaign = (req.body as { campaign?: unknown } | undefined)?.campaign;
  if (!isCampaign(campaign)) return res.status(400).json({ error: "invalid", message: "Choose an email to test." });
  const me = await directory().get(req.admin!.uid).catch(() => null);
  try {
    const { subject } = await sendTestEmail(campaign, { email: req.admin!.email, name: me?.name ?? null });
    await adminAudit(req, { action: "admin.email.test", target: campaign, outcome: "sent" });
    return res.json({ ok: true, to: req.admin!.email, subject });
  } catch (error) {
    const message = String((error as Error).message ?? error).slice(0, 300);
    await adminAudit(req, { action: "admin.email.test", target: campaign, outcome: "failed", reason: message });
    return res.status(502).json({ error: "send_failed", message });
  }
});

export default router;
