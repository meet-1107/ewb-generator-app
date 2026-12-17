import { createHmac } from "node:crypto";
import { appendLog, type Workspace } from "./store";
import { loginFingerprint } from "./secrets";

/**
 * Every portal login check, kept so the user and support can see what went wrong.
 * The portal answers every wrong login the same way ("Invalid login credentials", code 108)
 * and never says whether the username, the password or the GSP is wrong. So each attempt
 * keeps per-field fingerprints (keyed hashes, never the password) and the password's shape:
 * comparing a refused attempt with a later accepted one shows which field was wrong.
 */
export type LoginAttempt = {
  at: string;
  gstin: string;
  username: string;
  /** Keyed hashes of each field alone, to tell what changed between attempts. */
  userHash: string;
  passHash: string;
  password: { length: number; upper: boolean; lower: boolean; digit: boolean; special: boolean };
  /** valid | refused | refused_again_skipped | unchecked | rate_limited | blocked_input */
  outcome: string;
  /** The portal's own answer, e.g. "Invalid login credentials. (code 108)". */
  portal?: string;
  /** What changed from the previous attempt for this GSTIN. */
  changed?: { username: boolean; password: boolean };
};

const MAX_KEPT = 40;

const fieldHash = (gstin: string, field: string, value: string) => loginFingerprint(gstin, `field:${field}`, value).slice(0, 16);

export function passwordShape(password: string) {
  return { length: password.length, upper: /[A-Z]/.test(password), lower: /[a-z]/.test(password), digit: /\d/.test(password), special: /[^A-Za-z0-9]/.test(password) };
}

/** Adds the attempt to the account (last 40) and to the admin log. Call inside withWorkspace. */
export function noteAttempt(workspace: Workspace & { loginAttempts?: LoginAttempt[] }, input: { gstin: string; username: string; password: string; outcome: string; portal?: string }): LoginAttempt {
  const list = (workspace.loginAttempts ??= []);
  const userHash = fieldHash(input.gstin, "user", input.username);
  const passHash = fieldHash(input.gstin, "pass", input.password);
  const previous = [...list].reverse().find((item) => item.gstin === input.gstin);
  const attempt: LoginAttempt = {
    at: new Date().toISOString(),
    gstin: input.gstin,
    username: input.username,
    userHash,
    passHash,
    password: passwordShape(input.password),
    outcome: input.outcome,
    ...(input.portal ? { portal: input.portal.slice(0, 200) } : {}),
    ...(previous ? { changed: { username: previous.userHash !== userHash, password: previous.passHash !== passHash } } : {}),
  };
  list.push(attempt);
  if (list.length > MAX_KEPT) list.splice(0, list.length - MAX_KEPT);
  return attempt;
}

/** Writes the attempt to the admin-wide log (a failure never fails the save). */
export async function logAttempt(workspaceId: string, attempt: LoginAttempt) {
  const { userHash: _u, passHash: _p, ...rest } = attempt;
  await appendLog("login_checks", { ...rest, workspaceId, verdict: null } as never).catch(() => undefined);
}

/**
 * For a refused attempt, which field was wrong, judged from a later accepted login of the same GSTIN.
 * null while no login has been accepted yet (the portal does not say).
 */
export function verdictFor(attempt: LoginAttempt, all: LoginAttempt[]): string | null {
  if (attempt.outcome !== "refused" && attempt.outcome !== "refused_again_skipped") return null;
  const accepted = all.find((item) => item.gstin === attempt.gstin && item.outcome === "valid" && item.at > attempt.at);
  if (!accepted) return null;
  const user = accepted.userHash !== attempt.userHash;
  const pass = accepted.passHash !== attempt.passHash;
  if (user && pass) return "username and password were both wrong";
  if (user) return "username was wrong (password was right)";
  if (pass) return "password was wrong (username was right)";
  return "same login worked later: API user not active yet, or wrong GSP chosen then";
}

/**
 * What a refused login most likely got wrong, from the attempt as it is kept (the username and the
 * password's shape, never the password). Used for the API-login help email and its admin log.
 * "portal_refused" when nothing stands out: a wrong password, or an API user not made for our GSP.
 */
export type LoginIssue = "username_gstin" | "username_email" | "username_no_api" | "password_special" | "password_long" | "portal_refused";
export const LOGIN_ISSUES: readonly LoginIssue[] = ["username_gstin", "username_email", "username_no_api", "password_special", "password_long", "portal_refused"];

export function loginIssuesOf(attempt: { username?: string; password?: Partial<LoginAttempt["password"]> }): LoginIssue[] {
  const username = attempt.username ?? "";
  const issues: LoginIssue[] = [];
  // One username problem is enough: a GSTIN or an e-mail has no _API_ either.
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/i.test(username)) issues.push("username_gstin");
  else if (/@[a-z0-9-]+\.[a-z]{2,}$/i.test(username)) issues.push("username_email");
  else if (!/_API_/i.test(username)) issues.push("username_no_api");
  if (attempt.password?.special) issues.push("password_special");
  // The portal allows at most 15 characters for an API password: a longer one is another password.
  if ((attempt.password?.length ?? 0) > 15) issues.push("password_long");
  return issues.length ? issues : ["portal_refused"];
}

/** Plain hints about which field to check, from what this login looks like and earlier attempts. */
export function loginHints(gstin: string, username: string, password: string, earlier: LoginAttempt[]) {
  const hints: { field: "username" | "password" | "gsp"; text: string }[] = [];
  const mine = earlier.filter((item) => item.gstin === gstin && (item.outcome === "refused" || item.outcome === "refused_again_skipped"));
  const userHash = fieldHash(gstin, "user", username);
  const passHash = fieldHash(gstin, "pass", password);
  const sameUserTries = new Set(mine.filter((item) => item.userHash === userHash).map((item) => item.passHash));
  const samePassTries = new Set(mine.filter((item) => item.passHash === passHash).map((item) => item.userHash));
  if (passwordShape(password).special) hints.push({ field: "password", text: "Your password has special characters (like @ # $). The API password usually has letters and digits only — most refusals come from this." });
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/i.test(username) && username.toUpperCase() === gstin) hints.push({ field: "username", text: "The username is just your GSTIN. The API username is the one you created under Registration → For GSP, not the GSTIN." });
  // Every login the portal accepted so far ends in "_API_" + 3 characters (the portal adds
  // "<main username>_API_"); most refused ones were only the user's own part, or the normal login.
  if (!/_API_/i.test(username)) hints.push({ field: "username", text: "Your username does not contain _API_. The API username is the grey part the portal shows (your login + _API_) plus your 3 letters, for example ABC@2020_API_XYZ. Type all of it." });
  // Real API usernames contain "@" too (ABC@2020_API_XYZ), so this is only a hint after a refusal, never a block.
  if (/@[a-z0-9-]+\.[a-z]{2,}$/i.test(username)) hints.push({ field: "username", text: "The username looks like an e-mail address. The API username is the one shown on the portal under Registration → For GSP (it has the grey part, like ABC@2020_API_XYZ)." });
  if (sameUserTries.size >= 2) hints.push({ field: "username", text: `This username was already refused with ${sameUserTries.size} different passwords. The username itself may be wrong, or the API user was made for another GSP.` });
  if (samePassTries.size >= 2) hints.push({ field: "password", text: `This password was already refused with ${samePassTries.size} different usernames. The password itself may be wrong.` });
  hints.push({ field: "gsp", text: "On ewaybillgst.gov.in → Registration → For GSP, the GSP must be \"Chartered Information Systems Private Limited\". An API user made for another GSP is refused the same way." });
  return hints;
}
