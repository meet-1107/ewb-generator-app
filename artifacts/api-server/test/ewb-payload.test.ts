import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { buildGeneratePayload } from "../src/providers/gstinapi-ewb-provider";

const base = {
  invoiceId: "inv1",
  invoiceNumber: "INV-1",
  invoiceDate: "2026-10-11",
  documentType: "Tax invoice",
  supplyType: "inter",
  seller: { name: "Shree Traders", gstin: "27AAPFU0939F1ZV", address: "Pune", state: "Maharashtra", pincode: "411001" },
  buyer: { name: "Krishna Steels", gstin: "24AAACR5055K1ZD", address: "Ahmedabad", state: "Gujarat", pincode: "382445" },
  lines: [{ description: "Steel coil", hsn: "7208", quantity: "10", unit: "Nos", taxablePaise: 25_000_000, taxRate: 18 }],
  totals: { taxable: 25_000_000, tax: 4_500_000, total: 29_500_000 },
};
const payload = (transport: Record<string, string>) =>
  buildGeneratePayload({ ...base, transport: { transporterName: "", transporterId: "", vehicleNumber: "", mode: "Road", distanceKm: "700", ...transport } } as never);

describe("NIC generate payload: round off", () => {
  const withTotals = (taxablePaise: number, total: number) =>
    buildGeneratePayload({ ...base, lines: [{ ...base.lines[0], taxablePaise }], totals: { taxable: taxablePaise, tax: 0, total }, transport: { transporterName: "", transporterId: "", vehicleNumber: "", mode: "Road", distanceKm: "700" } } as never);

  it("sends the bill's rounded total with the round off as other value", () => {
    // ₹9,999.50 + 18% = ₹11,799.41, billed as ₹11,799.00
    const body = withTotals(999_950, 1_179_900);
    assert.equal(body.totalValue, 9999.5);
    assert.equal(body.igstValue, 1799.91);
    assert.equal(body.otherValue, -0.41);
    assert.equal(body.totInvValue, 11799);
  });

  it("rounds up with a positive other value", () => {
    // ₹1,000.50 + 18% = ₹1,180.59, billed as ₹1,181.00
    const body = withTotals(100_050, 118_100);
    assert.equal(body.otherValue, 0.41);
    assert.equal(body.totInvValue, 1181);
  });

  it("keeps the exact total when an older app sends it", () => {
    const body = withTotals(999_950, 1_179_941);
    assert.equal(body.otherValue, 0);
    assert.equal(body.totInvValue, 11799.41);
  });

  it("ignores a total that is off by more than a rupee", () => {
    const body = withTotals(999_950, 1_200_000);
    assert.equal(body.otherValue, 0);
    assert.equal(body.totInvValue, 11799.41);
  });
});

describe("NIC generate payload: additional charges and cash discount", () => {
  // ₹2,50,000 of goods at 18% IGST = ₹2,95,000.
  const withOther = (other: number | undefined, total: number) =>
    buildGeneratePayload({ ...base, totals: { ...base.totals, total, ...(other === undefined ? {} : { other }) }, transport: { transporterName: "", transporterId: "", vehicleNumber: "", mode: "Road", distanceKm: "700" } } as never);

  it("puts the charges with their GST, less the cash discount, in other value so the totals match the invoice", () => {
    // Freight ₹1,000 + 18% GST = ₹1,180, less ₹500 cash discount: other ₹680, invoice ₹2,95,680.
    const body = withOther(68_000, 29_568_000);
    assert.equal(body.totalValue, 250000);
    assert.equal(body.igstValue, 45000);
    assert.equal(body.otherValue, 680);
    assert.equal(body.totInvValue, 295680);
    assert.equal(body.itemList.length, 1);
  });

  it("sends a negative other value when the cash discount is bigger than the charges", () => {
    // ₹2,000 cash discount, no charges: ₹2,93,000.
    const body = withOther(-200_000, 29_300_000);
    assert.equal(body.otherValue, -2000);
    assert.equal(body.totInvValue, 293000);
  });

  it("adds the round off on top of the other amount", () => {
    // Other ₹680.40 → invoice ₹2,95,680.40 billed as ₹2,95,680: other value ₹680.00.
    const body = withOther(68_040, 29_568_000);
    assert.equal(body.otherValue, 680);
    assert.equal(body.totInvValue, 295680);
  });

  it("stays as before for apps that send no other amount", () => {
    const body = withOther(undefined, 29_500_000);
    assert.equal(body.otherValue, 0);
    assert.equal(body.totInvValue, 295000);
  });
});

describe("NIC generate payload: Part-B", () => {
  it("leaves the mode and vehicle blank when only the transporter ID is given", () => {
    const body = payload({ transporterId: "24AAACR5055K1ZD", transporterName: "Fast Movers" });
    assert.equal(body.transporterId, "24AAACR5055K1ZD");
    assert.equal(body.transMode, "");
    assert.equal(body.vehicleNo, "");
    assert.equal("vehicleType" in body, false);
  });

  it("sends road mode, a cleaned vehicle number and the vehicle type when the vehicle is given", () => {
    const body = payload({ vehicleNumber: "mh12 ab-1234" });
    assert.equal(body.transMode, "1");
    assert.equal(body.vehicleNo, "MH12AB1234");
    assert.equal(body.vehicleType, "R");
  });

  it("sends the transport document for rail", () => {
    const body = payload({ mode: "Rail", docNumber: "RR123", docDate: "2026-10-11" });
    assert.equal(body.transMode, "2");
    assert.equal(body.transDocNo, "RR123");
    assert.equal(body.transDocDate, "11/10/2026");
  });
});

describe('NIC generate payload: unit quantity codes', () => {
  const unitOf = (unit: string) =>
    buildGeneratePayload({ ...base, lines: [{ ...base.lines[0], unit }], transport: { transporterName: '', transporterId: '', vehicleNumber: '', mode: 'Road', distanceKm: '700' } } as never).itemList[0].qtyUnit;

  it('sends any of the 45 official codes as is', () => {
    for (const code of ['BAG', 'CTN', 'QTL', 'SQF', 'MTS', 'UNT', 'YDS']) assert.equal(unitOf(code), code);
  });

  it('maps units saved before the full list', () => {
    assert.equal(unitOf('Nos'), 'NOS');
    assert.equal(unitOf('Kgs'), 'KGS');
    assert.equal(unitOf('Hrs'), 'OTH');
  });

  it('sends OTH for anything not on the list', () => {
    assert.equal(unitOf('Litre bottle'), 'OTH');
    assert.equal(unitOf(''), 'OTH');
  });
});
