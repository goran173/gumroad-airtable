// Builds the two n8n workflows from src/lib.js, so the Code nodes contain exactly the tested code.
//   node build.js   ->   workflows/gumroad-live.n8n.json, workflows/gumroad-backfill.n8n.json
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const lib = require("./src/lib");

const fn = (...names) => names.map((n) => lib[n].toString()).join("\n\n");
const id = () => crypto.randomUUID();

const AIRTABLE_NODE = (x, y) => ({
  parameters: {
    method: "PATCH",
    url: "={{ $json.url }}",
    authentication: "predefinedCredentialType",
    nodeCredentialType: "airtableTokenApi",
    sendBody: true,
    specifyBody: "json",
    jsonBody: "={{ JSON.stringify($json.body) }}",
    options: { batching: { batch: { batchSize: 1, batchInterval: 250 } } },
  },
  id: id(),
  name: "Upsert into Airtable",
  type: "n8n-nodes-base.httpRequest",
  typeVersion: 4.2,
  position: [x, y],
  retryOnFail: true,
  maxTries: 3,
  waitBetweenTries: 3000,
  credentials: { airtableTokenApi: { id: "", name: "Airtable token" } },
});

const CONFIG = `// ---- Settings: fill these in once ----
const AIRTABLE_BASE_ID = 'appXXXXXXXXXXXXXX';   // from the Airtable URL: airtable.com/appXXXX/...
const AIRTABLE_TABLE = 'Sales';                  // table name
`;

const liveCode = `${CONFIG}const PING_KEY = 'CHANGE-ME-LONG-RANDOM';        // also in the Gumroad ping URL: ...?key=<this>

${fn("toAmount", "toBool", "toIso", "mapPing", "clean", "upsertBody", "checkKey")}

const url = 'https://api.airtable.com/v0/' + AIRTABLE_BASE_ID + '/' + encodeURIComponent(AIRTABLE_TABLE);
const out = [];
for (const item of $input.all()) {
  const query = item.json.query || {};
  const body = item.json.body || {};
  if (!checkKey(query, PING_KEY)) throw new Error('Refused: the ping URL has no or a wrong ?key=');
  if (!body.sale_id) throw new Error('Not a Gumroad sale (no sale_id in the request)');
  out.push({ json: { url, body: upsertBody([mapPing(body)]) } });
}
return out;
`;

const backfillCode = `${CONFIG}const GUMROAD_ACCESS_TOKEN = 'PASTE-TOKEN';      // Gumroad > Settings > Advanced > Applications; delete after the run
const SALES_AFTER = '';                            // optional, e.g. '2026-01-01'; empty = all sales

${fn("toAmount", "toBool", "toIso", "mapApiSale", "clean", "upsertBody", "chunk", "fetchAllSales")}

const get = (opts) => this.helpers.httpRequest(opts);
const sales = await fetchAllSales(get, GUMROAD_ACCESS_TOKEN, SALES_AFTER || null);
const url = 'https://api.airtable.com/v0/' + AIRTABLE_BASE_ID + '/' + encodeURIComponent(AIRTABLE_TABLE);
return chunk(sales.map(mapApiSale), 10).map((records) => ({ json: { url, body: upsertBody(records) } }));
`;

const workflow = (name, nodes, order) => ({
  name,
  nodes,
  connections: Object.fromEntries(
    order.slice(0, -1).map((from, i) => [from, { main: [[{ node: order[i + 1], type: "main", index: 0 }]] }]),
  ),
  settings: { executionOrder: "v1" },
  pinData: {},
});

const live = workflow(
  "Gumroad sales → Airtable (live)",
  [
    {
      parameters: { httpMethod: "POST", path: "gumroad-sale", responseMode: "onReceived", options: {} },
      id: id(),
      name: "Gumroad Ping",
      type: "n8n-nodes-base.webhook",
      typeVersion: 2,
      position: [0, 0],
      webhookId: id(),
    },
    { parameters: { jsCode: liveCode }, id: id(), name: "Check & map sale", type: "n8n-nodes-base.code", typeVersion: 2, position: [260, 0] },
    AIRTABLE_NODE(520, 0),
  ],
  ["Gumroad Ping", "Check & map sale", "Upsert into Airtable"],
);

const backfill = workflow(
  "Gumroad sales → Airtable (backfill, run once)",
  [
    { parameters: {}, id: id(), name: "Run backfill", type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [0, 0] },
    { parameters: { jsCode: backfillCode }, id: id(), name: "Fetch all Gumroad sales", type: "n8n-nodes-base.code", typeVersion: 2, position: [260, 0] },
    AIRTABLE_NODE(520, 0),
  ],
  ["Run backfill", "Fetch all Gumroad sales", "Upsert into Airtable"],
);

const dir = path.join(__dirname, "workflows");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "gumroad-live.n8n.json"), JSON.stringify(live, null, 2));
fs.writeFileSync(path.join(dir, "gumroad-backfill.n8n.json"), JSON.stringify(backfill, null, 2));
module.exports = { liveCode, backfillCode };
if (require.main === module) console.log("written: workflows/gumroad-live.n8n.json, workflows/gumroad-backfill.n8n.json");
