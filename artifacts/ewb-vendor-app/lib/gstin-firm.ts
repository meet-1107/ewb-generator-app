import { api } from '@/lib/api';
import { businessNameOf, type Business } from '@/lib/domain';

export type FirmDetails = { name: string; address: string; pincode: string };

/** The firm behind a GSTIN from the GST record (free lookup); null when it cannot be fetched. */
export async function fetchFirmDetails(gstin: string): Promise<FirmDetails | null> {
  try {
    const { gstin: details } = await api.verifyGstin(gstin.trim().toUpperCase());
    const name = businessNameOf(details);
    return name ? { name, address: details.address, pincode: details.pincode } : null;
  } catch {
    return null;
  }
}

/** The business with `gstin`'s registration carrying `firm` (name shown in the GSTIN picker too). */
export function withFirm(business: Business, gstin: string, firm: FirmDetails): Business {
  return {
    ...business,
    gstRegistrations: (business.gstRegistrations ?? []).map((item) => (item.gstin.toUpperCase() === gstin.toUpperCase() ? { ...item, ...firm, displayName: firm.name } : item)),
  };
}
