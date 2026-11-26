// Offline tests: the mapping, the upsert body, pagination, and the generated n8n Code nodes
// themselves (run in a sandbox with a fake $input and a fake this.helpers.httpRequest).
//   node test.js
const assert = require("assert");
const vm = require("vm");
const fs = require("fs");
const path = require("path");
const lib = require("./src/lib");
const { liveCode, backfillCode } = require("./build");

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); console.log(`  PASS  ${name}`); pass++; }
  catch (e) { console.log(`  FAIL  ${name}\n        ${e.message}`); fail++; }
}

// What Gumroad posts on a sale (form fields arrive as strings).
const PING = {
  sale_id: "FO8TXN-H2qGXwAoKsOH_7Q==",
  sale_timestamp: "2026-11-26T10:15:00Z",
  order_number: "524459935",
  seller_id: "seller123",
  product_id: "qwerty12==",
  product_permalink: "https://example.gumroad.com/l/ebook",
  product_name: "The Calm Inbox (eBook)",
  email: "buyer@example.com",
  full_name: "Jane Doe",
  price: "2999",
  currency: "usd",
  quantity: "1",
  refunded: "false",
  test: "true",
};

// Runs a Code node script the way n8n does: async function body, $input in scope, this.helpers bound.
async function runCodeNode(code, items, helpers = {}) {
  const ctx = vm.createContext({ $input: { all: () => items }, helpers, console });
  const wrapped = `(async function () {\n${code}\n}).call({ helpers })`;
  return vm.runInContext(wrapped, ctx);
}

(async () => {
  console.log("Mapping");

  await check("a ping becomes a clean Airtable record", () => {
    const r = lib.mapPing(PING);
    assert.strictEqual(r["Sale ID"], PING.sale_id);
    assert.strictEqual(r.Amount, 29.99);
    assert.strictEqual(r.Currency, "USD");
    assert.strictEqual(r.Date, "2026-11-26T10:15:00.000Z");
    assert.strictEqual(r.Email, "buyer@example.com");
    assert.strictEqual(r.Quantity, 1);
    assert.strictEqual(r.Refunded, false);
    assert.strictEqual(r.Test, true);
  });

  await check("odd values do not break the record", () => {
    const r = lib.mapPing({ sale_id: 123, price: "abc", sale_timestamp: "not a date" });
    assert.strictEqual(r["Sale ID"], "123");
    assert.strictEqual(r.Amount, null);
    assert.strictEqual(r.Date, null);
    const body = lib.upsertBody([r]);
    assert.ok(!("Amount" in body.records[0].fields) && !("Date" in body.records[0].fields), "empty fields are dropped");
  });

  await check("upsert merges on Sale ID, so retries and backfills never duplicate", () => {
    const body = lib.upsertBody([lib.mapPing(PING)]);
    assert.deepStrictEqual(body.performUpsert, { fieldsToMergeOn: ["Sale ID"] });
    assert.strictEqual(body.typecast, true);
    assert.strictEqual(body.records.length, 1);
  });

  await check("an API sale maps to the same shape", () => {
    const r = lib.mapApiSale({ id: "abc==", email: "a@b.c", created_at: "2026-01-02T03:04:05Z", product_id: "p1", product_name: "X", price: 1000, refunded: true, quantity: 2 });
    assert.strictEqual(r["Sale ID"], "abc==");
    assert.strictEqual(r.Amount, 10);
    assert.strictEqual(r.Refunded, true);
    assert.strictEqual(r.Quantity, 2);
    assert.strictEqual(r.Source, "backfill");
  });

  await check("batches of at most 10 records", () => {
    const parts = lib.chunk(Array.from({ length: 23 }, (_, i) => i), 10);
    assert.deepStrictEqual(parts.map((p) => p.length), [10, 10, 3]);
  });

  await check("the ping key is required when set", () => {
    assert.ok(lib.checkKey({ key: "s3cret" }, "s3cret"));
    assert.ok(!lib.checkKey({ key: "nope" }, "s3cret"));
    assert.ok(!lib.checkKey({}, "s3cret"));
    assert.ok(lib.checkKey({}, ""));
  });

  await check("pagination follows next_page_key until the end", async () => {
    const calls = [];
    const get = async (o) => {
      calls.push(o.qs.page_key || "first");
      if (!o.qs.page_key) return { success: true, sales: [{ id: 1 }, { id: 2 }], next_page_key: "p2" };
      if (o.qs.page_key === "p2") return { success: true, sales: [{ id: 3 }], next_page_key: null };
      throw new Error("unexpected page");
    };
    const sales = await lib.fetchAllSales(get, "tok", "2026-01-01");
    assert.deepStrictEqual(sales.map((s) => s.id), [1, 2, 3]);
    assert.deepStrictEqual(calls, ["first", "p2"]);
  });

  await check("a refused token stops the backfill with a clear error", async () => {
    await assert.rejects(lib.fetchAllSales(async () => ({ success: false }), "bad"), /access token/);
  });

  console.log("Generated n8n Code nodes");

  const live = liveCode.replace("'CHANGE-ME-LONG-RANDOM'", "'k1'").replace("'appXXXXXXXXXXXXXX'", "'appBASE'");

  await check("live node: a real ping produces one Airtable upsert request", async () => {
    const out = await runCodeNode(live, [{ json: { query: { key: "k1" }, body: PING } }]);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].json.url, "https://api.airtable.com/v0/appBASE/Sales");
    assert.strictEqual(out[0].json.body.records[0].fields.Email, "buyer@example.com");
  });

  await check("live node: a call without the key is refused", async () => {
    await assert.rejects(runCodeNode(live, [{ json: { query: {}, body: PING } }]), /key/);
  });

  await check("live node: a request without sale_id is refused", async () => {
    await assert.rejects(runCodeNode(live, [{ json: { query: { key: "k1" }, body: { foo: 1 } } }]), /sale_id/);
  });

  await check("backfill node: 23 sales across two pages become 3 Airtable requests", async () => {
    const pages = {
      first: { success: true, sales: Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, price: 500 })), next_page_key: "k2" },
      k2: { success: true, sales: Array.from({ length: 3 }, (_, i) => ({ id: `t${i}`, price: 700 })), next_page_key: null },
    };
    const helpers = { httpRequest: async (o) => pages[o.qs.page_key || "first"] };
    const code = backfillCode.replace("'PASTE-TOKEN'", "'tok'").replace("'appXXXXXXXXXXXXXX'", "'appBASE'");
    const out = await runCodeNode(code, [{ json: {} }], helpers);
    // Array.from: the sandbox returns arrays from another realm.
    assert.deepStrictEqual(Array.from(out, (o) => o.json.body.records.length), [10, 10, 3]);
    assert.strictEqual(out[2].json.body.records[0].fields.Amount, 7);
  });

  await check("workflow files are valid n8n exports with all nodes connected", () => {
    for (const f of ["gumroad-live.n8n.json", "gumroad-backfill.n8n.json"]) {
      const w = JSON.parse(fs.readFileSync(path.join(__dirname, "workflows", f), "utf8"));
      assert.strictEqual(w.nodes.length, 3, f);
      const names = new Set(w.nodes.map((n) => n.name));
      for (const [from, c] of Object.entries(w.connections)) {
        assert.ok(names.has(from), `${f}: ${from}`);
        assert.ok(names.has(c.main[0][0].node), `${f}: ${c.main[0][0].node}`);
      }
      const http = w.nodes.find((n) => n.type === "n8n-nodes-base.httpRequest");
      assert.strictEqual(http.parameters.method, "PATCH");
      assert.strictEqual(http.retryOnFail, true);
    }
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
