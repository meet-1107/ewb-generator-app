import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";

/**
 * GSTIN verification as deployed (no GSTIN_FREE_LOOKUPS, no GST_LOOKUPS_PER_DAY): every lookup is free, for up to
 * 100 new parties and 100 new transporters an account a day; the next day (Indian time) starts at 0 again.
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
/** GSTINs the GST network does not know. */
const missing = new Set<string>();
const gstin = (n: number) => withCheckDigit(`24AAAAA${String(n).padStart(4, "0")}A1Z`);

before(async () => {
  gstinServer = createServer((req, res) => {
    const id = /^\/v1\/gstin\/(.+)$/.exec(req.url ?? "")?.[1] ?? "";
    res.setHeader("content-type", "application/json");
    if (missing.has(id)) {
      res.statusCode = 404;
      return res.end(JSON.stringify({ success: false, error: { code: "NOT_FOUND", message: "Not found" } }));
    }
    res.end(JSON.stringify({ success: true, gstin: id, data: { gstin: id, legal_name: "TEST TRADERS", trade_name: "TEST TRADERS", status: "Active", state_code: "24", address: "Rajkot", pincode: "360001" } }));
  });
  await new Promise<void>((resolve) => gstinServer.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    DATA_DIR: mkdtempSync(path.join(tmpdir(), "ewb-gstin-daily-")),
    GSTINAPI_KEY: "gak_daily_test",
    GSTINAPI_BASE_URL: `http://127.0.0.1:${(gstinServer.address() as AddressInfo).port}`,
    WALLET_START_CREDITS: "3",
  });
  delete process.env["GSTIN_FREE_LOOKUPS"];
  delete process.env["GST_LOOKUPS_PER_DAY"];
  delete process.env["FIREBASE_PROJECT_ID"];
  const { default: app } = await import("../src/app");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
after(() => { mock.timers.reset(); server?.close(); gstinServer?.close(); });

const verify = async (workspace: string, id: string, extra: Record<string, unknown> = {}) => {
  const response = await fetch(`${base}/gstin/verify`, { method: "POST", headers: { "content-type": "application/json", "x-workspace-id": workspace }, body: JSON.stringify({ gstin: id, ...extra }) });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
};
const walletOf = async (workspace: string) => (await (await fetch(`${base}/wallet`, { headers: { "x-workspace-id": workspace } })).json()) as Record<string, any>;
const transporter = { for: "transporter" };

describe("the daily limit of new GSTINs", () => {
  const user = "gstin-daily-user";

  it("fetches 100 new parties a day free, then says the day's limit is reached", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-25T06:00:00Z") });
    missing.add(gstin(900));
    assert.equal((await verify(user, gstin(900))).status, 404);
    for (let n = 1; n <= 100; n++) {
      const { status, body } = await verify(user, gstin(n));
      assert.equal(status, 200, `lookup ${n} (a failed one is not counted): ${JSON.stringify(body)}`);
      assert.equal(body.gstin.legalName, "TEST TRADERS");
      assert.equal(body.charged, 0);
      assert.equal("freeLeft" in body, false, "older apps show a freeLeft of null as a limit");
    }
    const over = await verify(user, gstin(101));
    assert.deepEqual([over.status, over.body.error, over.body.limit], [429, "daily_limit", 100]);
    assert.match(over.body.message, /100 new parties were fetched today/);
    assert.equal((await verify(user, gstin(5))).status, 200, "one fetched before still fills in");
  });

  it("counts 100 new transporters a day apart from the parties", async () => {
    for (let n = 201; n <= 300; n++) assert.equal((await verify(user, gstin(n), transporter)).status, 200, `transporter ${n}`);
    const over = await verify(user, gstin(301), transporter);
    assert.deepEqual([over.status, over.body.error], [429, "daily_limit"]);
    assert.match(over.body.message, /100 new transporters were fetched today/);
  });

  it("does not limit GSTINs another account fetched, nor other accounts", async () => {
    assert.equal((await verify("gstin-daily-other", gstin(101))).status, 200);
    assert.equal((await verify(user, gstin(101))).status, 200, "known now: not a new fetch");
    assert.equal((await verify(user, gstin(102))).status, 429);
  });

  it("starts again the next day in India, and never uses credits", async () => {
    mock.timers.setTime(Date.parse("2026-12-25T18:29:00Z"));
    assert.equal((await verify(user, gstin(102))).status, 429, "23:59 in India");
    mock.timers.setTime(Date.parse("2026-12-25T18:31:00Z"));
    assert.equal((await verify(user, gstin(102))).status, 200, "00:01 the next day");
    assert.equal((await verify(user, gstin(301), transporter)).status, 200);
    const wallet = await walletOf(user);
    assert.equal(wallet.balance, 3);
    assert.equal(wallet.gstPerDay, 100);
    assert.equal("gstLookups" in wallet, false);
  });
});
