import { attemptsOf, einvoiceCall, ewaybillCall, gstinApiTestMode, GstinApiError, type EwbCredentials } from "../lib/gstinapi";

const istDay = (date: Date) => Math.floor((date.getTime() + 5.5 * 3_600_000) / 86_400_000);
import { CHALLAN_TYPES, computeValidity, nicDocType, SELF_CHALLAN, stateFromName, validateEwb, type EwbInput } from "../lib/validation";
import type { ActionResult, ConsolidateResult, EwbProvider, GenerateResult, Movement, ProviderContext } from "./ewb-provider";

/**
 * E-way bills through gstinapi.in (EWB_PROVIDER=gstinapi), per
 * https://www.gstinapi.in/docs:
 *
 *   POST /v1/ewaybill                  generate (NIC JSON in `payload`)
 *   POST /v1/ewaybill/update-vehicle   Part-B
 *   POST /v1/ewaybill/extend-validity  extend
 *   POST /v1/ewaybill/consolidated     consolidated e-way bill
 *   POST /v1/ewaybill/cancel           cancel
 *   POST /v1/ewaybill/credentials/test check a portal API login
 *
 * Every call carries gstin / gstin_username / password; the non-generate
 * calls take their fields at the top level in snake_case. A rejection (400)
 * or provider outage (502) is never charged by gstinapi.in, and a generate
 * retried with the same docNo returns the original bill (already_existed).
 *
 * GSTINAPI_TEST_MODE (default on) sends `test_mode: true`: fields are
 * validated but nothing reaches NIC and gstinapi.in charges nothing.
 */

// NIC master codes.
export const TRANS_MODE: Record<string, string> = { Road: "1", Rail: "2", Air: "3", Ship: "4" };
// All 45 unit quantity codes on the e-way bill master codes list; units saved before the full list ("Nos", "Kgs", "Hrs") still map.
const UQC = new Set("BAG BAL BDL BKL BOU BOX BTL BUN CAN CBM CCM CMS CTN DOZ DRM GGK GMS GRS GYD KGS KLR KME LTR MLT MTR MTS NOS OTH PAC PCS PRS QTL ROL SET SQF SQM SQY TBS TGM THD TON TUB UGS UNT YDS".split(" "));
const UNIT_ALIASES: Record<string, string> = { KG: "KGS", MTRS: "MTR", LTRS: "LTR", PC: "PCS", HRS: "OTH" };
export const qtyUnit = (unit: string) => {
  const upper = (unit ?? "").trim().toUpperCase();
  return UQC.has(upper) ? upper : UNIT_ALIASES[upper] ?? "OTH";
};
const CANCEL_REASON: Record<string, string> = { Duplicate: "1", "Order cancelled": "2", "Data entry mistake": "3", Others: "4" };
const VEHICLE_REASON: Record<string, string> = { Breakdown: "1", Transhipment: "2", Others: "3", "First time": "4" };
const EXTEND_REASON: Record<string, number> = { "Natural calamity": 1, "Law and order situation": 2, Transhipment: 4, Accident: 5, Others: 99 };

const rupees = (paise: number) => Math.round(paise) / 100;
/** YYYY-MM-DD → DD/MM/YYYY */
const nicDate = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split("-").reverse().join("/") : iso);
const stateCode = (name: string) => Number(stateFromName(name)?.code ?? 0);

/**
 * Parses NIC timestamps ("12/10/2026 11:59:00 PM", IST), NIC dates
 * ("12/10/2026" → `dateOnly` time of that day, IST) and ISO strings.
 */
export function parseNicTime(value: unknown, dateOnly: "start" | "end" = "start"): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const day = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (day) {
    const [, dd, mm, yyyy] = day;
    const [h, m, sec] = dateOnly === "end" ? [23, 59, 59] : [0, 0, 0];
    return new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), h, m, sec) - 5.5 * 3_600_000);
  }
  const nic = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(value.trim());
  if (nic) {
    const [, dd, mm, yyyy, hh, min, ss = "0", ampm] = nic;
    let hour = Number(hh) % 12;
    if (!ampm) hour = Number(hh);
    else if (ampm.toUpperCase() === "PM") hour += 12;
    return new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), hour, Number(min), Number(ss)) - 5.5 * 3_600_000);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Finds the first matching key in the response, its `data` or `result`. */
export function pick(body: Record<string, unknown>, keys: string[]): unknown {
  for (const scope of [body, body["data"], body["result"]]) {
    if (!scope || typeof scope !== "object") continue;
    for (const key of keys) {
      const value = (scope as Record<string, unknown>)[key];
      if (value !== undefined && value !== null && value !== "") return value;
    }
  }
  return undefined;
}

function failure(error: unknown): { ok: false; code: string; message: string } {
  if (error instanceof GstinApiError) {
    if (error.code === "INSUFFICIENT_CREDITS") return { ok: false, code: "PROVIDER_CREDITS", message: "The e-way bill service is temporarily unavailable. Nothing was charged; try again later." };
    if (error.code === "UNAUTHORIZED" || error.code === "NOT_CONFIGURED") return { ok: false, code: "PROVIDER_SETUP", message: "The e-way bill service is not set up correctly on the server." };
    // The portal refused the saved API login (error 108): say how to fix it, not just the code.
    const providerCode = (error.body as { error_code?: unknown } | null)?.error_code;
    if (error.status === 400 && isLoginRefusal(error.message, providerCode !== undefined ? String(providerCode) : undefined)) {
      return { ok: false, code: "LOGIN_INVALID", message: `${LOGIN_MESSAGES.invalid} Open E-way bill portal login, save the correct login, then generate again. (Portal: ${error.message})` };
    }
    // A 400 here is the filing system rejecting the document (never charged by gstinapi.in).
    const message = /distance/i.test(error.message) && /pin ?code/i.test(error.message)
      ? `${error.message} The road distance must be within 10% of the portal's own PIN-to-PIN distance; check both PIN codes and the distance.`
      : /vehicle/i.test(error.message) && /(required|mandatory|blank|enter)/i.test(error.message)
        ? `${error.message} Add the vehicle number, or enter only the transporter ID and leave the vehicle empty so the transporter adds it later (Part-B).`
        : error.message;
    return { ok: false, code: error.status === 400 ? "REJECTED" : error.code, message };
  }
  return { ok: false, code: "PROVIDER_ERROR", message: "The e-way bill service returned an unexpected error." };
}

function needCredentials(ctx: ProviderContext): EwbCredentials | { ok: false; code: string; message: string } {
  return ctx.credentials ?? { ok: false, code: "CREDENTIALS_MISSING", message: "Add your e-way bill portal API login for this GSTIN first (Account → E-way bill portal login)." };
}

/**
 * NIC refuses a distance more than 10% away from its own PIN-to-PIN figure
 * ("distance between the pincodes given is too high or low"). Sending 0 lets
 * NIC fill in its own distance, so a road distance from another source can
 * never cause a rejection. NIC cannot calculate a distance within one PIN
 * code, so there the entered figure is sent. EWB_DISTANCE=entered sends the
 * entered figure always.
 */
const sendEnteredDistance = (process.env["EWB_DISTANCE"] ?? "").trim().toLowerCase() === "entered";

export function nicDistance(input: EwbInput) {
  const from = (input.dispatch ?? input.seller).pincode.trim();
  const to = (input.shipTo ?? input.buyer).pincode.trim();
  return sendEnteredDistance || from === to ? String(Number(input.transport.distanceKm)) : "0";
}

/** The place name NIC prints ("Rajkot"): the last part of the address, else the state. */
export const placeOf = (party: { address: string; state: string }) => party.address.split(",").pop()?.trim().slice(0, 50) || party.state;

/** NIC transaction type: 1 regular, 2 bill to - ship to, 3 bill from - dispatch from, 4 both. */
export const transactionTypeOf = (input: EwbInput) => (input.dispatch ? (input.shipTo ? 4 : 3) : input.shipTo ? 2 : 1);

/** Whether the bill carries Part-B (vehicle or transport document) or leaves it to the transporter. */
export const hasPartB = (input: EwbInput) =>
  input.transport.mode === "Road" ? Boolean(input.transport.vehicleNumber.trim()) : Boolean(input.transport.docNumber?.trim());

export function buildGeneratePayload(input: EwbInput) {
  const inter = input.supplyType === "inter";
  const tax = (line: EwbInput["lines"][number]) => Math.round((line.taxablePaise * line.taxRate) / 100);
  const taxTotal = input.lines.reduce((sum, line) => sum + tax(line), 0);
  const half = Math.round(taxTotal / 2);
  // "Other value" carries the invoice's additional charges (with their GST) less its cash discount, plus
  // the round off of the rupee-rounded bill total (at most a rupee), so the portal's total invoice value
  // matches the invoice. A bigger difference is not a round off: send the exact total.
  const other = Math.round(Number(input.totals.other) || 0);
  const exact = input.totals.taxable + taxTotal + other;
  const roundOff = Math.abs(input.totals.total - exact) <= 100 ? input.totals.total - exact : 0;
  const fromState = stateCode(input.seller.state);
  // Own use, exhibition, line sales, recipient not known: the goods stay the supplier's, so the consignee is the supplier.
  const docType = nicDocType(input.documentType) ?? "INV";
  const selfChallan = docType === "CHL" && SELF_CHALLAN.has(input.challanType ?? "");
  // NIC checks the tax type against fromStateCode vs toStateCode, so toStateCode is the place of supply.
  const toState = selfChallan ? fromState : stateCode(input.placeOfSupply && stateFromName(input.placeOfSupply) ? input.placeOfSupply : input.buyer.state);
  // The goods move from the dispatch place to the delivery place; the GSTIN states stay the parties'.
  const from = input.dispatch ?? input.seller;
  const to = input.shipTo ?? input.buyer;
  const mode = TRANS_MODE[input.transport.mode] ?? "1";
  const transactionType = transactionTypeOf(input);
  return {
    supplyType: "O",
    // Invoice / bill of supply: Supply. Delivery challan: the movement chosen (job work, own use, …).
    subSupplyType: docType === "CHL" ? CHALLAN_TYPES[input.challanType ?? ""] ?? "8" : "1",
    ...(docType === "CHL" && input.challanType === "Others" ? { subSupplyDesc: (input.challanDesc ?? "").trim().slice(0, 20) } : {}),
    docType,
    docNo: input.invoiceNumber,
    docDate: nicDate(input.invoiceDate),
    fromGstin: input.seller.gstin,
    fromTrdName: input.seller.name,
    fromAddr1: from.address.slice(0, 120),
    fromPlace: placeOf(from),
    fromPincode: Number(from.pincode),
    fromStateCode: fromState,
    actFromStateCode: stateCode(from.state),
    toGstin: selfChallan ? input.seller.gstin : input.buyer.gstin || "URP",
    toTrdName: selfChallan ? input.seller.name : input.buyer.name,
    toAddr1: to.address.slice(0, 120),
    toPlace: placeOf(to),
    toPincode: Number(to.pincode),
    toStateCode: toState,
    actToStateCode: stateCode(to.state),
    transactionType,
    totalValue: rupees(input.totals.taxable),
    cgstValue: inter ? 0 : rupees(half),
    sgstValue: inter ? 0 : rupees(taxTotal - half),
    igstValue: inter ? rupees(taxTotal) : 0,
    cessValue: 0,
    cessNonAdvolValue: 0,
    otherValue: rupees(other + roundOff),
    totInvValue: rupees(exact + roundOff),
    transporterId: input.transport.transporterId.trim().toUpperCase(),
    transporterName: input.transport.transporterName,
    transDistance: nicDistance(input),
    // Part-B left for the transporter: NIC wants the mode and vehicle blank, else it asks for a vehicle number.
    ...(!hasPartB(input)
      ? { transMode: "", vehicleNo: "", transDocNo: "", transDocDate: "" }
      : mode === "1"
        ? { transMode: mode, vehicleNo: input.transport.vehicleNumber.replace(/[\s-]/g, "").toUpperCase(), vehicleType: input.transport.vehicleType === "odc" ? "O" : "R" }
        : { transMode: mode, transDocNo: input.transport.docNumber ?? "", transDocDate: nicDate(input.transport.docDate ?? "") }),
    itemList: input.lines
      .filter((line) => line.description.trim() && line.taxablePaise > 0)
      .map((line) => ({
        productName: line.description.slice(0, 100),
        productDesc: line.description.slice(0, 100),
        hsnCode: Number(line.hsn),
        quantity: Number(line.quantity),
        qtyUnit: qtyUnit(line.unit),
        taxableAmount: rupees(line.taxablePaise),
        cgstRate: inter ? 0 : line.taxRate / 2,
        sgstRate: inter ? 0 : line.taxRate / 2,
        igstRate: inter ? line.taxRate : 0,
        cessRate: 0,
      })),
  };
}

export class GstinApiEwbProvider implements EwbProvider {
  readonly id = "gstinapi";
  readonly label = gstinApiTestMode ? "gstinapi.in (test mode — not sent to NIC)" : "gstinapi.in (live NIC e-way bill system)";
  readonly sandbox = gstinApiTestMode;
  readonly needsCredentials = true;

  validate(input: EwbInput) {
    return validateEwb(input);
  }

  async generate(input: EwbInput, ctx: ProviderContext): Promise<GenerateResult> {
    const { issues } = this.validate(input);
    if (issues.length) return { ok: false, code: "VALIDATION_FAILED", message: "Some fields need fixing before submission.", issues };
    const credentials = needCredentials(ctx);
    if ("ok" in credentials) return { ...credentials, issues: [] };
    let body: Record<string, unknown>;
    try {
      // Safe to retry: the same docNo returns the original bill (already_existed).
      body = await ewaybillCall("", credentials, { payload: buildGeneratePayload(input) }, { retries: 2 });
    } catch (error) {
      const failed = failure(error);
      // NIC does not say which line's HSN it refused: list them so the user knows what to check.
      if (/invalid\s+hsn/i.test(failed.message)) {
        const codes = [...new Set(input.lines.filter((line) => line.description.trim() && line.taxablePaise > 0).map((line) => `${line.hsn} (${line.description.trim().slice(0, 30)})`))];
        failed.message = `${failed.message} The portal does not recognise one of these HSN codes: ${codes.join(", ")}. Correct it in Products and on the invoice, then try again.`;
      }
      return { ...failed, issues: [] };
    }
    const ewbNumber = String(pick(body, ["ewaybill_no", "ewayBillNo", "ewbNo"]) ?? "");
    if (!ewbNumber) return { ok: false, code: "NO_NUMBER", message: "The provider did not return an e-way bill number.", issues: [] };
    const now = new Date();
    const stamped = parseNicTime(pick(body, ["ewaybill_date", "ewayBillDate"]));
    // ewaybill_date may be date-only; never place generation before today's midnight or in the future.
    const generatedAt = stamped && stamped.getTime() <= now.getTime() && now.getTime() - stamped.getTime() < 86_400_000 ? now : stamped ?? now;
    // When 0 km is sent NIC fills in its own distance; its reply may carry it, or an alert naming it.
    const reported = pick(body, ["distance", "trans_distance", "transDistance"]);
    const alert = pick(body, ["alert", "info"]);
    // Only a number that follows the word "distance" (e.g. "Distance between these two pincodes is 13").
    const fromAlert = typeof alert === "string" ? /distance\D{0,60}?(\d{1,4})\b/i.exec(alert)?.[1] : undefined;
    const nicKm = Number(reported ?? fromAlert ?? 0) || undefined;
    // No validity in the reply: work it out from the distance NIC used (it can differ from the entered one).
    const fallback = computeValidity(generatedAt, nicKm ?? Number(input.transport.distanceKm), input.transport.vehicleType);
    const validUntil = parseNicTime(pick(body, ["valid_upto", "validUpto"]), "end") ?? fallback.validUntil;
    return {
      ok: true,
      providerBillId: ewbNumber,
      ewbNumber,
      generatedAt,
      validUntil,
      // NIC days are calendar days in IST: made at 10:00, valid to 23:59 the next day = 1 day.
      validityDays: Math.max(1, istDay(validUntil) - istDay(generatedAt)),
      partBPending: !hasPartB(input),
      ...(nicKm ? { distanceKm: nicKm } : {}),
      ...(pick(body, ["already_existed", "alreadyExisted"]) === true ? { alreadyExisted: true } : {}),
      ...(attemptsOf(body) > 1 ? { afterRetry: true } : {}),
    };
  }

  async cancel({ ewbNumber, generatedAt, reason }: { ewbNumber: string; generatedAt: Date; reason: string }, ctx: ProviderContext): Promise<ActionResult> {
    if (Date.now() - generatedAt.getTime() > 24 * 3_600_000) {
      return { ok: false, code: "CANCEL_WINDOW", message: "An e-way bill can be cancelled only within 24 hours of generation." };
    }
    const credentials = needCredentials(ctx);
    if ("ok" in credentials) return credentials;
    try {
      await ewaybillCall("/cancel", credentials, { ewaybill_no: ewbNumber, cancel_reason_code: CANCEL_REASON[reason] ?? "4", cancel_remark: reason.slice(0, 50) });
      return { ok: true };
    } catch (error) {
      // An earlier cancel whose reply was lost already went through: the bill is cancelled.
      if (error instanceof GstinApiError && error.status === 400 && /already\s+(been\s+)?cancel/i.test(error.message)) return { ok: true };
      return failure(error);
    }
  }

  async updateVehicle(args: { ewbNumber: string; vehicleNumber: string; reason: string } & Movement, ctx: ProviderContext): Promise<ActionResult> {
    const credentials = needCredentials(ctx);
    if ("ok" in credentials) return credentials;
    const mode = TRANS_MODE[args.transMode] ?? "1";
    try {
      const body = await ewaybillCall("/update-vehicle", credentials, {
        ewaybill_no: args.ewbNumber,
        vehicle_no: args.vehicleNumber,
        from_place: args.fromPlace.slice(0, 50),
        from_state: stateCode(args.fromState),
        reason_code: VEHICLE_REASON[args.reason] ?? "3",
        reason_remark: args.reason.slice(0, 50),
        trans_mode: mode,
        ...(mode !== "1" && args.transDocNo ? { trans_doc_no: args.transDocNo, trans_doc_date: nicDate(args.transDocDate ?? "") } : {}),
      });
      const validUntil = parseNicTime(pick(body, ["valid_upto", "validUpto"]), "end");
      return { ok: true, ...(validUntil ? { validUntil } : {}) };
    } catch (error) {
      return failure(error);
    }
  }

  async extend(args: { ewbNumber: string; validUntil: Date; distanceKm: number; remainingKm: number; reason: string; vehicleNumber?: string; fromPincode?: string } & Movement, ctx: ProviderContext): Promise<ActionResult> {
    const credentials = needCredentials(ctx);
    if ("ok" in credentials) return credentials;
    if (!/^[1-9]\d{5}$/.test(args.fromPincode ?? "")) return { ok: false, code: "PINCODE_REQUIRED", message: "Enter the 6-digit PIN code of the current place." };
    const mode = TRANS_MODE[args.transMode] ?? "1";
    try {
      const body = await ewaybillCall("/extend-validity", credentials, {
        ewaybill_no: args.ewbNumber,
        from_place: args.fromPlace.slice(0, 50),
        from_state: stateCode(args.fromState),
        from_pincode: Number(args.fromPincode),
        remaining_distance: args.remainingKm,
        extension_reason_code: EXTEND_REASON[args.reason] ?? 99,
        extension_remark: args.reason.slice(0, 50),
        consignment_status: "M",
        trans_mode: mode,
        ...(args.vehicleNumber ? { vehicle_no: args.vehicleNumber } : {}),
        ...(mode !== "1" && args.transDocNo ? { trans_doc_no: args.transDocNo, trans_doc_date: nicDate(args.transDocDate ?? "") } : {}),
      });
      return { ok: true, validUntil: parseNicTime(pick(body, ["valid_upto", "validUpto"]), "end") ?? computeValidity(new Date(), args.remainingKm).validUntil };
    } catch (error) {
      return failure(error);
    }
  }

  async consolidate(args: { ewbNumbers: string[]; vehicleNumber: string } & Movement, ctx: ProviderContext): Promise<ConsolidateResult> {
    const credentials = needCredentials(ctx);
    if ("ok" in credentials) return credentials;
    const mode = TRANS_MODE[args.transMode] ?? "1";
    try {
      const body = await ewaybillCall("/consolidated", credentials, {
        ewaybill_nos: args.ewbNumbers,
        from_place: args.fromPlace.slice(0, 50),
        from_state: stateCode(args.fromState),
        trans_mode: mode,
        ...(mode === "1" ? { vehicle_no: args.vehicleNumber } : { trans_doc_no: args.transDocNo ?? "", trans_doc_date: nicDate(args.transDocDate ?? "") }),
      });
      const cewbNumber = String(pick(body, ["consolidated_ewaybill_no", "cEwbNo"]) ?? "");
      if (!cewbNumber) return { ok: false, code: "NO_NUMBER", message: "The provider did not return a consolidated e-way bill number." };
      return { ok: true, cewbNumber, generatedAt: parseNicTime(pick(body, ["consolidated_ewaybill_date", "cEWBDate"])) ?? new Date() };
    } catch (error) {
      return failure(error);
    }
  }
}

/**
 * Words the portal uses when the username or password itself is wrong. Anything else
 * (session / token errors, "try again", busy, check limits) is a passing problem: the
 * login is saved unchecked rather than refused, so a correct login is never turned away.
 */
const BAD_LOGIN = /invalid\s+(user|login|credential|password|gsp|api)|incorrect\s+(user|password|credential)|wrong\s+(user|password)|(user\s*name|username|user\s*id|password)\s+(is\s+)?(invalid|incorrect|wrong|not\s+valid|does\s+not\s+match|mismatch)|authentication\s+failed|not\s+(a\s+)?(registered|authori[sz]ed)\s+(gsp|api)?\s*user|user\s+(does\s+not|doesn't)\s+exist|account\s+(is\s+)?(locked|blocked|suspended)/i;
const PASSING = /try\s+(again|after)|later|timeout|timed\s+out|busy|unavailable|temporar|rate\s*limit|too\s+many|server\s+error|internal\s+error/i;
const UNCHECKED = "Could not check the login right now; it was saved and will be checked on first use.";

/** What users are told, by what the portal answered (shared by the login check and bill generation). */
export const LOGIN_MESSAGES = {
  invalid: "Your e-way bill API username or password is not accepted. These are NOT your GST portal login: create them on ewaybillgst.gov.in → Registration → For GSP → Chartered Information Systems Private Limited, and type the password exactly as you set it there (capital and small letters count).",
  rateLimited: "The government login service allows only 3 checks per GSTIN every 15 minutes, so this login could not be checked now. It is saved and will be checked on your first e-way bill. If that bill fails with a login error, wait 15 minutes and save the login again.",
  unavailable: "The login check service is not answering right now. Your login is saved and will be checked on your first e-way bill.",
  network: "Could not reach the login check service. Your login is saved and will be checked on your first e-way bill.",
  verified: "Login verified with the e-way bill portal. You can generate e-way bills now.",
};

/** The portal refused the API login itself (error 108 "Invalid login credentials", INVALID_LOGIN, wrong GSP…). */
export function isLoginRefusal(message: string, code?: string) {
  return code === "108" || /\b108\b/.test(message) || /invalid[\s_]+login/i.test(message) || isBadLogin(message);
}

/** True only when the portal clearly says the login itself is wrong. */
export function isBadLogin(message: string) {
  return BAD_LOGIN.test(message) && !PASSING.test(message);
}

/** Checks a portal API login with gstinapi.in: the e-way bill API user, or the e-invoice one (free; limited to 3 per GSTIN per 15 min). */
export async function testCredentials(credentials: EwbCredentials, kind: "ewaybill" | "einvoice" = "ewaybill"): Promise<{ valid: boolean | null; message: string; rateLimited?: boolean; detail?: string }> {
  try {
    // Kept short: a slow portal must not keep the user waiting. A login that cannot be
    // checked in time is saved anyway and checked on first use.
    const body = kind === "einvoice"
      ? await einvoiceCall("/credentials/test", credentials, {}, { testMode: false, timeoutMs: 25_000 })
      : await ewaybillCall("/credentials/test", credentials, {}, { testMode: false, timeoutMs: 25_000 });
    // The answer may carry `valid` at the top or under `data` (the API log reads both too).
    const data = (body["data"] && typeof body["data"] === "object" ? body["data"] : {}) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const message = text(body["message"]) || text(data["message"]) || text(body["error"]) || text(data["error"]);
    const code = body["error_code"] ?? data["error_code"];
    const detail = code !== undefined ? `${message} (code ${String(code)})` : message;
    const noVerdict = body["valid"] === undefined && data["valid"] === undefined;
    if (body["valid"] === true || data["valid"] === true || (noVerdict && body["success"] === true)) return { valid: true, message: LOGIN_MESSAGES.verified };
    if (body["valid"] === false || data["valid"] === false) {
      // gstinapi.in answers HTTP 200 with valid:false when the portal refuses the login: trust it
      // (whatever its wording), unless it plainly says to try again later.
      if (message && PASSING.test(message) && !isLoginRefusal(message, code !== undefined ? String(code) : undefined)) return { valid: null, message: UNCHECKED, detail };
      return { valid: false, message: LOGIN_MESSAGES.invalid, detail: detail || "INVALID_LOGIN" };
    }
    // An answer without a clear yes/no (empty or unreadable body) proves nothing.
    return { valid: null, message: UNCHECKED };
  } catch (error) {
    if (error instanceof GstinApiError && error.code === "RATE_LIMITED") return { valid: null, rateLimited: true, message: LOGIN_MESSAGES.rateLimited };
    if (error instanceof GstinApiError && error.code === "PROVIDER_UNAVAILABLE") return { valid: null, message: LOGIN_MESSAGES.unavailable };
    if (error instanceof GstinApiError && (error.code === "TIMEOUT" || error.code === "NETWORK")) return { valid: null, message: LOGIN_MESSAGES.network };
    // A 400 is a refusal only when it says the login is wrong; other 400s are portal hiccups.
    if (error instanceof GstinApiError && error.status === 400) return isLoginRefusal(error.message) ? { valid: false, message: LOGIN_MESSAGES.invalid, detail: error.message } : { valid: null, message: UNCHECKED, detail: error.message };
    throw error;
  }
}
