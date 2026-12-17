/**
 * The founder's mailbox over SMTP (Hostinger), used only for the onboarding emails
 * (lib/nurture.ts). Codes, password resets and receipts keep going through Resend (lib/mailer.ts).
 *
 * SMTP_PASSWORD comes from Secret Manager (`firebase functions:secrets:set SMTP_PASSWORD`;
 * functions.ts declares it on the functions that send). Everything else has a default:
 * SMTP_HOST (smtp.hostinger.com), SMTP_PORT (465, SSL), SMTP_USER (meet.akabari@ewayeasy.in),
 * NURTURE_FROM_NAME (Meet from E-Way Easy). Read per send, so tests and redeploys pick up changes.
 *
 * Hostinger limits connections and logins per mailbox and drops some when every email opens its own
 * TLS connection. So: one pooled connection reused for the emails of a run (closed at the end of the
 * run or account event, see close()), and deliver() tries once more on a fresh connection after a drop.
 */

import nodemailer, { type Transporter } from "nodemailer";
import { logger } from "./logger";

export type NurtureMessage = {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  /** Attach the logo inline (cid:LOGO_CID), so it shows even where remote images are off. */
  inlineLogo: Buffer | null;
};

export interface NurtureMailer {
  configured(): boolean;
  /** "Meet Akabari <meet.akabari@ewayeasy.in>", for the admin panel. */
  sender(): string;
  send(message: NurtureMessage): Promise<{ messageId: string }>;
  /** Drops the open connection, so the next send starts a fresh one (after the server dropped it). */
  reset?(): void;
  /** Closes the connection once no email is being sent: the end of a scheduled run, an account event or a test send. */
  close?(): void;
}

export const LOGO_URL = "https://ewayeasy.in/icon-192.png";
export const LOGO_CID = "logo@ewayeasy.in";

const host = () => process.env["SMTP_HOST"]?.trim() || "smtp.hostinger.com";
const port = () => Number(process.env["SMTP_PORT"] || 465);
const user = () => process.env["SMTP_USER"]?.trim() || "meet.akabari@ewayeasy.in";
// Trimmed: a password saved from a file (--data-file) or pasted into the prompt can carry a newline or space.
const password = () => (process.env["SMTP_PASSWORD"] ?? "").trim();
// "Meet from E-Way Easy": the founder's name and the brand, both in the inbox list. Replies go to the same mailbox.
const fromName = () => process.env["NURTURE_FROM_NAME"]?.trim() || "Meet from E-Way Easy";

let transport: { key: string; smtp: Transporter } | null = null;

function smtp(): Transporter {
  const key = `${host()}:${port()}:${user()}:${password().length}`;
  if (transport?.key !== key) {
    transport?.smtp.close();
    transport = {
      key,
      smtp: nodemailer.createTransport({
        // One connection, logged in once, reused for the emails that follow (a new one after 50).
        pool: true,
        maxConnections: 1,
        maxMessages: 50,
        // The pool would quietly send again up to 5 times when a connection closes mid-send.
        // deliver() does the one repeat instead: after a pause, on a fresh connection, logged.
        maxRequeues: 0,
        host: host(),
        port: port(),
        secure: port() === 465,
        auth: { user: user(), pass: password() },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        // Also closes a pooled connection left idle this long.
        socketTimeout: 30_000,
      }),
    };
  }
  return transport.smtp;
}

/** Closes the pooled connection (an email already on its way still finishes) and forgets it. */
function dropTransport() {
  const old = transport;
  transport = null;
  old?.smtp.close();
}

// close() waits for sends in progress on this instance (the api function serves several requests at once).
let sending = 0;
let closeWanted = false;
function closeIfIdle() {
  if (closeWanted && sending === 0) {
    closeWanted = false;
    dropTransport();
  }
}

const smtpMailer: NurtureMailer = {
  configured: () => Boolean(password()),
  sender: () => `${fromName()} <${user()}>`,
  reset: dropTransport,
  close() {
    closeWanted = true;
    closeIfIdle();
  },
  async send(message) {
    sending++;
    try {
      const info = await smtp().sendMail({
        from: { name: fromName(), address: user() },
        to: message.to,
        replyTo: user(),
        subject: message.subject,
        html: message.html,
        text: message.text,
        headers: message.headers,
        attachments: message.inlineLogo ? [{ filename: "e-way-easy.png", content: message.inlineLogo, cid: LOGO_CID, contentType: "image/png", contentDisposition: "inline" }] : [],
      });
      return { messageId: String(info.messageId ?? "") };
    } catch (error) {
      // The recipient is not logged; the SMTP answer says why (bad password, mailbox limit, refused address).
      const err = error as { code?: string; responseCode?: number; message?: string };
      logger.error({ code: err.code, responseCode: err.responseCode, err: err.message }, "SMTP refused the onboarding email");
      throw error;
    } finally {
      sending--;
      closeIfIdle();
    }
  },
};

let current: NurtureMailer = smtpMailer;

export function nurtureMailer() {
  return current;
}

/** Tests only: replace the SMTP sender. */
export function setNurtureMailer(next: NurtureMailer | null) {
  current = next ?? smtpMailer;
}

type SmtpError = { code?: unknown; responseCode?: unknown; message?: unknown };
const errorOf = (error: unknown): SmtpError => (error && typeof error === "object" ? (error as SmtpError) : { message: String(error) });

/** nodemailer codes for trouble on our side (bad login, no recipient, a malformed message): another try changes nothing. */
const NOT_CONNECTION = new Set(["EAUTH", "EENVELOPE", "EMESSAGE", "ECONFIG"]);
const CONNECTION_CODES = new Set(["ECONNECTION", "ETIMEDOUT", "ESOCKET", "ECONNRESET", "EDNS"]);
const CONNECTION_WORDS = /socket disconnected before secure TLS connection|connection closed unexpectedly/i;

/**
 * The connection failed (dropped, reset, timed out, could not be opened) before the server answered
 * about this email. A real SMTP answer (any 4xx/5xx with a response code) is never one of these.
 */
export function isConnectionError(error: unknown): boolean {
  const { code, responseCode, message } = errorOf(error);
  if (typeof responseCode === "number") return false;
  if (typeof code === "string" && CONNECTION_CODES.has(code)) return true;
  if (CONNECTION_WORDS.test(String(message ?? ""))) return true;
  return !(typeof code === "string" && NOT_CONNECTION.has(code));
}

/** Words of a 5xx answer that is about the recipient's address or mailbox. */
const RECIPIENT_WORDS = /mailbox (is )?(unavailable|not found|full|disabled)|no such (user|mailbox|recipient)|user (unknown|not found)|unknown (user|recipient)|recipient (address )?rejected|invalid recipient|address rejected|does not exist|account (is )?(disabled|inactive)|over quota|quota exceeded/i;
/** A 5xx about the message or the sender (spam, policy, authentication), not about the address. */
const POLICY_WORDS = /\b5\.7\.\d+\b|spam|unsolicited|policy|reputation|dmarc|\bspf\b|dkim|authenticat/i;

/** The receiving server refused the address itself (550/551/553, "no such user", "mailbox unavailable"…). */
export function isRecipientRejection(error: unknown): boolean {
  const { responseCode, message } = errorOf(error);
  if (typeof responseCode !== "number" || responseCode < 500 || responseCode >= 600) return false;
  const text = String(message ?? "");
  if (POLICY_WORDS.test(text)) return false;
  return responseCode === 550 || responseCode === 551 || responseCode === 553 || RECIPIENT_WORDS.test(text);
}

/** Wait before the one repeat after a dropped connection (SMTP_RETRY_DELAY_MS, default 5 s). */
const retryDelayMs = () => {
  const ms = Number(process.env["SMTP_RETRY_DELAY_MS"] ?? 5_000);
  return Number.isFinite(ms) && ms >= 0 ? ms : 5_000;
};

/**
 * Sends one onboarding email. When the connection drops before the server answered, waits a moment
 * and tries once more on a fresh connection; a real SMTP answer (accepted or refused) is never repeated.
 */
export async function deliver(message: NurtureMessage): Promise<{ messageId: string; attempts: number }> {
  const mailer = nurtureMailer();
  try {
    return { ...(await mailer.send(message)), attempts: 1 };
  } catch (error) {
    if (!isConnectionError(error)) throw error;
    const err = errorOf(error);
    logger.warn({ code: err.code, err: String(err.message ?? "") }, "SMTP connection dropped; trying once more on a fresh connection");
    mailer.reset?.();
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs()));
    return { ...(await mailer.send(message)), attempts: 2 };
  }
}

let logo: { bytes: Buffer | null; at: number } | null = null;

/** The logo PNG for inline attachment, fetched once per instance (retried after 10 minutes if it failed). */
export async function logoBytes(): Promise<Buffer | null> {
  if (logo && (logo.bytes || Date.now() - logo.at < 10 * 60_000)) return logo.bytes;
  try {
    const response = await fetch(LOGO_URL, { signal: AbortSignal.timeout(5_000) });
    const bytes = response.ok ? Buffer.from(await response.arrayBuffer()) : null;
    logo = { bytes: bytes && bytes.length < 200_000 ? bytes : null, at: Date.now() };
  } catch {
    logo = { bytes: null, at: Date.now() };
  }
  return logo.bytes;
}

/** Tests only: skip the network for the logo. */
export function setLogoBytes(bytes: Buffer | null) {
  logo = { bytes, at: Date.now() };
}
