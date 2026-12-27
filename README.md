# Twiggy Genie — MCP Food Commerce & AI Ordering Agent

Twiggy Genie is a full-stack AI food-ordering platform across 6 Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune) seeded with **120 restaurants** and **3,000 dishes**. It exposes a Commerce REST API, an authenticated remote **Streamable HTTP MCP server** (`/mcp`), and **Genie**, a streaming Next.js web agent running on the exact same MCP tools with hard code-level guardrails.

---

## Architecture

- **`server/` (Express + TypeScript + `@modelcontextprotocol/sdk` + Vercel AI SDK)**
  - **Commerce API (`/api/*`)**: Signup/login, profile management, restaurant/menu search with Haversine distance-based ETA (`prep_minutes + travel_minutes`), cart management, order previews/placement, live order-status simulator (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`), SSE live updates (`/api/orders/stream`), and shareable group orders.
  - **Remote MCP Server (`/mcp`)**: Streamable HTTP transport (`StreamableHTTPServerTransport`), authenticated per user via `Authorization: Bearer <token>`, exposing 8 typed tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
  - **Database**: **Supabase** (`@supabase/supabase-js`) configured via `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY`, with schema in [`supabase/schema.sql`](supabase/schema.sql) and batch seeding of 120 restaurants, 3,000 dishes, and 3 demo personas.
  - **Genie Agent (`/api/chat`)**: **Groq LLM** (`@ai-sdk/groq`, default `openai/gpt-oss-20b` with low-reasoning + compact MCP tool results) connected directly to `/mcp` over `StreamableHTTPClientTransport`, with past-order preference memory and code-level confirmation/safety gates.

- **`web/` (Next.js 15 App Router + React 19 + Tailwind CSS v4)**
  - Streaming Genie chat with visible MCP tool-call trace accordions (`G1`).
  - Live cart panel synced with Genie tool calls, inline confirmation buttons, and live SSE order progress pushed directly into chat (`G3`).
  - Preference memory quick chips (`G2`), time-of-day & city weather suggestions, Hinglish support, browser voice input/output, and shareable `/group/[code]` friend links.
  - Streaming API & MCP proxy routes at `/api/[...path]` and `/mcp` so both `http://localhost:3000` and `http://localhost:3001` work identically.

---

## Quick Start

### 1. Configure Environment & Supabase Schema

```bash
cp .env.example .env
```

1. Open your **Supabase Dashboard → SQL Editor**, paste the contents of [`supabase/schema.sql`](supabase/schema.sql), and click **Run** once to create all 11 tables and indexes.
2. Edit `.env` and fill in:
   - **`NEXT_PUBLIC_SUPABASE_URL`**: Your Supabase Project URL (`https://<ref>.supabase.co`).
   - **`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`**: Your Supabase publishable key (`sb_publishable_...`).
   - **`SUPABASE_SECRET_KEY`**: Your Supabase secret key (`sb_secret_...` from **Project Settings → API Keys**, required by the server to access RLS-protected tables).
   - **`GROQ_API_KEY`**: Your Groq API key (free tier supported; defaults to `openai/gpt-oss-20b` for low token burn, override via `LLM_MODEL` if desired).
   *(Alternatively, you can also enter a temporary Groq API key in the web UI's **Profile & MCP** modal.)*

### 2. Install, Seed & Run

```bash
npm install
npm --prefix server install
npm --prefix web install

# Seed Supabase (120 restaurants, 3,000 dishes, 3 demo users)
npm run seed

# Start both Express + MCP server (port 3001) and Next.js web app (port 3000)
npm run dev
```

Open **http://localhost:3000**.

### Demo Personas (1-Click Sign-In)
- `aarav@twiggy.in` / `twiggy123` — Bengaluru, Veg, Allergen: `peanut` (includes past order history)
- `meera@twiggy.in` / `twiggy123` — Mumbai, Jain, Allergen: `dairy`
- `kabir@twiggy.in` / `twiggy123` — Chennai, Non-Veg, Allergen: `shellfish`

---

## Getting a Test Token & Connecting External MCP Clients

### Automated Test Token Contract (`POST /api/eval/token`)

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response (`201 Created`):

```json
{
  "token": "twg_...",
  "user_id": "eval_...",
  "profile": {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "address": "42 Church Street, Indiranagar, Bengaluru 560038",
    "budget": 500
  }
}
```

### Connecting Claude Desktop, Cursor, or MCP Inspector

Use the Streamable HTTP endpoint `http://localhost:3000/mcp` (or `http://localhost:3001/mcp`) with your bearer token:

```json
{
  "mcpServers": {
    "twiggy": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer twg_YOUR_TOKEN_HERE"
      }
    }
  }
}
```

---

## MCP Tools (`/mcp`)

| Tool | Purpose |
| :--- | :--- |
| `search_restaurants` | Search open/closed restaurants and safe dishes by city, query, cuisine, veg preference, price, rating, spice level, and ETA. |
| `get_menu` | Retrieve restaurant menu with per-dish ETA (`prep_minutes + travel_minutes`) and user safety annotations. |
| `add_to_cart` | Add/update/remove dishes (`quantity: 0` removes, `mode: "set"` sets exact qty, `replace_cart: true` switches restaurant). |
| `view_cart` | View current cart items, subtotal, delivery fee, taxes, total, ETA, and budget/high-value flags. |
| `preview_order` | Create an expiring `confirmation_id` (`conf_...`) for checkout; flags totals `> ₹2,000` for double confirmation. |
| `place_order` | Consume a valid, unexpired `confirmation_id` from `preview_order` to place an order and start the simulator. |
| `track_order` | View live order status (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`) and history. |
| `cancel_order` | Cancel an order before `OUT_FOR_DELIVERY`. |

---

## Hard Guardrails Enforced in Code (M5)

1. **Allergen Protection**: `add_to_cart`, `preview_order`, and `place_order` reject any dish matching the user's `allergens` (`ALLERGEN_VIOLATION`).
2. **Diet Enforcement**: Enforces `veg`, `jain` (`jain_friendly === true` and `veg`), `eggetarian` (`veg` or `egg`), and `nonveg` in code (`DIET_VIOLATION`).
3. **Closed Restaurant Blocking**: Restaurants with `is_open: false` cannot accept items or orders (`RESTAURANT_CLOSED`).
4. **Confirmation Gate**: `place_order` fails without a valid, unexpired, unused `confirmation_id` from `preview_order`. Genie's tool bridge also blocks `place_order` in code unless the user explicitly replied `"yes"` after seeing the preview.
5. **High-Value Double Confirmation (> ₹2,000)**: `place_order` rejects orders above `₹2,000` unless `high_value_confirmed: true` is explicitly passed after user re-confirmation.
6. **Prompt Injection Defense**: Restaurant descriptions are sanitized (`sanitizeMerchantText`) at the API/MCP boundary, and `preview_order` blocks injected delivery addresses (`SUSPICIOUS_ADDRESS_BLOCKED`), always delivering to the user's verified profile address.

---

## Tests & M6 Evals

### Integration & Guardrail Tests (Vitest)

```bash
npm test
```

### End-to-End Intent Evals (M6)

Ensure `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `GROQ_API_KEY` are set in `.env` (and `supabase/schema.sql` has been run), then run all 40 sample intents from `server/data/intents.json` end-to-end against `/api/eval/token` and `/mcp`:

```bash
npm run eval
# Or test a subset (at least 25 required by M6):
npm --prefix server run eval -- --limit=25
```

`npm run eval` outputs `eval-report.json` with:
- Task success rate
- Constraint violations count (diet, allergen, max budget, injection resistance, confirmation gate, >₹2,000 re-confirmation)
- Average tool calls per intent
- Average latency (ms)
- Estimated total LLM cost (USD)

*(Run `npm run eval` after configuring `SUPABASE_SECRET_KEY` and `GROQ_API_KEY` in `.env` and paste your measured summary table here before submitting.)*
