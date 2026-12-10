/**
 * Which apps an account uses: the Android app and/or the website, for the admin panel.
 *
 * Analytics only. The client is what the caller says it is (`x-client: web`, or the
 * platform sent to /activity/open); it must never decide what a request may do.
 */

export type ClientKind = "android" | "web";
export type ClientSeen = { firstAt: string; lastAt: string };
export type ClientsSeen = Partial<Record<ClientKind, ClientSeen>>;
/** How the account is split between the apps, for the Users page filter. */
export type ClientMix = "mobile" | "web" | "both";

/** A known client's `lastAt` is refreshed at most this often (no extra write per request). */
export const CLIENT_REFRESH_MS = 60 * 60_000;

/** The client a request came from: the website sends `x-client: web`; the Android app (and older builds) send nothing. */
export function clientOfHeader(value: string | undefined | null): ClientKind {
  return String(value ?? "").trim().toLowerCase() === "web" ? "web" : "android";
}

/** The client an /activity/open platform stands for (iOS counts with the mobile app). */
export const clientOfPlatform = (platform: string): ClientKind => (platform === "web" ? "web" : "android");

type Holder = { createdAt: string; clients?: ClientsSeen; signupClient?: ClientKind; counts?: { lastActivityAt?: string | null } };

/**
 * Records that `client` used the account at `at`. A new account takes it as its sign-up client.
 * An account from before this was recorded (no `clients`) is first marked as a mobile user since
 * it was created: the app was the only client then. Changes the account only when the client is
 * new to it or its `lastAt` is older than CLIENT_REFRESH_MS, so most requests write nothing.
 */
export function touchClient(workspace: Holder, client: ClientKind, at: string, isNew: boolean) {
  if (isNew && !workspace.signupClient) workspace.signupClient = client;
  if (!workspace.clients) {
    workspace.clients = {};
    if (!isNew && !workspace.signupClient) {
      const last = workspace.counts?.lastActivityAt;
      workspace.clients.android = { firstAt: workspace.createdAt, lastAt: last && last > workspace.createdAt ? last : workspace.createdAt };
    }
  }
  const seen = workspace.clients[client];
  if (!seen) workspace.clients[client] = { firstAt: at, lastAt: at };
  else if (Date.parse(at) - Date.parse(seen.lastAt) >= CLIENT_REFRESH_MS) seen.lastAt = at;
}

/** The clients an account used, sorted; an account from before this was recorded counts as mobile. */
export function clientsOf(workspace: { clients?: ClientsSeen }): ClientKind[] {
  const kinds = (["android", "web"] as const).filter((kind) => workspace.clients?.[kind]);
  return kinds.length ? [...kinds] : ["android"];
}

export function clientMixOf(kinds: readonly ClientKind[]): ClientMix {
  const android = kinds.includes("android");
  const web = kinds.includes("web");
  return android && web ? "both" : web ? "web" : "mobile";
}
