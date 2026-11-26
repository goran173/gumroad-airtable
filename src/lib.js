// Gumroad sales -> Airtable. Pure functions, tested in test.js and copied verbatim into the
// n8n Code nodes by build.js, so the workflow runs exactly the code that was tested.

/** Gumroad sends prices in cents ("2999"); Airtable gets 29.99. */
function toAmount(cents) {
  const n = Number(cents);
  return Number.isFinite(n) ? Math.round(n) / 100 : null;
}

function toBool(v) {
  return v === true || v === "true" || v === 1 || v === "1";
}

function toIso(v) {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

/** One Gumroad Ping (or resource-subscription "sale" event) -> one Airtable record. */
function mapPing(b) {
  return {
    "Sale ID": String(b.sale_id),
    "Order number": b.order_number != null ? String(b.order_number) : null,
    Date: toIso(b.sale_timestamp),
    Email: b.email || b.purchaser_email || null,
    Name: b.full_name || null,
    "Product ID": b.product_id || b.short_product_id || null,
    Product: b.product_name || null,
    Amount: toAmount(b.price),
    Currency: b.currency ? String(b.currency).toUpperCase() : null,
    Quantity: b.quantity != null ? Number(b.quantity) : 1,
    Refunded: toBool(b.refunded),
    Test: toBool(b.test),
    Source: "ping",
  };
}

/** One sale from GET https://api.gumroad.com/v2/sales -> the same record shape (used by the backfill). */
function mapApiSale(s) {
  return {
    "Sale ID": String(s.id),
    "Order number": s.order_id != null ? String(s.order_id) : null,
    Date: toIso(s.created_at),
    Email: s.email || s.purchase_email || null,
    Name: s.full_name || null,
    "Product ID": s.product_id || null,
    Product: s.product_name || null,
    Amount: toAmount(s.price),
    Currency: s.currency ? String(s.currency).toUpperCase() : null,
    Quantity: s.quantity != null ? Number(s.quantity) : 1,
    Refunded: toBool(s.refunded),
    Test: false,
    Source: "backfill",
  };
}

/** Empty fields are left out so an update never wipes a value Airtable already has. */
function clean(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined && v !== "") out[k] = v;
  return out;
}

/** Airtable upsert: the same sale twice (a retried ping, a backfill) updates the row instead of duplicating it. */
function upsertBody(records) {
  return {
    performUpsert: { fieldsToMergeOn: ["Sale ID"] },
    typecast: true,
    records: records.map((f) => ({ fields: clean(f) })),
  };
}

/** Airtable accepts at most 10 records per request. */
function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** The ping URL carries ?key=...; anything else posting to the webhook is refused. */
function checkKey(query, secret) {
  if (!secret) return true;
  return Boolean(query) && query.key === secret;
}

/** Pages through all sales via the Gumroad API. `get` is n8n's this.helpers.httpRequest (or a fake in tests). */
async function fetchAllSales(get, accessToken, after) {
  const sales = [];
  let pageKey = null;
  for (let page = 0; page < 1000; page++) {
    const qs = { access_token: accessToken };
    if (after) qs.after = after;
    if (pageKey) qs.page_key = pageKey;
    const res = await get({ method: "GET", url: "https://api.gumroad.com/v2/sales", qs, json: true });
    if (!res || res.success === false) throw new Error("Gumroad API refused the request (check the access token)");
    sales.push(...(res.sales || []));
    pageKey = res.next_page_key || null;
    if (!pageKey) break;
  }
  return sales;
}

module.exports = { toAmount, toBool, toIso, mapPing, mapApiSale, clean, upsertBody, chunk, checkKey, fetchAllSales };
