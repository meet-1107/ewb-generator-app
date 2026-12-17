import { logger } from "./logger";
import { logAttempt, noteAttempt } from "./login-checks";
import { addNotice, pushNotices } from "./notify";
import { decryptSecret, loginFingerprint, secretsConfigured } from "./secrets";
import { listWorkspaceIds, peekWorkspace, readDoc, withDoc, withWorkspace, type Workspace } from "./store";
import { grantWelcomeCredits } from "./welcome";
import { ewbProvider } from "../providers/ewb-provider";
import { testCredentials } from "../providers/gstinapi-ewb-provider";

/**
 * Logins saved without a check (the provider allows 3 checks per GSTIN every 15 minutes, or it did
 * not answer) are checked again by the server, so the user does not have to come back and save
 * them again: every 15 minutes (functions.ts: recheckLogins) the due ones are sent to the portal.
 * Accepted: marked verified, the free trial credits, a notification. Refused: marked refused,
 * a notification and the API login help email (lib/nurture.ts reads the refused attempt).
 */

/** gstinapi.in's own limit on login checks (its docs: 3 per GSTIN every 15 minutes). */
export const CHECKS_PER_WINDOW = 3;
export const CHECK_WINDOW_MS = 15 * 60_000;
/** A check that got no answer is tried again after this, at most MAX_TRIES times. */
const RETRY_MS = 30 * 60_000;
const MAX_TRIES = 6;
/** Each run checks at most this many (each can take up to 25 s; the run is stopped at 540 s). */
const RUN_LIMIT = 12;

type Item = { workspaceId: string; gstin: string; after: string; tries: number };
type Queue = { items: Record<string, Item>; seeded?: boolean };

const COLLECTION = "login_rechecks";
const DOC = "pending";
const keyOf = (workspaceId: string, gstin: string) => `${workspaceId}|${gstin}`;

/**
 * Spends one of the GSTIN's portal checks, or says until when there is none left.
 * Call inside `withWorkspace` (the count is kept on the account).
 */
export function claimLoginCheck(workspace: Workspace, gstin: string, now = Date.now()): { kind: "go"; left: number } | { kind: "blocked"; until: string } {
  const record = ((workspace.credentialChecks ??= {})[gstin] ??= { at: [] });
  record.at = record.at.filter((at) => now - Date.parse(at) < CHECK_WINDOW_MS);
  const blockedUntil = Math.max(record.blockedUntil ? Date.parse(record.blockedUntil) : 0, record.at.length >= CHECKS_PER_WINDOW ? Date.parse(record.at[0]!) + CHECK_WINDOW_MS : 0);
  if (blockedUntil > now) return { kind: "blocked", until: new Date(blockedUntil).toISOString() };
  record.at.push(new Date(now).toISOString());
  return { kind: "go", left: CHECKS_PER_WINDOW - record.at.length };
}

/** The provider counted checks we did not see: no check for this GSTIN until `until`. Call inside `withWorkspace`. */
export function blockLoginChecks(workspace: Workspace, gstin: string, until: string) {
  ((workspace.credentialChecks ??= {})[gstin] ??= { at: [] }).blockedUntil = until;
}

/** A login was saved unchecked: check it again from `after` on. */
export async function queueRecheck(workspaceId: string, gstin: string, after: string) {
  await withDoc<Queue, void>(COLLECTION, DOC, (current) => {
    const queue: Queue = current ?? { items: {} };
    queue.items[keyOf(workspaceId, gstin)] = { workspaceId, gstin, after, tries: 0 };
    return { next: queue, result: undefined };
  });
}

/** The login was checked (or removed): nothing left to check. */
export async function dropRecheck(workspaceId: string, gstin: string) {
  if (!(await readDoc<Queue>(COLLECTION, DOC))?.items[keyOf(workspaceId, gstin)]) return;
  await withDoc<Queue, void>(COLLECTION, DOC, (current) => {
    if (!current?.items[keyOf(workspaceId, gstin)]) return { next: current, result: undefined };
    delete current.items[keyOf(workspaceId, gstin)];
    return { next: current, result: undefined };
  });
}

async function update(item: Item, change: Partial<Item> | null) {
  await withDoc<Queue, void>(COLLECTION, DOC, (current) => {
    const queue: Queue = current ?? { items: {} };
    const key = keyOf(item.workspaceId, item.gstin);
    if (change === null) delete queue.items[key];
    else if (queue.items[key]) queue.items[key] = { ...queue.items[key]!, ...change };
    return { next: queue, result: undefined };
  });
}

/** Once: logins saved unchecked before the queue existed. */
async function seed(now: number) {
  if ((await readDoc<Queue>(COLLECTION, DOC))?.seeded) return;
  const found: Item[] = [];
  for (const id of await listWorkspaceIds()) {
    if (id.startsWith("sbx_")) continue;
    const workspace = await peekWorkspace(id, {}).catch(() => null);
    for (const credential of Object.values(workspace?.ewbCredentials ?? {})) {
      if (credential.status === "unchecked") found.push({ workspaceId: id, gstin: credential.gstin, after: new Date(now).toISOString(), tries: 0 });
    }
  }
  await withDoc<Queue, void>(COLLECTION, DOC, (current) => {
    const queue: Queue = current ?? { items: {} };
    for (const item of found) queue.items[keyOf(item.workspaceId, item.gstin)] ??= item;
    queue.seeded = true;
    return { next: queue, result: undefined };
  });
  logger.info({ found: found.length }, "Unchecked portal logins queued for a check");
}

export type RecheckResult = "verified" | "refused" | "later" | "dropped";

/** Checks one queued login with the portal. */
async function recheck(item: Item, now: number): Promise<RecheckResult> {
  const { workspaceId, gstin } = item;
  const saved = (await peekWorkspace(workspaceId, {}))?.ewbCredentials?.[gstin];
  // Removed, changed by a new save (which queued itself again) or checked meanwhile (e.g. by a bill).
  if (!saved || saved.status !== "unchecked") return update(item, null).then(() => "dropped");
  let password: string;
  try {
    password = decryptSecret(saved.passwordEnc);
  } catch {
    return update(item, null).then(() => "dropped");
  }
  const gate = await withWorkspace(workspaceId, (workspace) => claimLoginCheck(workspace, gstin, now));
  if (gate.kind === "blocked") return update(item, { after: gate.until }).then(() => "later");
  const check = await testCredentials({ gstin, username: saved.username, password }).catch(() => ({ valid: null, message: "", rateLimited: false, detail: undefined }));
  if (check.valid === null) {
    const tries = item.tries + 1;
    if (check.rateLimited) await withWorkspace(workspaceId, (workspace) => blockLoginChecks(workspace, gstin, new Date(now + CHECK_WINDOW_MS).toISOString()));
    if (tries >= MAX_TRIES) return update(item, null).then(() => "dropped");
    return update(item, { tries, after: new Date(now + (check.rateLimited ? CHECK_WINDOW_MS : RETRY_MS)).toISOString() }).then(() => "later");
  }
  const at = new Date(now).toISOString();
  const outcome = check.valid ? "valid" : "refused";
  // Only if the login is still the one that was checked (the user may have saved another meanwhile).
  const attempt = await withWorkspace(workspaceId, (workspace) => {
    const current = workspace.ewbCredentials[gstin];
    if (!current || current.username !== saved.username || current.passwordEnc !== saved.passwordEnc) return null;
    if (check.valid) {
      current.status = "verified";
      current.verifiedAt = at;
      delete workspace.refusedLogins?.[gstin];
    } else {
      current.status = "refused";
      (workspace.refusedLogins ??= {})[gstin] = { fingerprint: loginFingerprint(gstin, saved.username, password), at };
    }
    return noteAttempt(workspace, { gstin, username: saved.username, password, outcome, portal: check.valid ? undefined : check.detail || "Invalid login credentials. (code 108)" });
  });
  await update(item, null);
  if (!attempt) return "dropped";
  await logAttempt(workspaceId, attempt);
  const welcome = check.valid ? await grantWelcomeCredits(workspaceId, gstin).catch(() => ({ granted: 0 })) : { granted: 0 };
  await withWorkspace(workspaceId, (workspace) => {
    addNotice(workspace, check.valid
      ? { kind: welcome.granted ? "credits" : "reminder", route: "home", title: "Your e-way bill API login is verified", body: `The portal accepted the API login for ${gstin}. You can generate e-way bills now.${welcome.granted ? ` ${welcome.granted} free credits added.` : ""}` }
      : { kind: "reminder", route: "setup", title: "API login not accepted", body: `The portal did not accept the API login saved for ${gstin}. Tap to see how to create the API login.` });
  });
  await pushNotices(workspaceId).catch(() => undefined);
  return outcome === "valid" ? "verified" : "refused";
}

/** One run of the scheduled check: the due logins, oldest first. */
export async function runLoginRechecks(now = Date.now()): Promise<Record<RecheckResult, number>> {
  const counts: Record<RecheckResult, number> = { verified: 0, refused: 0, later: 0, dropped: 0 };
  if (ewbProvider?.id !== "gstinapi" || !secretsConfigured) return counts;
  await seed(now);
  const queue = await readDoc<Queue>(COLLECTION, DOC);
  const due = Object.values(queue?.items ?? {}).filter((item) => Date.parse(item.after) <= now).sort((a, b) => a.after.localeCompare(b.after)).slice(0, RUN_LIMIT);
  for (const item of due) {
    try {
      counts[await recheck(item, now)] += 1;
    } catch (error) {
      logger.warn({ err: (error as Error).message, workspaceId: item.workspaceId, gstin: item.gstin }, "Login re-check failed");
    }
  }
  if (due.length) logger.info(counts, "Portal logins re-checked");
  return counts;
}
