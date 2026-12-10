import { withDoc, listDocs } from "./store";

/**
 * Paying by UPI to the owner's own UPI ID (QR in the app). The bank does not tell us about such a
 * payment, so the user sends the 12-digit UTR from their UPI app and an admin approves it after
 * seeing the money arrive; approval credits the wallet the same way as an online payment.
 * Set UPI_ID (and UPI_NAME) to offer it; leave UPI_ID empty to hide it.
 */
export function upiPayee(): { id: string; name: string } | null {
  const id = process.env["UPI_ID"]?.trim();
  return id ? { id, name: process.env["UPI_NAME"]?.trim() || "E-Way Easy" } : null;
}

/** One claimed UPI payment, kept by its UTR so a UTR can be used only once. */
export type UpiClaim = {
  utr: string;
  uid: string;
  purchaseId: string;
  credits: number;
  amountPaise: number;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  note?: string;
};

export const UTR_PATTERN = /^\d{12}$/;

/** Records a new claim; false when this UTR was already used (by anyone). */
export async function createClaim(claim: UpiClaim): Promise<boolean> {
  return withDoc<UpiClaim, boolean>("upi_claims", claim.utr, (current) => (current ? { next: current, result: false } : { next: claim, result: true }));
}

/** Sets a pending claim's decision; returns the claim as it was, or null when it is not pending. */
export async function decideClaim(utr: string, status: "approved" | "rejected", by: string, note?: string): Promise<UpiClaim | null> {
  return withDoc<UpiClaim, UpiClaim | null>("upi_claims", utr, (current) => {
    if (!current || current.status !== "pending") return { next: current, result: null };
    const next: UpiClaim = { ...current, status, decidedAt: new Date().toISOString(), decidedBy: by, ...(note ? { note } : {}) };
    return { next, result: current };
  });
}

export async function listClaims(): Promise<UpiClaim[]> {
  return (await listDocs<UpiClaim>("upi_claims")).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
