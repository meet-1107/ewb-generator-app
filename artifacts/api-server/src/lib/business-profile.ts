/**
 * The parts of the synced business profile that the admin panel lists for each account. The app writes the
 * profile, and type and category may be the user's own words, so everything is taken as plain, short text.
 */
export type IndexProfile = { businessName: string | null; gstin: string | null; businessType?: string | null; businessCategory?: string | null };

const MAX_KIND = 40;
const kind = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, MAX_KIND) || null : null);

/** Retail, Wholesale…, and Textile & Garments, Hardware & Plumbing…, or null while the user has not chosen. */
export function businessKindOf(data: unknown): { businessType: string | null; businessCategory: string | null } {
  const profile = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  return { businessType: kind(profile["businessType"]), businessCategory: kind(profile["businessCategory"]) };
}

/** What the account's user index keeps of the profile. */
export function indexProfileOf(data: unknown): IndexProfile {
  const profile = (data && typeof data === "object" ? data : {}) as { name?: string; gstin?: string };
  return { businessName: profile.name?.trim() || null, gstin: profile.gstin?.trim().toUpperCase() || null, ...businessKindOf(data) };
}
