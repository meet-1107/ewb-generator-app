import { Router, type IRouter, type Response } from "express";
import { CLICK_TARGETS, destination, readLink, recordEvent, setSubscribed } from "../lib/nurture";

/**
 * Public links inside the onboarding emails (lib/nurture.ts), under /api/email.
 * No sign-in: each link carries a signed token naming the account and the send.
 *
 * - GET  /o/:token.gif  open pixel (1×1 GIF)
 * - GET  /c/:token?to=  click: logged, then redirected to one of the fixed destinations
 * - GET  /u/:token      unsubscribe page (a button, so link scanners cannot unsubscribe anyone)
 * - POST /u/:token      unsubscribe (the page's button, and the mail app's one-click List-Unsubscribe)
 * - POST /r/:token      subscribe again
 */
const router: IRouter = Router();

const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

router.get("/email/o/:token", async (req, res) => {
  const data = readLink(String(req.params["token"] ?? ""));
  if (data) await recordEvent("open", data);
  res.setHeader("content-type", "image/gif");
  res.setHeader("content-length", String(PIXEL.length));
  res.end(PIXEL);
});

router.get("/email/c/:token", async (req, res) => {
  const to = String(req.query["to"] ?? "");
  const known = (CLICK_TARGETS as readonly string[]).includes(to);
  const data = readLink(String(req.params["token"] ?? ""));
  if (data && known) await recordEvent("click", data, { to });
  // A link whose token no longer verifies still goes where it pointed: never a dead button.
  res.redirect(302, known ? destination(to, data?.c ?? "email") : "https://ewayeasy.in/");
});

function page(res: Response, status: number, title: string, body: string) {
  res.status(status).setHeader("content-type", "text/html; charset=utf-8");
  res.send(`<!DOCTYPE html>
<html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${title}</title>
<style>
  body { margin:0; background:#f6f5ef; color:#17231c; font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Noto Sans','Noto Sans Devanagari',Arial,sans-serif; }
  main { max-width:480px; margin:48px auto; padding:0 16px; }
  .card { background:#fff; border-radius:16px; padding:28px 24px; box-shadow:0 1px 3px rgba(0,0,0,.08); }
  .brand { display:flex; align-items:center; gap:10px; font-weight:800; color:#175b42; margin-bottom:18px; }
  .brand img { width:36px; height:36px; border-radius:9px; }
  h1 { font-size:22px; line-height:1.35; margin:0 0 10px; color:#175b42; }
  p { margin:0 0 14px; color:#3d4a43; }
  button { font:inherit; font-weight:700; border:0; border-radius:12px; padding:13px 22px; cursor:pointer; width:100%; }
  .primary { background:#175b42; color:#fff; }
  .quiet { background:#e8eee7; color:#175b42; }
  a { color:#175b42; }
</style></head>
<body><main><div class="card">
<div class="brand"><img src="https://ewayeasy.in/icon-192.png" alt="">E-Way Easy</div>
${body}
</div></main></body></html>`);
}

const action = (path: string, label: string, kind: "primary" | "quiet") => `<form method="post" action="${path}"><button class="${kind}" type="submit">${label}</button></form>`;

router.get("/email/u/:token", (req, res) => {
  const token = String(req.params["token"] ?? "");
  if (!readLink(token)) {
    return page(res, 404, "Link expired", `<h1>यह link अब काम नहीं करता</h1><p>Emails बंद करवाने के लिए इसी email का reply करें और "unsubscribe" लिखें, हम तुरंत बंद कर देंगे।</p><p>This link is no longer valid. Reply to the email with "unsubscribe" and we will stop them.</p>`);
  }
  // One dialog, one button: a single tap unsubscribes. (Mail apps' own unsubscribe button posts directly.)
  return page(res, 200, "Unsubscribe", `<h1>E-Way Easy के emails बंद करें?</h1><p>एक tap में आपको setup, invoice और wallet वाले emails आने बंद हो जाएंगे। Login codes और payment receipts आते रहेंगे।</p><p style="font-size:14px">One tap stops E-Way Easy tips and reminders. Login codes and receipts still arrive.</p>${action(`/api/email/u/${encodeURIComponent(token)}`, "हाँ, emails बंद करें (Unsubscribe)", "primary")}`);
});

router.post("/email/u/:token", async (req, res) => {
  const token = String(req.params["token"] ?? "");
  const data = readLink(token);
  if (!data) return page(res, 404, "Link expired", `<h1>यह link अब काम नहीं करता</h1><p>Reply to the email with "unsubscribe" and we will stop them.</p>`);
  // Mail apps send "List-Unsubscribe=One-Click" (RFC 8058); the page's button sends nothing.
  const oneClick = (req.body as Record<string, unknown> | undefined)?.["List-Unsubscribe"] === "One-Click";
  await setSubscribed(data, false, oneClick ? "header" : data.c);
  if (oneClick) return res.status(200).json({ ok: true });
  return page(res, 200, "Unsubscribed", `<h1>Emails बंद कर दिए गए ✓</h1><p>अब आपको E-Way Easy के tips और reminders वाले emails नहीं आएंगे।</p><p style="font-size:14px">You're unsubscribed. Changed your mind?</p>${action(`/api/email/r/${encodeURIComponent(token)}`, "फिर से emails पाएं (Subscribe again)", "quiet")}`);
});

router.post("/email/r/:token", async (req, res) => {
  const data = readLink(String(req.params["token"] ?? ""));
  if (!data) return page(res, 404, "Link expired", `<h1>यह link अब काम नहीं करता</h1>`);
  await setSubscribed(data, true, data.c);
  return page(res, 200, "Subscribed", `<h1>धन्यवाद! 🙏</h1><p>आपको फिर से E-Way Easy के helpful tips मिलेंगे।</p><p><a href="https://ewayeasy.in/">ewayeasy.in पर जाएं</a></p>`);
});

export default router;
