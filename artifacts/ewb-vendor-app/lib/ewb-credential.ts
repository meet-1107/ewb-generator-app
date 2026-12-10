import { api, ApiError } from '@/lib/api';

export type SaveResult = Awaited<ReturnType<typeof api.saveEwbCredential>>;

/**
 * Saves a portal API login. The server checks it with the portal first, which can
 * be slow: if the wait runs out, the saved list is checked before calling it a failure.
 */
export async function saveEwbLogin(gstin: string, username: string, password: string): Promise<SaveResult> {
  // Two minutes early, in case the phone's clock is ahead of the server's.
  const startedAt = new Date(Date.now() - 2 * 60_000).toISOString();
  try {
    return await api.saveEwbCredential(gstin, username, password);
  } catch (error) {
    if (!(error instanceof ApiError) || (error.code !== 'timeout' && error.code !== 'offline')) throw error;
    const list = await api.ewbCredentials().catch(() => null);
    // The server trims the username and upper-cases the GSTIN; compare the same way.
    const stored = list?.credentials.find((item) => item.gstin === gstin.trim().toUpperCase() && item.username === username.trim() && item.updatedAt >= startedAt);
    if (!stored) throw error;
    return { credential: stored, checked: false, message: 'Login saved. It will be checked with the portal on your first e-way bill.' };
  }
}

/** The portal's answer in plain words. */
export function credentialError(error: unknown) {
  if (!(error instanceof ApiError)) return 'Unable to verify credentials right now. Please check your internet connection and try again.';
  if (error.code === 'credentials_invalid') return refusalText(error);
  if (error.code === 'offline') return 'Unable to verify credentials because of a network error. Please check your internet connection and try again.';
  if (error.code === 'timeout') return 'The e-way bill portal is slow right now. Please try again in a minute.';
  if (error.status === 502 || error.status === 503) return 'The credential verification service is temporarily unavailable. Please try again later.';
  if (error.code === 'bad_request') return error.message || 'Please enter your GSTIN, API username and password.';
  return error.message;
}

/**
 * A refused login: the portal's exact words, then a check for each of the three things that can be
 * wrong. The portal never says which one it is, so each line says what to look for, using the
 * server's hints (special characters, a username already refused with other passwords, …).
 */
function refusalText(error: ApiError) {
  const portal = typeof error.body['portal'] === 'string' ? (error.body['portal'] as string) : '';
  if (!portal) return error.message;
  const hints = Array.isArray(error.body['hints']) ? (error.body['hints'] as { field: string; text: string }[]) : [];
  const forField = (field: string, fallback: string) => hints.filter((hint) => hint.field === field).map((hint) => hint.text).join(' ') || fallback;
  return [
    error.message,
    ...(error.message.includes(portal) ? [] : [`Portal said: "${portal}"`]),
    'Check each one:',
    `1. API username: ${forField('username', 'The username you created on ewaybillgst.gov.in → Registration → For GSP. Not your GST portal login, not your GSTIN, not an e-mail. It is case-sensitive.')}`,
    `2. API password: ${forField('password', 'The password set for that API user (case-sensitive). Not your GST portal password.')}`,
    `3. GSP: ${forField('gsp', 'Chartered Information Systems Private Limited must be chosen for this API user.')}`,
  ].join('\n\n');
}

/** Every API username the portal accepted so far contains "_API_" (the grey part the portal adds). */
export const looksLikeApiUsername = (username: string) => /_API_/i.test(username);

/** Hint under the username box: what a full API username looks like. */
export function usernameHint(username: string) {
  if (!username.trim()) return 'Looks like ABC@2020_API_XYZ — the grey part from the portal plus your 3 letters.';
  return looksLikeApiUsername(username) ? 'Format looks right.' : 'Missing _API_. Type the full username: the grey part from the portal plus your 3 letters (e.g. ABC@2020_API_XYZ).';
}

/** The password rule that avoids most error-108 refusals (gstinapi.in: letters and digits only). */
export function passwordHint(password: string) {
  return /[^A-Za-z0-9]/.test(password)
    ? 'This password has special characters. Most error-108 login failures come from them: create the API password with letters and digits only.'
    : 'Letters and digits only. Stored encrypted on the server; never shown again.';
}
