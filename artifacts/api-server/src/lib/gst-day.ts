import { istDay } from "./metrics";
import type { Workspace } from "./store";

/**
 * How many new GSTINs an account may fetch from the GST network in a day (Indian time): this many parties, and
 * as many transporters. A GSTIN someone already looked up is not a new one, and a lookup that fails is not counted.
 * Override with GST_LOOKUPS_PER_DAY.
 */
const perDay = process.env["GST_LOOKUPS_PER_DAY"]?.trim() ? Number(process.env["GST_LOOKUPS_PER_DAY"]) : 100;
export const GST_LOOKUPS_PER_DAY = perDay >= 0 ? Math.floor(perDay) : 100;

export type GstLookupKind = "party" | "transporter";

const today = () => istDay(new Date().toISOString());

/** Counts one new lookup; returns the day it counts on, or null when that day's limit is reached (nothing counted). */
export function countGstLookup(workspace: Workspace, kind: GstLookupKind): string | null {
  const day = today();
  const counts = workspace.gstLookupDay?.day === day ? workspace.gstLookupDay : { day, party: 0, transporter: 0 };
  if (counts[kind] >= GST_LOOKUPS_PER_DAY) return null;
  workspace.gstLookupDay = { ...counts, [kind]: counts[kind] + 1 };
  return day;
}

/** Takes a lookup counted on `day` back: it failed, or was not needed after all. */
export function uncountGstLookup(workspace: Workspace, kind: GstLookupKind, day: string) {
  const counts = workspace.gstLookupDay;
  if (counts?.day === day) workspace.gstLookupDay = { ...counts, [kind]: Math.max(0, counts[kind] - 1) };
}
