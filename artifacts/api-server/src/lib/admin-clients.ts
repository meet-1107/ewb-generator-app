import type { UserRow } from "./admin-data";
import { clientOfPlatform } from "./clients";
import { queryLogs, queryUserIndex } from "./store";

/**
 * Mobile app vs website for the admin overview: accounts by the apps they use, sign-ups in the
 * range by the app they signed up on, and accounts active in the range by app (the `app_opens`
 * log's platform). Accounts from before this was recorded count as mobile; their sign-ups are
 * counted apart as `legacy` ("mobile, before the website launched").
 */

type Range = { from: string; to: string };

/** At most this many sign-ups in the range are read from the user index (they are small documents). */
const SIGNUP_ROWS_CAP = 5_000;
const OPENS_CAP = 50_000;

type SignupRow = { createdAt: string | null; signupClient?: string; signupLegacy?: boolean };

function signupsOf(rows: SignupRow[], range: Range) {
  const out = { android: 0, web: 0, legacy: 0 };
  for (const row of rows) {
    if (!row.createdAt || row.createdAt < range.from || row.createdAt > range.to) continue;
    // A row written before the field existed has neither: an older (mobile) account.
    if (row.signupClient === "web") out.web += 1;
    else if (row.signupLegacy === false) out.android += 1;
    else out.legacy += 1;
  }
  return out;
}

async function activeByClient(range: Range) {
  const records = await queryLogs("app_opens", { ...range, limit: OPENS_CAP });
  const mobile = new Set<string>();
  const web = new Set<string>();
  for (const record of records) {
    const uid = String(record["workspaceId"] ?? "");
    if (!uid) continue;
    (clientOfPlatform(String(record["platform"] ?? "")) === "web" ? web : mobile).add(uid);
  }
  const both = [...web].filter((uid) => mobile.has(uid)).length;
  return { mobile: mobile.size, web: web.size, mobileOnly: mobile.size - both, webOnly: web.size - both, both, capped: records.length >= OPENS_CAP };
}

/** The split from the user index (any number of accounts: counts, plus the range's sign-up rows). */
export async function clientSplitFromIndex(range: Range) {
  const count = async (value: string) => (await queryUserIndex({ where: { field: "clientMix", op: "==", value }, orderBy: "createdAt", direction: "desc", limit: 0 })).total;
  const [total, web, both, signupRows, active] = await Promise.all([
    queryUserIndex({ orderBy: "createdAt", direction: "desc", limit: 0 }).then((result) => result.total),
    count("web"),
    count("both"),
    queryUserIndex({ where: { field: "createdAt", op: ">=", value: range.from }, orderBy: "createdAt", direction: "asc", limit: SIGNUP_ROWS_CAP }),
    activeByClient(range),
  ]);
  return {
    accounts: { mobileOnly: Math.max(0, total - web - both), webOnly: web, both },
    signups: { ...signupsOf(signupRows.rows, range), capped: signupRows.next !== null },
    active,
  };
}

/** The split from the snapshot's rows (before the index is built). */
export async function clientSplitFromRows(users: UserRow[], range: Range) {
  const withData = users.filter((user) => user.hasWorkspace);
  return {
    accounts: {
      mobileOnly: withData.filter((user) => user.clientMix === "mobile").length,
      webOnly: withData.filter((user) => user.clientMix === "web").length,
      both: withData.filter((user) => user.clientMix === "both").length,
    },
    signups: { ...signupsOf(withData, range), capped: false },
    active: await activeByClient(range),
  };
}
