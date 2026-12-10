import { randomBytes } from "node:crypto";
import { projectId } from "./auth";

/**
 * The Firebase Authentication calls behind e-mail code sign-in and "sign out
 * everywhere" (Admin SDK). Replaceable in tests with `setAuthAdmin`.
 *
 * createCustomToken signs with the runtime service account: on Cloud Functions
 * that account needs roles/iam.serviceAccountTokenCreator on itself (and the
 * IAM Credentials API enabled) so it can sign blobs.
 */
export type AuthAdminUser = { uid: string; email: string | null; emailVerified: boolean; disabled: boolean };

export interface AuthAdmin {
  getUserByEmail(email: string): Promise<AuthAdminUser | null>;
  /** Creates a user with a verified email; returns null when that email already has an account (a race). */
  createUser(email: string): Promise<AuthAdminUser | null>;
  /**
   * Marks an unverified account's email verified after its owner proved the inbox,
   * and replaces its password and ends its sessions: whoever registered the email
   * without verifying it (possibly not the owner) must not keep a way in.
   */
  claimUnverified(uid: string): Promise<void>;
  createCustomToken(uid: string): Promise<string>;
  revokeRefreshTokens(uid: string): Promise<void>;
}

async function auth() {
  if (!projectId) throw new Error("FIREBASE_PROJECT_ID is not set.");
  const [{ getAuth }, { firebaseApp }] = await Promise.all([import("firebase-admin/auth"), import("./firebase")]);
  return getAuth(firebaseApp());
}

const code = (error: unknown) => (error as { code?: string }).code;
const toUser = (user: { uid: string; email?: string; emailVerified: boolean; disabled: boolean }): AuthAdminUser => ({ uid: user.uid, email: user.email ?? null, emailVerified: user.emailVerified, disabled: user.disabled });

const firebaseAuthAdmin: AuthAdmin = {
  async getUserByEmail(email) {
    try {
      return toUser(await (await auth()).getUserByEmail(email));
    } catch (error) {
      if (code(error) === "auth/user-not-found") return null;
      throw error;
    }
  },
  async createUser(email) {
    try {
      return toUser(await (await auth()).createUser({ email, emailVerified: true }));
    } catch (error) {
      if (code(error) === "auth/email-already-exists") return null;
      throw error;
    }
  },
  async claimUnverified(uid) {
    const admin = await auth();
    await admin.updateUser(uid, { emailVerified: true, password: randomBytes(24).toString("base64url") });
    await admin.revokeRefreshTokens(uid);
  },
  async createCustomToken(uid) {
    return (await auth()).createCustomToken(uid);
  },
  async revokeRefreshTokens(uid) {
    await (await auth()).revokeRefreshTokens(uid);
  },
};

let current: AuthAdmin = firebaseAuthAdmin;

export function authAdmin() {
  return current;
}

/** Tests only: replace the Firebase Admin calls. */
export function setAuthAdmin(next: AuthAdmin) {
  current = next;
}
