# Gumroad sales → Airtable (n8n)

Every Gumroad sale lands in Airtable within seconds, and all past sales can be imported once.
The same sale never appears twice: rows are matched on the Gumroad sale ID (Airtable upsert),
so a retried ping or a second backfill updates the row instead of duplicating it.

## What's inside

| File | What it does |
|---|---|
| `workflows/gumroad-live.n8n.json` | Webhook for Gumroad's Ping → checks the secret key → maps the sale → upserts into Airtable (3 retries) |
| `workflows/gumroad-backfill.n8n.json` | Run once: pages through all past sales via the Gumroad API and upserts them in batches of 10 |
| `src/lib.js` | The mapping and checks, unit-tested (`node test.js`), copied verbatim into the Code nodes (`node build.js`) |

## Airtable table "Sales"

| Field | Type |
|---|---|
| Sale ID | Single line text (primary field) |
| Order number | Single line text |
| Date | Date with time |
| Email | Email |
| Name | Single line text |
| Product ID | Single line text |
| Product | Single line text |
| Amount | Currency (Gumroad sends cents; the workflow converts, $29.99 not 2999) |
| Currency | Single line text |
| Quantity | Number |
| Refunded | Checkbox |
| Test | Checkbox (Gumroad test pings) |
| Source | Single line text (`ping` or `backfill`) |

## Setup (about 15 minutes)

1. **Airtable token:** airtable.com/create/tokens → scopes `data.records:read`, `data.records:write`, access to this base.
   In n8n: Credentials → New → "Airtable Personal Access Token API" → paste.
2. **Import** both workflow files in n8n (Workflows → Import from file). In each, open the HTTP node
   "Upsert into Airtable" and select the credential.
3. **Settings** at the top of each Code node: base ID (`appXXXX…` from the Airtable URL), table name,
   and in the live workflow a long random `PING_KEY`.
4. **Activate** the live workflow and copy its production webhook URL.
5. **Gumroad:** Settings → Advanced → Ping endpoint: `<webhook URL>?key=<PING_KEY>` → "Send test ping".
   A row with `Test` ticked appears in Airtable.
6. **Backfill (optional):** Gumroad → Settings → Advanced → Applications → create an application →
   generate an access token, paste it into the backfill Code node, run once, then delete the token.

## Verify

- Test ping → one row, `Test` ticked.
- Send the test ping again → still one row (upsert), not two.
- A real purchase → row with the right amount in dollars, email, product, date.
- In n8n → Executions: a ping without the right `?key=` fails with "Refused", nothing is written.
