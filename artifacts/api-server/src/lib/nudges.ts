import { logger } from "./logger";
import { addNotice, pushNotices } from "./notify";
import { listWorkspaceIds, peekWorkspace, queryLogs, withWorkspace, type Notice, type Workspace } from "./store";

/**
 * Reminders for accounts that stopped opening the app, sent at the hour each user usually
 * opens it (India time), at most twice a week, never at night. The message fits where the
 * user stopped: business setup, the e-way bill API login, or daily use.
 * Runs every hour (functions.ts → `nudges`); NUDGES_ENABLED=false switches it off.
 */

/** Days without opening the app before the first reminder. */
export const QUIET_DAYS = 3;
/** Days between two reminders, and at most this many in 7 days. */
const GAP_DAYS = 3;
const MAX_PER_WEEK = 2;
/** Never before 9:00 or from 21:00 (India time). */
const FIRST_HOUR = 9;
const LAST_HOUR = 20;
/** Used when we have no opens to learn from: late morning, when offices are busy with dispatch. */
const DEFAULT_HOUR = 11;
const DAY = 86_400_000;

type Stage = "setup" | "apiLogin" | "active";
type Message = { title: string; body: string; route: Notice["route"] };

const MESSAGES: Record<Stage, Message[]> = {
  setup: [
    { title: "Boss, setup bas 2 minute ka hai 🚀", body: "GSTIN daalo aur pehla GST invoice 30 second me banao.", route: "home" },
    { title: "Aapka E-Way Easy account ready hai 📋", body: "Business details poori karo: invoice, e-way bill aur hisaab, sab ek jagah.", route: "home" },
    { title: "Pehla invoice abhi banayein? ⚡", body: "Business ka naam aur GSTIN daalte hi GST invoice taiyaar.", route: "home" },
  ],
  apiLogin: [
    { title: "E-way bill sirf 5 minute door 🚚", body: "API login ek baar banao, free credits ke saath pehla e-way bill turant.", route: "setup" },
    { title: "Hello Boss! API login abhi baaki hai 🔑", body: "Animated step-by-step guide dekho aur 5 minute me setup poora karo.", route: "setup" },
    { title: "Truck nikalne se pehle e-way bill ready? 🚛", body: "Bas ek baar API login setup karo, phir har bill 30 second me.", route: "setup" },
  ],
  active: [
    { title: "Aaj kitne trucks nikal rahe hain? 🚛", body: "Invoice se seedha e-way bill, 30 second me. Abhi banao.", route: "invoice" },
    { title: "Pending payments check kiye? 💰", body: "Party ledger me dekho kisse kitna lena baaki hai, aur WhatsApp reminder bhejo.", route: "home" },
    { title: "GST invoice, 30 second me ⚡", body: "Naya bill banao, PDF share karo, e-way bill ek tap me.", route: "invoice" },
  ],
};

/** The hour (India time) this user opens the app most, within the allowed hours. */
export function usualHour(opens: string[]): number {
  if (!opens.length) return DEFAULT_HOUR;
  const counts = new Map<number, number>();
  for (const at of opens) {
    const hour = new Date(Date.parse(at) + 5.5 * 3_600_000).getUTCHours();
    counts.set(hour, (counts.get(hour) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]!;
  return Math.min(LAST_HOUR, Math.max(FIRST_HOUR, best));
}

export const istHour = (now: number) => new Date(now + 5.5 * 3_600_000).getUTCHours();

function stageOf(workspace: Workspace): Stage {
  if (!workspace.profile?.gstin) return "setup";
  const verified = Object.values(workspace.ewbCredentials ?? {}).some((credential) => credential.status === "verified");
  return verified ? "active" : "apiLogin";
}

/** The reminder to send now, or null. `lastOpen` = latest app open (or sign-up when none). */
export function nudgeFor(workspace: Workspace, lastOpen: string | null, now: number): Message | null {
  if (!Object.keys(workspace.pushTokens ?? {}).length) return null;
  if (!lastOpen || now - Date.parse(lastOpen) < QUIET_DAYS * DAY) return null;
  const sent = (workspace.nudges ?? []).map((at) => Date.parse(at));
  if (sent.some((at) => now - at < GAP_DAYS * DAY)) return null;
  if (sent.filter((at) => now - at < 7 * DAY).length >= MAX_PER_WEEK) return null;
  const stage = stageOf(workspace);
  const list = MESSAGES[stage];
  // A different message each time.
  return list[sent.length % list.length]!;
}

/** One hourly run: reminders for the users whose usual hour is now. Returns how many were sent. */
export async function runNudges(now = Date.now()): Promise<number> {
  if (process.env["NUDGES_ENABLED"]?.trim().toLowerCase() === "false") return 0;
  const hour = istHour(now);
  if (hour < FIRST_HOUR || hour > LAST_HOUR) return 0;
  const opens = await queryLogs("app_opens", { from: new Date(now - 60 * DAY).toISOString(), limit: 50_000 });
  const byUser = new Map<string, string[]>();
  for (const open of opens) {
    const id = String(open["workspaceId"] ?? "");
    if (id) (byUser.get(id) ?? byUser.set(id, []).get(id)!).push(String(open["at"]));
  }
  let sent = 0;
  for (const id of await listWorkspaceIds()) {
    const seen = byUser.get(id) ?? [];
    if (usualHour(seen) !== hour) continue;
    try {
      const workspace = await peekWorkspace(id, {});
      if (!workspace) continue;
      const lastOpen = seen.length ? seen.reduce((a, b) => (a > b ? a : b)) : workspace.createdAt ?? null;
      const message = nudgeFor(workspace, lastOpen, now);
      if (!message) continue;
      await withWorkspace(id, (current) => {
        // Checked again inside the write, in case another run got here first.
        if (!nudgeFor(current, lastOpen, now)) return;
        addNotice(current, { kind: "reminder", ...message });
        (current.nudges ??= []).push(new Date(now).toISOString());
        current.nudges = current.nudges.slice(-10);
      });
      await pushNotices(id);
      sent += 1;
    } catch (error) {
      logger.warn({ err: (error as Error).message, workspaceId: id }, "Reminder failed");
    }
  }
  logger.info({ hour, sent }, "Reminders sent");
  return sent;
}
