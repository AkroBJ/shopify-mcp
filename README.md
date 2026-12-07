# Shopify MCP Server

MCP server for the Shopify Admin GraphQL API: products, variants and inventory,
orders, refunds and fulfillment, customers, collections, metafields, themes,
ShopifyQL analytics and generic Admin GraphQL access. 59 tools, tested
against the Admin API **2026-10** schema.

This is a maintained fork of [GeLi2001/shopify-mcp](https://github.com/GeLi2001/shopify-mcp)
with the open upstream pull requests and issues integrated, a security and
bug audit, Shopify MCP feature parity and a schema contract test suite. See
[CHANGES.md](CHANGES.md) for the full list of changes and
[docs/AB-TEST-REPORT.md](docs/AB-TEST-REPORT.md) for the A/B comparison with upstream.

## Features

- **Products & variants**: CRUD for products, variants and options; media from URLs; store-wide variant search by SKU/barcode with stock per location
- **Inventory**: set absolute quantities (compare-and-set) or adjust by delta, levels per location, inventory items (cost, HS code, origin)
- **Orders**: lookup by GID, ID or order name (also custom prefixes like `AK-1001`), update, cancel, close/open, mark as paid, draft orders, fulfillment, refunds that actually pay back (with `dryRun`), transactions; line items with SKU, unit price, discounts and tax lines
- **Customers**: CRUD, merge, addresses, orders per customer
- **Collections & sales channels**: list/read, create/update/delete with product selection, publish/unpublish on sales channels
- **Metafields & tags**: get/set/delete metafields on any resource, add/remove tags (also in bulk)
- **Analytics**: ShopifyQL queries (`run-shopifyql-query`), discounts
- **Themes**: list themes, read files, write files (live theme protected)
- **Generic Admin GraphQL**: `run-graphql-query` / `run-graphql-mutation` plus `introspect-admin-schema` for everything the dedicated tools don't cover
- **Agent-friendly reads**: `fields` selection, `countOnly` (exact counts), cursor pagination (`after` / `before`), sort keys and Shopify search syntax
- **Safety**: read-only mode, tool allow/deny lists, MCP tool annotations (read-only / destructive) so clients ask before risky actions, idempotency keys for inventory and refunds
- **Robust client**: timeouts, retries with backoff on throttling and 5xx, automatic token refresh for Dev Dashboard apps
- **Transports**: stdio (default) and optional Streamable HTTP with bearer token (for n8n and other HTTP clients)

## Prerequisites

1. Node.js 20 or newer
2. A Shopify app installed on the store with Admin API access (see below)

### Access scopes

Grant only what you need. Read-only use (e.g. reconciliation with an ERP) works with `read_*` scopes plus `SHOPIFY_READ_ONLY=true`.

| Area | Scopes |
|---|---|
| Products, variants, collections, media | `read_products`, `write_products` |
| Inventory | `read_inventory`, `write_inventory`, `read_locations` |
| Orders, refunds, transactions | `read_orders`, `write_orders` |
| Draft orders | `read_draft_orders`, `write_draft_orders` |
| Fulfillment | `read_merchant_managed_fulfillment_orders`, `write_merchant_managed_fulfillment_orders` |
| Customers | `read_customers`, `write_customers` (+ `write_customer_merge` for `customer-merge`) |
| Discounts | `read_discounts` (+ `write_discounts` only if you create discounts via `run-graphql-mutation`) |
| Markets, price lists | `read_markets`, `read_products` |
| Sales channels | `read_publications`, `write_publications` |
| Themes | `read_themes`, `write_themes` |
| ShopifyQL | `read_reports` |

## Setup

### Authentication

#### Option 1: Client credentials (Dev Dashboard apps, January 2026+)

New Shopify apps are created in the **Dev Dashboard** and use OAuth client credentials.

1. Shopify admin → **Settings** → **Apps and sales channels** → **Develop apps** → **Build app in dev dashboard**
2. Create the app and configure the Admin API scopes (see table above)
3. Install the app on your store
4. Copy **Client ID** and **Client Secret**

The server exchanges them for an access token and refreshes it automatically (tokens are valid for about 24 hours; on a 401 it refreshes immediately).

#### Option 2: Static access token (legacy custom apps)

Existing custom apps with a static `shpat_…` token keep working.

### Claude Desktop

Add to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`). Put secrets in `env`, not in `args` (arguments are visible in the process list).

```json
{
  "mcpServers": {
    "shopify": {
      "command": "node",
      "args": ["/path/to/shopify-mcp/dist/index.js"],
      "env": {
        "MYSHOPIFY_DOMAIN": "your-store.myshopify.com",
        "SHOPIFY_CLIENT_ID": "your_client_id",
        "SHOPIFY_CLIENT_SECRET": "your_client_secret"
      }
    }
  }
}
```

Build once with `npm ci && npm run build`. With a legacy token use `SHOPIFY_ACCESS_TOKEN` instead of client ID/secret.

### Claude Code

```bash
claude mcp add shopify \
  -e MYSHOPIFY_DOMAIN=your-store.myshopify.com \
  -e SHOPIFY_CLIENT_ID=your_client_id \
  -e SHOPIFY_CLIENT_SECRET=your_client_secret \
  -- node /path/to/shopify-mcp/dist/index.js
```

### Several stores (issue #19)

Run one server per store with different names and credentials, e.g. `shopify-ch` and `shopify-de`, each with its own `MYSHOPIFY_DOMAIN` and app credentials. Tools of each server act only on its store.

### Configuration reference

Every option can be set as environment variable (also via a `.env` file) or command-line flag; flags win.

| Environment variable | Flag | Default | Purpose |
|---|---|---|---|
| `MYSHOPIFY_DOMAIN` | `--domain` | – | Shop domain, must be `*.myshopify.com` |
| `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET` | `--clientId` / `--clientSecret` | – | Dev Dashboard app credentials |
| `SHOPIFY_ACCESS_TOKEN` | `--accessToken` | – | Legacy static token |
| `SHOPIFY_API_VERSION` | `--apiVersion` | `2026-10` | Admin API version (older versions trigger a warning) |
| `SHOPIFY_READ_ONLY` | `--readOnly` | `false` | Register only read tools |
| `SHOPIFY_TOOLS` | `--tools` | all | Comma-separated allow list of tool names |
| `SHOPIFY_DISABLED_TOOLS` | `--disableTools` | – | Comma-separated deny list |
| `SHOPIFY_ALLOW_CUSTOM_DOMAIN` | `--allowCustomDomain` | `false` | Accept a domain other than `*.myshopify.com` |
| `MCP_TRANSPORT` | `--transport` | `stdio` | `stdio` or `http` |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` / `MCP_HTTP_PATH` | `--host` / `--port` / `--path` | `127.0.0.1` / `3000` / `/mcp` | HTTP listener |
| `MCP_HTTP_TOKEN` | `--httpToken` | – | Bearer token, required when not bound to localhost |
| `MCP_ALLOWED_ORIGINS` | `--allowedOrigins` | – | Comma-separated browser origins allowed to call the HTTP endpoint |

### HTTP transport (n8n, issue #4)

```bash
MCP_TRANSPORT=http MCP_HTTP_HOST=0.0.0.0 MCP_HTTP_TOKEN=$(openssl rand -hex 32) \
MYSHOPIFY_DOMAIN=your-store.myshopify.com SHOPIFY_CLIENT_ID=… SHOPIFY_CLIENT_SECRET=… \
node dist/index.js
```

Clients call `POST http://host:3000/mcp` with `Authorization: Bearer <token>` (stateless Streamable HTTP). `GET /healthz` answers `{"status":"ok"}`. Put the server behind TLS when it leaves your machine.

## Security notes

- The access token is only sent to the configured `*.myshopify.com` host and never appears in error messages.
- Use the smallest set of scopes and `SHOPIFY_READ_ONLY=true` where writing isn't needed.
- Tools are annotated as read-only or destructive; MCP clients such as Claude ask for confirmation before destructive tools. `upsert-theme-files` refuses the live theme unless `allowLiveTheme` is set, `refund-create` supports `dryRun`.
- Idempotency keys (inventory, refunds): in a live test Shopify re-executed a repeated key instead of replaying the first result. Combine them with `changeFromQuantity` for inventory, and check `get-order-refund-details` before retrying a refund whose response was lost.
- `run-graphql-mutation` can do anything the app's scopes allow: disable it with `SHOPIFY_DISABLED_TOOLS=run-graphql-mutation` if you don't need it.

## Available tools (59)

| Tool | Type | Description |
|---|---|---|
| `get-products` | read | Get all products or search by title. Supports field selection via 'fields' and 'countOnly' to get just the count. |
| `get-product-by-id` | read | Get a specific product by ID. Supports field selection via 'fields' to reduce response size. |
| `create-product` | write | Create a new product. When using productOptions, Shopify registers all option values but only creates one default variant (first value of each option, price $0). Use manage-product-variants with strategy=REMOVE_STANDALONE_VARIANT afterward to create all real variants with prices. |
| `update-product` | write | Update an existing product's fields (title, description, status, tags, etc.) |
| `delete-product` | **write, destructive** | Permanently delete a product with all its variants and media. Cannot be undone: confirm with the user first. |
| `manage-product-variants` | write | Create or update product variants. Omit variant id to create new, include id to update existing. |
| `delete-product-variants` | **write, destructive** | Permanently delete one or more variants of a product (by variant GID). Cannot be undone: confirm with the user first. |
| `manage-product-options` | **write, destructive** | Create, update, or delete product options (e.g. Size, Color). Use action='create' to add options, 'update' to rename or add/remove values, 'delete' to remove options. |
| `get-orders` | read | Get orders with optional filtering by status. Supports field selection via 'fields' and 'countOnly' to get just the count. |
| `get-order-by-id` | read | Get a specific order by GID, numeric ID or order name (e.g. #1001). Supports field selection via 'fields' to reduce response size. |
| `update-order` | write | Update an order's editable details: tags, note, email, phone, PO number, shipping address, custom attributes and metafields. Line items and prices cannot be changed here. |
| `create-draft-order` | write | Create a draft order for phone/chat sales, invoicing, or wholesale. Supports custom line items, discounts, and customer association. |
| `complete-draft-order` | **write, destructive** | Complete a draft order, converting it into a real order. Optionally specify a payment gateway. |
| `order-cancel` | **write, destructive** | Cancel an order with options for refunding, restocking inventory, and customer notification. Cancellation is irreversible. |
| `order-close-open` | write | Close or reopen an order. Closing marks all items fulfilled and finances complete. Opening reopens a closed order. |
| `order-mark-as-paid` | **write, destructive** | Mark an order as paid. Useful for manual/offline payments (cash, bank deposit, etc.). |
| `create-fulfillment` | **write, destructive** | Create a fulfillment (mark items as shipped) with optional tracking info. IMPORTANT: Call get-fulfillment-orders first to obtain the fulfillmentOrderId and line item GIDs. |
| `refund-create` | **write, destructive** | Create a full or partial refund for an order: refunds the selected line items and/or shipping, pays the money back via the original payment method (Shopify's suggested transactions) and optionally restocks. Use dryRun to preview amounts. |
| `get-customers` | read | Get customers or search by name/email. Supports field selection via 'fields' and 'countOnly' to get just the count. |
| `get-customer-by-id` | read | Get a single customer by ID. Supports field selection via 'fields' to reduce response size. |
| `get-customer-orders` | read | Get orders for a specific customer. Supports field selection via 'fields' to reduce response size. |
| `create-customer` | write | Create a customer with name, email, phone, tags, note, tax exemption, metafields and addresses (first address becomes the default). |
| `update-customer` | write | Update a customer's name, email, phone, tags, note, tax exemption, email marketing consent and metafields. |
| `delete-customer` | **write, destructive** | Permanently delete a customer. Only possible for customers without orders. Confirm with the user first. |
| `customer-merge` | **write, destructive** | Merge two customer records into one. Optionally override which fields to keep from which customer. |
| `manage-customer-address` | **write, destructive** | Create, update, or delete a customer's mailing address. Can optionally set as default. |
| `get-metafields` | read | Get metafields for any Shopify resource (products, orders, customers, variants, collections, etc.). Supports 'keys' filter to fetch only specific metafields by namespace.key. |
| `set-metafields` | write | Set metafields on any Shopify resource (products, orders, customers, variants, collections, etc.). Creates or updates up to 25 metafields atomically. |
| `delete-metafields` | **write, destructive** | Delete metafields from any Shopify resource by specifying owner ID, namespace, and key. |
| `manage-tags` | write | Add or remove tags on any taggable resource (orders, products, customers, draft orders, articles). |
| `manage-tags-bulk` | write | Bulk add or remove tags on up to 100 resources in a single call. IMPORTANT: Prefer this over calling manage-tags repeatedly — it runs all mutations in parallel and returns per-resource results. |
| `inventory-set-quantities` | **write, destructive** | Set absolute inventory quantities for items at specific locations. Use for inventory corrections, cycle counts, etc. |
| `get-shop-info` | read | Get shop configuration including name, plan, currencies, features, payment settings, tax config, and contact info |
| `get-metafield-definitions` | read | Discover custom metafield definitions for any resource type (PRODUCT, ORDER, CUSTOMER, etc.). Returns namespace, key, name, type, and validations. |
| `get-locations` | read | Get all inventory/fulfillment locations with addresses, capabilities, and active status |
| `get-markets` | read | Get all markets with their regions, currencies, status, and web presence configuration |
| `get-collections` | read | Query collections (manual & smart) with optional filtering. Supports field selection via 'fields' to reduce response size. Returns title, handle, products count, sort order, and rules for smart collections. |
| `get-order-transactions` | read | Get all payment transactions for an order including authorizations, captures, refunds, and voids with gateway, status, and amounts |
| `get-fulfillment-orders` | read | Get fulfillment orders for an order including status, assigned location, delivery method, holds, and line items |
| `get-order-refund-details` | read | Get detailed refund info for an order including refunded items, amounts, restock status, and associated transactions |
| `get-collection-by-id` | read | Get a single collection with full details including products (paginated), rules for smart collections, SEO, and image. Supports field selection via 'fields' to reduce response size. |
| `get-inventory-levels` | read | Get inventory quantities per location for an inventory item (available, on_hand, committed, reserved, incoming, damaged, etc.) |
| `get-inventory-items` | read | Get inventory item details for all variants of a product including SKU, cost, tracked status, country of origin, and HS codes |
| `get-price-lists` | read | Get all price lists with their currency, fixed/relative adjustments, and associated catalog context |
| `get-product-variants-detailed` | read | Get all variant fields for a product: pricing, inventory, barcode, weight, tax code, selected options, metafields, and image. Supports field selection via 'fields' to reduce response size. |
| `run-shopifyql-query` | read | Run a ShopifyQL analytics query (sales, orders, products, customers reports) and return the result table. Rows are returned as objects keyed by column name. Requires the read_reports scope. |
| `get-discounts` | read | List discounts (code and automatic) with title, status, validity period, summary, usage and codes. Requires the read_discounts scope. |
| `search-product-variants` | read | Search product variants across the whole store by SKU, barcode or query and return SKU, barcode, price, unit cost, product and stock per location. Use it to compare article numbers and stock with an ERP such as bexio. |
| `inventory-adjust-quantities` | **write, destructive** | Adjust inventory quantities by a delta (+/-) per item and location, e.g. for goods receipts or corrections. Use inventory-set-quantities to set absolute values. |
| `manage-collection` | **write, destructive** | Create, update or delete a collection and add/remove products. For smart (rule-based) collection conditions use run-graphql-mutation. |
| `add-product-media` | write | Add images or videos to a product from public URLs. Shopify downloads and processes them asynchronously. |
| `get-publications` | read | List sales channels / publications (Online Store, POS, Shop, …) with their IDs, for use with publish-resource. |
| `publish-resource` | write | Publish or unpublish a product or collection on one or more sales channels (publications). |
| `get-themes` | read | List the store's themes with ID, name and role (MAIN = live theme). |
| `get-theme-files` | read | List theme files or read their contents (Liquid, JSON, CSS, JS). Use filenames to select files. |
| `upsert-theme-files` | **write, destructive** | Create or overwrite theme files (Liquid, JSON, CSS, JS). Refuses the live theme unless allowLiveTheme is true. Always confirm with the user before writing. |
| `introspect-admin-schema` | read | Search the store's Admin GraphQL schema (types, queries, mutations) or describe one type in detail. Use before writing documents for run-graphql-query / run-graphql-mutation. |
| `run-graphql-query` | read | Run any read-only GraphQL query against the Shopify Admin API (for data the dedicated tools don't cover). Mutations are rejected; use run-graphql-mutation for writes. |
| `run-graphql-mutation` | **write, destructive** | Run a GraphQL mutation against the Shopify Admin API (for changes the dedicated tools don't cover). Always confirm with the user first: mutations change live store data. |

### Shared capabilities of read tools

- **Pagination**: `after` / `before` cursors with `pageInfo` (`hasNextPage`, `endCursor`, …) in the response
- **Sorting and filtering**: `sortKey`, `reverse`, `query` in [Shopify search syntax](https://shopify.dev/docs/api/usage/search-syntax)
- **Field selection**: `fields` returns only the listed fields; response keys match the requested names
- **Count-only**: `countOnly` returns `{ count, precision }` (exact, not capped at 10,000)
- Truncation flags: `lineItemsTruncated` and `variantsTruncated` tell when nested lists have more entries than were returned

### Order Query Filter Reference

The `get-orders` tool's `query` parameter supports [Shopify search syntax](https://shopify.dev/docs/api/usage/search-syntax):

| Filter | Example |
|--------|---------|
| `name` | `name:#77235` |
| `created_at` | `created_at:>2024-01-01` or `created_at:2024-01-01..2024-03-31` |
| `updated_at` | `updated_at:>2024-06-01` |
| `financial_status` | `financial_status:paid` |
| `fulfillment_status` | `fulfillment_status:shipped` |
| `status` | `status:open` |
| `email` | `email:customer@example.com` |
| `tag` / `tag_not` | `tag:vip tag_not:wholesale` |
| `discount_code` | `discount_code:SUMMER20` |
| `sku` | `sku:PROD-001` |
| `risk_level` | `risk_level:high` |
| `gateway` | `gateway:shopify_payments` |
| `test` | `test:true` |

## Development

```bash
npm ci
npm run build        # compile to dist/
npm test             # 354 tests incl. schema contract tests (offline)
npm run schema:update [version]   # refresh test/fixtures/admin-<version>.graphql.gz
node scripts/ab-compare.mjs <baseline-dir> . <old-schema> <new-schema> report.md
```

The contract tests validate every request of every tool against the real
Admin API schema and execute it with generated data, so unknown fields,
wrong input types and deprecated fields are caught without a live store.

## Debugging

Server logs go to stderr. In Claude Desktop:

```
tail -n 20 -f ~/Library/Logs/Claude/mcp*.log
```

## License

MIT
