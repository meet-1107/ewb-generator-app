/**
 * "Payment successful" on Home only after a payment confirmed in this app, never from a link alone:
 * ewayeasy://?credited=N could otherwise show a payment that did not happen.
 */
let confirmed: { credits: number; at: number } | null = null;

/** Called by the wallet once the server confirmed the payment and credited it. */
export function markCreditsConfirmed(credits: number) {
  confirmed = { credits, at: Date.now() };
}

/** True when Home's `credited` matches a payment the wallet confirmed in the last few minutes. */
export function creditsConfirmed(credits: number) {
  return Boolean(confirmed && confirmed.credits === credits && Date.now() - confirmed.at < 5 * 60_000);
}
