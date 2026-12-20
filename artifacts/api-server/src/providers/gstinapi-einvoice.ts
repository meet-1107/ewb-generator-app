import { attemptsOf, einvoiceCall, einvoiceTestMode, GstinApiError, type EwbCredentials } from "../lib/gstinapi";
import { computeValidity, gstinProblem, stateFromName, validateEwb, type EwbInput, type FieldIssue } from "../lib/validation";
import { hasPartB, isLoginRefusal, nicDistance, parseNicTime, pick, placeOf, qtyUnit, TRANS_MODE } from "./gstinapi-ewb-provider";

/**
 * E-invoices (IRN) through gstinapi.in, POST /v1/einvoice: the NIC e-invoice JSON (INV-01, version 1.1)
 * goes in `payload`. With `EwbDtls` in it the portal makes the e-way bill in the same call; when it
 * refuses only the e-way bill, the IRN is still made (`ewaybill_status: "failed"`).
 *
 * Every amount here is in paise until it is written into the payload, in rupees.
 */

/** A line as the invoice prints it: `grossPaise` is quantity × rate, `taxablePaise` what is left after every discount. */
export type EinvoiceLine = EwbInput["lines"][number] & { grossPaise: number; unitPricePaise?: number; service?: boolean };
/** An additional charge (freight, packing…): a taxable service, so it goes on the e-invoice as an item with its SAC code. */
export type EinvoiceCharge = { name: string; sac: string; grossPaise: number; taxablePaise: number; taxRate: number };
export type EinvoiceInput = Omit<EwbInput, "lines"> & {
  lines: EinvoiceLine[];
  charges?: EinvoiceCharge[];
  /** Credit / debit note: the invoice it is issued against. */
  refInvoiceNumber?: string;
  refInvoiceDate?: string;
  /** Consignee at the delivery place, when not the buyer. */
  shipToName?: string;
  shipToGstin?: string;
};

export type EinvoiceDocType = "INV" | "CRN" | "DBN";

/** The e-invoice document type of an invoice: tax invoices and their credit and debit notes only. */
export function einvoiceDocType(documentType: string): EinvoiceDocType | null {
  const type = (documentType || "Tax invoice").trim().toLowerCase();
  if (type === "tax invoice") return "INV";
  if (type === "credit note") return "CRN";
  if (type === "debit note") return "DBN";
  return null;
}

/** gstinapi.in's own transaction type for the document. */
const TXN_TYPE: Record<EinvoiceDocType, string> = { INV: "INV", CRN: "CDN", DBN: "DBN" };

const rupees = (paise: number) => Math.round(paise) / 100;
const round3 = (value: number) => Math.round(value * 1000) / 1000;
/** YYYY-MM-DD → DD/MM/YYYY */
const nicDate = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split("-").reverse().join("/") : iso);
const stateCode = (name: string) => stateFromName(name)?.code ?? "";
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
/** The portal's document number: up to 16 characters, letters, digits, / and -, not starting with 0, / or -. */
export const EINVOICE_DOC_NO = /^[A-Za-z1-9][A-Za-z0-9/-]{0,15}$/;

function address(text: string) {
  const line = flat(text);
  return { Addr1: line.slice(0, 100), ...(line.length > 100 ? { Addr2: line.slice(100, 200) } : {}) };
}

/** The place the portal prints (3 to 50 characters): the address's last part, else the state. */
function location(party: { address: string; state: string }) {
  const place = placeOf(party);
  return (place.length >= 3 ? place : stateFromName(party.state)?.name ?? party.state).slice(0, 50);
}

type Item = { description: string; hsn: string; service: boolean; quantity?: number; unit?: string; unitPricePaise?: number; grossPaise: number; taxablePaise: number; taxRate: number };

function itemsOf(input: EinvoiceInput): Item[] {
  const lines = input.lines
    .filter((line) => line.description.trim() && line.taxablePaise > 0)
    .map((line) => {
      const quantity = Number(line.quantity);
      return {
        description: line.description.trim(),
        hsn: line.hsn.trim(),
        service: line.service ?? line.hsn.trim().startsWith("99"),
        ...(quantity > 0 ? { quantity, unit: qtyUnit(line.unit) } : {}),
        ...(line.unitPricePaise !== undefined ? { unitPricePaise: line.unitPricePaise } : {}),
        grossPaise: Math.max(line.grossPaise, line.taxablePaise),
        taxablePaise: line.taxablePaise,
        taxRate: line.taxRate,
      };
    });
  const charges = (input.charges ?? [])
    .filter((charge) => charge.taxablePaise > 0)
    // Quantity 1, so the item's total is its unit price times its quantity like every other item.
    .map((charge) => ({ description: charge.name.trim() || "Other charges", hsn: charge.sac.trim(), service: true, quantity: 1, grossPaise: Math.max(charge.grossPaise, charge.taxablePaise), taxablePaise: charge.taxablePaise, taxRate: charge.taxRate }));
  return [...lines, ...charges];
}

/** What would stop the portal from accepting this e-invoice, found before any call is made. */
export function einvoiceIssues(input: EinvoiceInput, withEwb: boolean): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const sectionOf = (field: string): FieldIssue["section"] =>
    field.startsWith("seller") ? "seller" : field.startsWith("buyer") ? "buyer" : field.startsWith("lines") || field.startsWith("charges") ? "items" : field === "transport" ? "transport" : "invoice";
  const add = (field: string, message: string) => issues.push({ field, section: sectionOf(field), message });
  const docType = einvoiceDocType(input.documentType);
  if (!docType) add("documentType", "E-invoices are made only for tax invoices, credit notes and debit notes.");
  if (!EINVOICE_DOC_NO.test(input.invoiceNumber.trim())) {
    add("invoiceNumber", "For an e-invoice the number can have up to 16 letters, digits, / and -, and cannot start with 0, / or -.");
  }
  const seller = gstinProblem(input.seller.gstin);
  if (seller) add("sellerGstin", `Your GSTIN: ${seller}`);
  const buyer = input.buyer.gstin && input.buyer.gstin !== "URP" ? gstinProblem(input.buyer.gstin) : "E-invoices are only for buyers with a GSTIN (B2B). This buyer has none.";
  if (buyer) add("buyerGstin", buyer.startsWith("E-invoices") ? buyer : `Buyer GSTIN: ${buyer}`);
  else if (input.buyer.gstin === input.seller.gstin) add("buyerGstin", "The buyer's GSTIN is your own GSTIN.");
  for (const [field, party, who] of [["seller", input.seller, "Your"], ["buyer", input.buyer, "The buyer's"]] as const) {
    if (flat(party.name).length < 3) add(`${field}Name`, `${who} name needs at least 3 characters.`);
    if (!flat(party.address)) add(`${field}Address`, `${who} address is missing.`);
    if (!/^[1-9]\d{5}$/.test(party.pincode.trim())) add(`${field}Pincode`, `${who} PIN code must be 6 digits.`);
    if (!stateCode(party.state)) add(`${field}State`, `${who} state is missing.`);
  }
  const items = itemsOf(input);
  if (!items.length) add("lines", "Add at least one item with a value.");
  input.lines.forEach((line, index) => {
    if (!line.description.trim() || line.taxablePaise <= 0) return;
    if (!/^\d{4,8}$/.test(line.hsn.trim())) add(`lines.${index}.hsn`, `Item ${index + 1} (${line.description.trim().slice(0, 30)}): the HSN code must have 4 to 8 digits.`);
  });
  (input.charges ?? []).forEach((charge, index) => {
    if (charge.taxablePaise <= 0) return;
    if (!/^99\d{2,6}$/.test(charge.sac.trim())) add(`charges.${index}.sac`, `${charge.name.trim() || "Additional charge"}: add its SAC code (4 to 8 digits, starting with 99).`);
  });
  if (items.length > 1000) add("lines", "An e-invoice can have at most 1000 items.");
  if (docType && docType !== "INV" && input.refInvoiceNumber?.trim() && !input.refInvoiceDate?.trim()) add("refInvoiceDate", "Add the date of the original invoice.");
  if (withEwb) {
    if (docType !== "INV") add("transport", "The e-way bill can be made with the e-invoice only for a tax invoice.");
    else if (!input.transport.transporterId.trim() && !hasPartB(input as unknown as EwbInput)) add("transport", "For the e-way bill, add the vehicle number or the transporter ID.");
    else for (const issue of validateEwb(input as unknown as EwbInput).issues) issues.push(issue);
  }
  return issues;
}

/** The NIC e-invoice JSON (INV-01 version 1.1) for `input`, with the e-way bill details when `withEwb`. */
export function buildEinvoicePayload(input: EinvoiceInput, withEwb: boolean) {
  const inter = input.supplyType === "inter";
  const docType = einvoiceDocType(input.documentType) ?? "INV";
  let assessable = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  const itemList = itemsOf(input).map((item, index) => {
    // Half and half within the state, each rounded the same way, so CGST always equals SGST.
    const half = inter ? 0 : Math.round((item.taxablePaise * item.taxRate) / 200);
    const integrated = inter ? Math.round((item.taxablePaise * item.taxRate) / 100) : 0;
    assessable += item.taxablePaise;
    cgst += half;
    sgst += half;
    igst += integrated;
    const gross = item.grossPaise;
    // The printed rate when it gives the line's amount (within a rupee), else the amount over the quantity.
    const unitPrice = item.quantity
      ? item.unitPricePaise !== undefined && Math.abs(item.unitPricePaise * item.quantity - gross) <= 100 ? rupees(item.unitPricePaise) : round3(gross / 100 / item.quantity)
      : rupees(gross);
    return {
      SlNo: String(index + 1),
      PrdDesc: item.description.slice(0, 300),
      IsServc: item.service ? "Y" : "N",
      HsnCd: item.hsn,
      ...(item.quantity && !item.service ? { Qty: round3(item.quantity), Unit: item.unit } : item.quantity ? { Qty: round3(item.quantity) } : {}),
      UnitPrice: unitPrice,
      TotAmt: rupees(gross),
      Discount: rupees(gross - item.taxablePaise),
      AssAmt: rupees(item.taxablePaise),
      GstRt: item.taxRate,
      IgstAmt: rupees(integrated),
      CgstAmt: rupees(half),
      SgstAmt: rupees(half),
      TotItemVal: rupees(item.taxablePaise + 2 * half + integrated),
    };
  });
  // The invoice's own total is rounded to the rupee: the difference is the round off (never more than a rupee here).
  const exact = assessable + cgst + sgst + igst;
  const roundOff = Math.abs(input.totals.total - exact) <= 100 ? input.totals.total - exact : 0;
  const seller = input.seller;
  const buyer = input.buyer;
  const pos = stateCode(input.placeOfSupply && stateFromName(input.placeOfSupply) ? input.placeOfSupply : buyer.state);
  const mode = TRANS_MODE[input.transport.mode] ?? "1";
  const transport = input.transport;
  return {
    Version: "1.1",
    TranDtls: { TaxSch: "GST", SupTyp: "B2B", RegRev: "N", IgstOnIntra: "N" },
    DocDtls: { Typ: docType, No: input.invoiceNumber.trim(), Dt: nicDate(input.invoiceDate) },
    SellerDtls: { Gstin: seller.gstin, LglNm: flat(seller.name).slice(0, 100), ...address(seller.address), Loc: location(seller), Pin: Number(seller.pincode), Stcd: stateCode(seller.state) },
    BuyerDtls: { Gstin: buyer.gstin, LglNm: flat(buyer.name).slice(0, 100), Pos: pos, ...address(buyer.address), Loc: location(buyer), Pin: Number(buyer.pincode), Stcd: stateCode(buyer.state) },
    ...(input.dispatch
      ? { DispDtls: { Nm: flat(seller.name).slice(0, 100), ...address(input.dispatch.address), Loc: location(input.dispatch), Pin: Number(input.dispatch.pincode), Stcd: stateCode(input.dispatch.state) } }
      : {}),
    ...(input.shipTo
      ? {
          ShipDtls: {
            ...(input.shipToGstin?.trim() ? { Gstin: input.shipToGstin.trim().toUpperCase() } : {}),
            LglNm: flat(input.shipToName?.trim() || buyer.name).slice(0, 100),
            ...address(input.shipTo.address),
            Loc: location(input.shipTo),
            Pin: Number(input.shipTo.pincode),
            Stcd: stateCode(input.shipTo.state),
          },
        }
      : {}),
    ItemList: itemList,
    ValDtls: {
      AssVal: rupees(assessable),
      CgstVal: rupees(cgst),
      SgstVal: rupees(sgst),
      IgstVal: rupees(igst),
      CesVal: 0,
      StCesVal: 0,
      Discount: 0,
      OthChrg: 0,
      RndOffAmt: rupees(roundOff),
      TotInvVal: rupees(exact + roundOff),
    },
    ...(docType !== "INV" && input.refInvoiceNumber?.trim()
      ? { RefDtls: { PrecDocDtls: [{ InvNo: input.refInvoiceNumber.trim().slice(0, 16), InvDt: nicDate(input.refInvoiceDate?.trim() ?? "") }] } }
      : {}),
    ...(withEwb
      ? {
          EwbDtls: {
            ...(transport.transporterId.trim() ? { TransId: transport.transporterId.trim().toUpperCase() } : {}),
            ...(flat(transport.transporterName).length >= 3 ? { TransName: flat(transport.transporterName).slice(0, 100) } : {}),
            // 0 lets the portal work out the road distance between the PIN codes.
            Distance: Number(nicDistance(input as unknown as EwbInput)) || 0,
            ...(!hasPartB(input as unknown as EwbInput)
              ? {}
              : mode === "1"
                ? { TransMode: mode, VehNo: transport.vehicleNumber.replace(/[\s-]/g, "").toUpperCase(), VehType: transport.vehicleType === "odc" ? "O" : "R" }
                : { TransMode: mode, TransDocNo: (transport.docNumber ?? "").trim().slice(0, 15), TransDocDt: nicDate(transport.docDate ?? "") }),
          },
        }
      : {}),
  };
}

export type EinvoiceEwb =
  | { status: "generated"; ewbNumber: string; generatedAt: Date; validUntil: Date; validityDays: number; distanceKm?: number }
  | { status: "failed"; message: string }
  | { status: "not_requested" };

export type EinvoiceResult =
  | { ok: true; irn: string; ackNo: string; ackDate: string; signedQr?: string; qrImage?: string; alreadyExisted: boolean; afterRetry: boolean; testMode: boolean; ewb: EinvoiceEwb }
  | { ok: false; code: string; message: string };

export const EINVOICE_LOGIN_INVALID =
  "Your e-invoice API username or password is not accepted. Use the API login made for our GSP, not your GST portal login. If you have none that works, create one on einvoice1.gst.gov.in → API Registration → Create API User → Through GSP → Chartered Information Systems Private Limited, then save it in E-invoice.";

/** When the e-invoice portal refuses the e-way bill API login that e-invoices tried first. */
export const EWB_LOGIN_NOT_FOR_EINVOICE = (gstin: string) =>
  `The e-invoice portal did not accept your e-way bill API login for ${gstin}, so this GSTIN needs its own e-invoice API login. Create it on einvoice1.gst.gov.in → API Registration → Create API User → Through GSP → Chartered Information Systems Private Limited, then save it in E-invoice.`;

function failure(error: unknown): { ok: false; code: string; message: string } {
  if (error instanceof GstinApiError) {
    if (error.code === "INSUFFICIENT_CREDITS") return { ok: false, code: "PROVIDER_CREDITS", message: "The e-invoice service is temporarily unavailable. Nothing was charged; try again later." };
    if (error.code === "UNAUTHORIZED" || error.code === "NOT_CONFIGURED") return { ok: false, code: "PROVIDER_SETUP", message: "The e-invoice service is not set up correctly on the server." };
    const providerCode = (error.body as { error_code?: unknown } | null)?.error_code;
    if (error.status === 400 && isLoginRefusal(error.message, providerCode !== undefined ? String(providerCode) : undefined)) {
      return { ok: false, code: "LOGIN_INVALID", message: `${EINVOICE_LOGIN_INVALID} (Portal: ${error.message})` };
    }
    // A 400 is the portal refusing the document (never charged by gstinapi.in).
    return { ok: false, code: error.status === 400 ? "REJECTED" : error.code, message: error.message };
  }
  return { ok: false, code: "PROVIDER_ERROR", message: "The e-invoice service returned an unexpected error." };
}

/** NIC e-invoice times are "2026-12-18 10:30:00" in IST; e-way bill style ones are handled by parseNicTime. */
function istTime(value: unknown, dateOnly: "start" | "end" = "start"): Date | null {
  const match = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim()) : null;
  if (match) {
    const [, yyyy, mm, dd, hh, min, ss = "0"] = match;
    return new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(min), Number(ss)) - 5.5 * 3_600_000);
  }
  return parseNicTime(value, dateOnly);
}

const text = (value: unknown) => (value === undefined || value === null ? "" : String(value));

/** Asks the portal for the IRN (and the e-way bill when `withEwb`). Safe to repeat: a repeat returns the IRN already made. */
export async function generateEinvoice(input: EinvoiceInput, credentials: EwbCredentials, withEwb: boolean): Promise<EinvoiceResult> {
  const docType = einvoiceDocType(input.documentType) ?? "INV";
  let body: Record<string, unknown>;
  try {
    body = await einvoiceCall("", credentials, { payload: buildEinvoicePayload(input, withEwb), txn_type: TXN_TYPE[docType] }, { retries: 2 });
  } catch (error) {
    const failed = failure(error);
    if (/invalid\s+hsn|hsn\s+code/i.test(failed.message)) {
      const codes = [...new Set(itemsOf(input).map((item) => `${item.hsn} (${item.description.slice(0, 30)})`))];
      failed.message = `${failed.message} Check these HSN/SAC codes: ${codes.join(", ")}.`;
    }
    return failed;
  }
  const irn = text(pick(body, ["irn", "Irn"]));
  if (!irn) return { ok: false, code: "NO_NUMBER", message: "The provider did not return an IRN." };
  const status = text(pick(body, ["ewaybill_status"])) || (pick(body, ["ewaybill_no", "EwbNo"]) ? "generated" : "not_requested");
  let ewb: EinvoiceEwb = { status: "not_requested" };
  const ewbNumber = text(pick(body, ["ewaybill_no", "EwbNo"]));
  if (status === "generated" && ewbNumber) {
    const now = new Date();
    const stamped = istTime(pick(body, ["ewaybill_date", "EwbDt"]));
    const generatedAt = stamped && stamped.getTime() <= now.getTime() && now.getTime() - stamped.getTime() < 86_400_000 ? stamped : now;
    const reported = Number(pick(body, ["ewaybill_distance_km", "distance_km"])) || undefined;
    const fallback = computeValidity(generatedAt, reported ?? Number(input.transport.distanceKm), input.transport.vehicleType);
    const validUntil = istTime(pick(body, ["ewaybill_valid_upto", "EwbValidTill"]), "end") ?? fallback.validUntil;
    const istDay = (date: Date) => Math.floor((date.getTime() + 5.5 * 3_600_000) / 86_400_000);
    ewb = { status: "generated", ewbNumber, generatedAt, validUntil, validityDays: Math.max(1, istDay(validUntil) - istDay(generatedAt)), ...(reported ? { distanceKm: reported } : {}) };
  } else if (withEwb) {
    const error = pick(body, ["ewaybill_error"]) as { message?: unknown; details?: { message?: unknown }[] } | string | undefined;
    const said = typeof error === "string" ? error : [text(error?.message), ...(error?.details ?? []).map((detail) => text(detail.message))].filter(Boolean).join(" ");
    const fix = text(pick(body, ["fix"]));
    ewb = { status: "failed", message: [said || "The portal did not make the e-way bill.", fix].filter(Boolean).join(" ") };
  }
  // gstinapi.in sends the signed QR's content in qr_code_image (text to draw as a QR code, not a picture).
  // A picture (a PNG, as base64 or a data URL) is kept as one, in case a response ever carries it.
  const qr = text(pick(body, ["qr_code_image", "qr_image"]));
  const picture = /^(data:image\/|iVBOR)/.test(qr);
  const signedQr = text(pick(body, ["signed_qr_code", "SignedQRCode", "signed_qr"])) || (picture ? "" : qr);
  return {
    ok: true,
    irn,
    ackNo: text(pick(body, ["ack_no", "AckNo"])),
    ackDate: text(pick(body, ["ack_date", "AckDt"])),
    ...(signedQr ? { signedQr } : {}),
    ...(picture ? { qrImage: qr } : {}),
    alreadyExisted: pick(body, ["already_existed"]) === true,
    afterRetry: attemptsOf(body) > 1,
    testMode: pick(body, ["test_mode"]) === true || einvoiceTestMode(),
    ewb,
  };
}

/** NIC's reasons for cancelling an IRN, by its code. */
export const EINVOICE_CANCEL_REASONS = { "1": "Duplicate", "2": "Data entry mistake", "3": "Order cancelled", "4": "Other" } as const;
export type EinvoiceCancelReason = keyof typeof EINVOICE_CANCEL_REASONS;
export type EinvoiceCancelResult = { ok: true; cancelDate: string; alreadyCancelled: boolean } | { ok: false; code: string; message: string };

/**
 * Cancels an IRN. The portal allows it within 24 hours of the IRN, and not while the e-way bill made
 * with it is active. Safe to repeat: an IRN already cancelled comes back cancelled, not charged again.
 * `testMode`: the IRN was a test one, so its cancel is a test call too (nothing reaches the portal).
 */
export async function cancelEinvoice(credentials: EwbCredentials, irn: string, reason: EinvoiceCancelReason, remark: string, testMode: boolean): Promise<EinvoiceCancelResult> {
  try {
    const body = await einvoiceCall("/cancel", credentials, { irn, cancel_reason: reason, cancel_remark: remark }, { testMode, retries: 2, timeoutMs: 45_000 });
    return { ok: true, cancelDate: text(pick(body, ["cancel_date", "CancelDate"])), alreadyCancelled: pick(body, ["already_cancelled"]) === true };
  } catch (error) {
    return failure(error);
  }
}
