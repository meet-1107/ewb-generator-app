import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, describe, it } from "node:test";

/** Documents per day in the admin panel: what is counted, on which India-time day, and for whom. */
let dailyDocuments: typeof import("../src/lib/admin-data").dailyDocuments;

before(async () => {
  process.env["DATA_DIR"] = mkdtempSync(path.join(tmpdir(), "ewb-daily-docs-"));
  ({ dailyDocuments } = await import("../src/lib/admin-data"));
});

const invoice = (id: string, createdAt: string, extra: Record<string, unknown> = {}, deleted = false) =>
  [id, { updatedAt: createdAt, deleted, data: { createdAt, ...extra } }] as const;

function workspace(parts: { invoices?: (readonly [string, unknown])[]; ewbs?: Record<string, unknown>[]; einvoices?: Record<string, unknown>[] }) {
  return {
    sync: { invoices: Object.fromEntries(parts.invoices ?? []) },
    ewbs: Object.fromEntries((parts.ewbs ?? []).map((ewb, i) => [`e${i}`, ewb])),
    einvoices: Object.fromEntries((parts.einvoices ?? []).map((einv, i) => [`i${i}`, einv])),
  };
}

describe("documents per day", () => {
  it("counts sales invoices, e-way bills and real IRNs per India-time day and per account", () => {
    const snap = {
      users: [
        { uid: "u1", email: "a@example.com", name: "Asha", businessName: "Asha Traders", gstin: "24AAAAA0000A1Z5" },
        { uid: "u2", email: "b@example.com", name: "Bala", businessName: "Bala Steel", gstin: null },
      ],
      workspaces: new Map<string, unknown>([
        ["u1", workspace({
          invoices: [
            // 19:00 UTC on 18 Dec is 00:30 on 19 Dec in India.
            invoice("a", "2026-12-18T19:00:00.000Z"),
            invoice("b", "2026-12-19T05:00:00.000Z", { documentType: "Credit note" }),
            invoice("c", "2026-12-19T06:00:00.000Z", { kind: "purchase" }),
            invoice("d", "2026-12-19T07:00:00.000Z", { status: "draft" }),
            invoice("e", "2026-12-19T08:00:00.000Z", {}, true),
            invoice("f", "2026-12-19T09:00:00.000Z", { unsaved: true }),
          ],
          ewbs: [{ generatedAt: "2026-12-19T10:00:00.000Z" }, { generatedAt: "2026-12-20T04:00:00.000Z", status: "cancelled" }],
          einvoices: [
            { state: "generated", irn: "IRN1", createdAt: "2026-12-19T10:00:00.000Z", completedAt: "2026-12-19T10:00:05.000Z" },
            { state: "cancelled", irn: "IRN2", createdAt: "2026-12-20T04:00:00.000Z", completedAt: "2026-12-20T04:00:03.000Z" },
            { state: "generated", irn: "TEST", testMode: true, createdAt: "2026-12-19T11:00:00.000Z", completedAt: "2026-12-19T11:00:01.000Z" },
            { state: "rejected", createdAt: "2026-12-19T12:00:00.000Z" },
          ],
        })],
        ["u2", workspace({ invoices: [invoice("x", "2026-12-20T05:00:00.000Z")], ewbs: [{ generatedAt: "2026-11-01T05:00:00.000Z" }] })],
      ]),
    };
    const data = dailyDocuments({ from: "2026-12-18T18:30:00.000Z", to: "2026-12-20T18:29:59.999Z" }, snap as never);

    assert.deepEqual(data.days.map((row) => row.day), ["2026-12-19", "2026-12-20"]);
    assert.deepEqual(data.days[0], { day: "2026-12-19", invoices: 2, ewbs: 1, einvoices: 1, users: 1 });
    assert.deepEqual(data.days[1], { day: "2026-12-20", invoices: 1, ewbs: 1, einvoices: 1, users: 2 });
    assert.deepEqual({ invoices: data.summary.invoices, ewbs: data.summary.ewbs, einvoices: data.summary.einvoices, users: data.summary.users }, { invoices: 3, ewbs: 2, einvoices: 2, users: 2 });

    const asha19 = data.users.find((row) => row.uid === "u1" && row.day === "2026-12-19");
    assert.equal(asha19?.businessName, "Asha Traders");
    assert.deepEqual([asha19?.invoices, asha19?.ewbs, asha19?.einvoices], [2, 1, 1]);
    const bala20 = data.users.find((row) => row.uid === "u2" && row.day === "2026-12-20");
    assert.deepEqual([bala20?.invoices, bala20?.ewbs, bala20?.einvoices, bala20?.email], [1, 0, 0, "b@example.com"]);
    // Newest day first.
    assert.equal(data.users[0]?.day, "2026-12-20");
  });
});
