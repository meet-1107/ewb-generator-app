import { randomUUID } from "node:crypto";
import { logger } from "./logger";
import { withDoc, withWorkspace } from "./store";
import { bump } from "./metrics";

/**
 * Free trial credits (WELCOME_CREDITS, default 10), given once per GSTIN and once per
 * account: when an account first saves the e-way bill portal API login of a GSTIN that
 * has never had them. A second account with the same GSTIN gets none, so making new
 * sign-ins does not give more free e-way bills.
 *
 * An account on a plan gets no credits (its free trial has e-way bills of its own), but the GSTIN is claimed the
 * same way: the trial's free bills are for a GSTIN's first account only (lib/account-plan.ts).
 */
export function welcomeCredits() {
  const value = Number(process.env["WELCOME_CREDITS"] ?? 10);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

type Claim = { gstin: string; workspaceId: string; credits: number; at: string };

export type WelcomeResult = { granted: number; balance?: number; reason?: "off" | "account_used" | "gstin_used" };

export async function grantWelcomeCredits(workspaceId: string, gstin: string): Promise<WelcomeResult> {
  const credits = welcomeCredits();
  try {
    // The account already had its free credits (also the old sign-up grant).
    const { accountUsed, onPlan } = await withWorkspace(workspaceId, (workspace) => ({ accountUsed: Boolean(workspace.welcomeGstin) || workspace.wallet.ledger.some((entry) => entry.kind === "grant"), onPlan: Boolean(workspace.plan) }));
    if (!credits && !onPlan) return { granted: 0, reason: "off" };
    if (accountUsed) return { granted: 0, reason: "account_used" };
    const claimed = await withDoc<Claim, boolean>("welcome_grants", gstin, (current) =>
      current ? { next: current, result: current.workspaceId === workspaceId } : { next: { gstin, workspaceId, credits, at: new Date().toISOString() }, result: true });
    if (!claimed) {
      await withWorkspace(workspaceId, (workspace) => { workspace.trialGstinUsed = gstin; });
      return { granted: 0, reason: "gstin_used" };
    }
    const result = await withWorkspace<WelcomeResult>(workspaceId, (workspace) => {
      if (workspace.welcomeGstin) return { granted: 0, reason: "account_used" as const };
      workspace.welcomeGstin = gstin;
      if (workspace.plan || !credits) return { granted: 0 };
      workspace.wallet.balance += credits;
      bump(workspace, "creditsGranted", credits);
      workspace.wallet.ledger.push({ id: randomUUID(), at: new Date().toISOString(), kind: "grant", credits, status: "credited", note: `Free trial credits for ${gstin}` });
      return { granted: credits, balance: workspace.wallet.balance };
    });
    // Another GSTIN of this account won the credits in the meantime (two logins saved at once):
    // give this GSTIN's claim back, so it can still bring credits to another account.
    if (result.reason === "account_used") {
      await withDoc<Claim, null>("welcome_grants", gstin, (current) => ({ next: current && current.workspaceId === workspaceId ? null : current, result: null }));
    }
    return result;
  } catch (error) {
    logger.error({ err: (error as Error).message }, "Welcome credits failed");
    return { granted: 0 };
  }
}
