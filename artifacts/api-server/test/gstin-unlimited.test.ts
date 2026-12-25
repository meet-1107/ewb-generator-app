import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

/**
 * GSTIN verification with no GSTIN_FREE_LOOKUPS set (as deployed): every lookup is free however many an account
 * makes, and no count of free ones is sent, which the app would show as a limit.
 */
let server: Server;
let gstinServer: Server;
let base = "";

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
function withCheckDigit(first14: string) {
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = CHARS.indexOf(first14[index]!) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return first14 + CHARS[(36 - (sum % 36)) % 36];
}
const gstin = (n: number) => withCheckDigit(`24AAAAA${String(n).padStart(4, "0")}A1Z`);

before(async () => {
  gstinServer = createServer((req, res) => {
    const id = /^\/v1\/gstin\/(.+)$/.exec(req.url ?? "")?.[1] ?? "";
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ success: true, gstin: id, data: { gstin: id, legal_name: "TEST TRADERS", trade_name: "TEST TRADERS", status: "Active", state_code: "24", address: "Rajkot", pincode: "360001" } }));
  });
  await new Promise<void>((resolve) => gstinServer.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    DATA_DIR: mkdtempSync(path.join(tmpdir(), "ewb-gstin-unlimited-")),
    GSTINAPI_KEY: "gak_unlimited_test",
    GSTINAPI_BASE_URL: `http://127.0.0.1:${(gstinServer.address() as AddressInfo).port}`,
    WALLET_START_CREDITS: "3",
  });
  delete process.env["GSTIN_FREE_LOOKUPS"];
  delete process.env["FIREBASE_PROJECT_ID"];
  const { default: app } = await import("../src/app");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(() => { server?.close(); gstinServer?.close(); });

describe("GSTIN verification without a limit", () => {
  it("fetches the details of 30 new parties free, with no credits used and no free count sent", async () => {
    const headers = { "content-type": "application/json", "x-workspace-id": "gstin-unlimited-user" };
    for (let n = 1; n <= 30; n++) {
      const response = await fetch(`${base}/gstin/verify`, { method: "POST", headers, body: JSON.stringify({ gstin: gstin(n) }) });
      const body = (await response.json()) as Record<string, any>;
      assert.equal(response.status, 200, `lookup ${n}: ${JSON.stringify(body)}`);
      assert.equal(body.gstin.legalName, "TEST TRADERS");
      assert.equal(body.charged, 0);
      assert.equal("freeLeft" in body, false, "older apps show a freeLeft of null as a limit");
    }
    const wallet = (await (await fetch(`${base}/wallet`, { headers })).json()) as Record<string, any>;
    assert.equal(wallet.balance, 3);
    assert.equal("gstLookups" in wallet, false);
  });
});
