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
 * server's hints (a username already refused with other passwords, …).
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

/**
 * Under the API password field. Special characters are fine: every login the portal accepted had them
 * (checked 18 Dec 2026); what matters is typing it exactly as it was set on the portal.
 */
export function passwordHint(_password: string) {
  return 'Type it exactly as you set it on the portal: capital and small letters count. Stored encrypted on the server; never shown again.';
}

export type UsernameProblem = { title: string; text: string; stop: boolean };

const NOT_API = 'First create the API username and password on the e-way bill portal under Registration → For GSP, then type them here. The API username always has _API_ in it, like ABC@2020_API_XYZ. Your normal portal login, GSTIN, e-mail or mobile number does not work here.';

/**
 * What is wrong with an API username, in plain words, before one of the 3 portal checks is spent on it.
 * Every username the portal accepted so far is the grey part the portal shows (up to 10 characters),
 * then _API_, then the user's own letters. `stop`: it can never work, so it is not sent;
 * otherwise a likely mistake, sent if the user says so.
 */
export function usernameProblem(input: string): UsernameProblem | null {
  const username = input.replace(/\s/g, '');
  if (!username) return null;
  if (/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(username)) return { stop: true, title: 'This is your GSTIN', text: NOT_API };
  if (/^[^@]+@[^@]+\.[a-z]{2,}$/i.test(username)) return { stop: true, title: 'This is an e-mail address', text: NOT_API };
  if (/^(\+?91|0)?[6-9]\d{9}$/.test(username)) return { stop: true, title: 'This is a mobile number', text: NOT_API };
  const at = username.toUpperCase().indexOf('_API_');
  if (at < 0) {
    // _AI_, _AP_, -API-, API without the underscores: a typo in the part the portal adds.
    if (/API/.test(username) || /[_\-.]A[PI1l]?[_\-.]|[_\-.]AP[I1l][_\-.]/i.test(username)) return { stop: true, title: 'Check _API_ in the username', text: 'Type _API_ exactly: underscore, API in capital letters, underscore. Like ABC@2020_API_XYZ.' };
    return { stop: true, title: 'API username format is not right', text: NOT_API };
  }
  const before = username.slice(0, at);
  const after = username.slice(at + 5);
  if (!before) return { stop: true, title: 'Add the grey part before _API_', text: 'The portal shows a grey part before _API_. Type it too, exactly as shown, then _API_ and your letters.' };
  if (!after) return { stop: true, title: 'Add your letters after _API_', text: 'After _API_, type the letters you chose on the portal, like _API_XYZ.' };
  if (username.toUpperCase() === 'ABC@2020_API_XYZ') return { stop: true, title: 'This is only the example', text: 'Type your own API username from the portal.' };
  if (username.slice(at, at + 5) !== '_API_') return { stop: false, title: 'Type API in capital letters', text: 'The username is case-sensitive. The portal writes _API_ in capital letters.' };
  if (before.length > 10) return { stop: false, title: 'Check the part before _API_', text: 'It is usually at most 10 characters, copied from the grey part on the portal.' };
  return null;
}

/** The e-way bill portal's name for our GSP (lib/ewb-guide.ts: GSP_NAME). */
const GSP = 'Chartered Information Systems Private Limited';

/** The steps for the user's CA or accountant, who often makes this login: sent from the user's own WhatsApp. */
export function caMessage(gstin: string, business?: string) {
  return [
    `Please create the e-way bill API login for ${business ? `${business}, ` : ''}GSTIN ${gstin || '(my GSTIN)'}. I need it for E-Way Easy.`,
    '',
    '1. Log in at ewaybillgst.gov.in with the normal e-way bill login.',
    '2. Registration → For GSP → Send OTP (it comes to the registered mobile).',
    `3. Add/New → GSP → choose "${GSP}".`,
    '4. Username: the grey part + any 3 letters (looks like ABC@2020_API_XYZ). Password: up to 15 characters; send it to me exactly as typed (capital and small letters count).',
    '5. Tap Add, then send me the API username and password.',
    '',
    'Guide with pictures: https://ewayeasy.in/eway-bill-api-setup',
  ].join('\n');
}
