import type { AuthAdmin } from "./auth-admin";
import { createOtpChallenges, normalizeEmail, OtpError, RESEND_COOLDOWN_MS, type DocStore } from "./email-otp";
import type { Email, Mailer } from "./mailer";

/**
 * Passwordless sign-in with an e-mailed code (the website).
 *
 *   send(email)          six-digit code, valid 5 min, 60 s resend cooldown, at
 *                        most 5 codes per email per hour. Always sent, whether
 *                        or not an account exists, so the answer reveals nothing.
 *   verify(email, code)  5 attempts per code; success consumes the code, finds
 *                        (or creates) the Firebase user with that email, marks
 *                        the email verified (an unverified account also loses its
 *                        password and sessions: AuthAdmin.claimUnverified) and
 *                        returns a custom token.
 *
 * One email is always one account: Google and code sign-ins open the same uid.
 * Codes are stored only as HMAC hashes ("login_otps", keyed by an HMAC of the
 * email) and never logged or returned.
 */

export const LOGIN_OTP_COLLECTION = "login_otps";

export function loginCodeEmail(code: string): Omit<Email, "to"> {
  // No code in the subject: notification previews and inbox lists would show it.
  return {
    subject: "Your E-Way Easy sign-in code",
    text: `Your E-Way Easy sign-in code is ${code}.\n\nIt is valid for 5 minutes. If you didn't ask for this, ignore this e-mail.`,
    html: `<p>Your E-Way Easy sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p><p>It is valid for 5 minutes. If you didn't ask for this, ignore this e-mail.</p>`,
  };
}

export function createLoginOtpService(deps: { store: DocStore; admin: () => AuthAdmin; mailer: Mailer; secret: string; now?: () => number }) {
  const challenges = createOtpChallenges({ store: deps.store, secret: deps.secret, collection: LOGIN_OTP_COLLECTION, scope: "login:", now: deps.now });

  async function send(rawEmail: unknown) {
    const email = normalizeEmail(rawEmail);
    if (!deps.mailer.configured) throw new OtpError("email_not_configured", 503, "E-mail sign-in is not set up on the server yet.");
    const reserved = await challenges.reserve(email);
    try {
      await deps.mailer.send({ ...loginCodeEmail(reserved.code), to: email });
    } catch {
      await challenges.release(email, reserved);
      throw new OtpError("email_failed", 502, "We could not send the e-mail. Check the address and try again.");
    }
    return { message: "We sent a 6-digit sign-in code to this e-mail.", resendInSeconds: RESEND_COOLDOWN_MS / 1000 };
  }

  async function verify(rawEmail: unknown, rawCode: unknown) {
    const email = normalizeEmail(rawEmail);
    await challenges.check(email, rawCode);
    // The code is spent; the inbox owner is proven. Any failure below asks for a new code.
    const admin = deps.admin();
    try {
      let user = await admin.getUserByEmail(email);
      if (!user) user = (await admin.createUser(email)) ?? (await admin.getUserByEmail(email));
      if (!user) throw new Error("User could not be created or found.");
      if (user.disabled) throw new OtpError("account_disabled", 403, "This account is disabled. Contact support.");
      if (!user.emailVerified) await admin.claimUnverified(user.uid);
      return { customToken: await admin.createCustomToken(user.uid) };
    } catch (error) {
      if (error instanceof OtpError) throw error;
      throw new OtpError("unavailable", 503, "Could not sign you in right now. Request a new code and try again.");
    }
  }

  return { send, verify };
}
