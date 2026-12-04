import type { GraphQLClient } from "../lib/shopifyClient.js";
import { z } from "zod";
import { edgesToNodes, handleToolError, quoteSearchValue } from "../lib/toolUtils.js";
import { cursorParams, pageVariables, PAGE_INFO_SELECTION } from "../lib/pagination.js";
import { fetchCount } from "../lib/projection.js";

// Store-wide variant search by SKU / barcode / title, with stock per location.
// This is the tool for reconciling article numbers and stock levels with an
// ERP (e.g. bexio): one call returns SKU, barcode, price, unit cost and
// quantities for many variants.

const SearchProductVariantsInputSchema = z.object({
  sku: z
    .string()
    .optional()
    .describe("Exact SKU, or a prefix ending in * (e.g. 'AK-10*')"),
  barcode: z.string().optional().describe("Exact barcode (EAN/UPC/GTIN)"),
  query: z
    .string()
    .optional()
    .describe(
      "Additional Shopify search syntax for product variants, e.g. 'product_status:active', 'vendor:Akrodyn', 'inventory_quantity:<1', 'updated_at:>2026-11-01'",
    ),
  includeInventoryLevels: z
    .boolean()
    .default(true)
    .describe("Include available / on_hand / committed quantities per location"),
  limit: z
    .number()
    .min(1)
    .max(100)
    .default(50)
    .describe("Variants per page (default 50, max 100). Use pageInfo.endCursor with 'after' for more."),
  ...cursorParams(),
  countOnly: z.boolean().optional().describe("Return only the number of matching variants"),
});

type SearchProductVariantsInput = z.infer<typeof SearchProductVariantsInputSchema>;

let shopifyClient: GraphQLClient;

export function buildVariantQuery(input: { sku?: string; barcode?: string; query?: string }): string | undefined {
  const parts: string[] = [];
  if (input.sku) {
    parts.push(
      input.sku.endsWith("*")
        ? `sku:${input.sku.slice(0, -1).replace(/[\s"():\\]/g, "")}*`
        : `sku:${quoteSearchValue(input.sku)}`,
    );
  }
  if (input.barcode) parts.push(`barcode:${quoteSearchValue(input.barcode)}`);
  if (input.query) parts.push(input.query);
  return parts.join(" ") || undefined;
}

const searchProductVariants = {
  name: "search-product-variants",
  description:
    "Search product variants across the whole store by SKU, barcode or query and return SKU, barcode, price, " +
    "unit cost, product and stock per location. Use it to compare article numbers and stock with an ERP such as bexio.",
  schema: SearchProductVariantsInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: SearchProductVariantsInput) => {
    try {
      const filter = buildVariantQuery(input);
      if (input.countOnly) {
        return fetchCount(shopifyClient, "productVariantsCount", filter);
      }

      const levels = input.includeInventoryLevels
        ? `inventoryLevels(first: 10) {
             nodes {
               location { id name }
               quantities(names: ["available", "on_hand", "committed", "incoming"]) { name quantity }
             }
           }`
        : "";

      const query = `
        query SearchProductVariants($query: String, $first: Int, $last: Int, $after: String, $before: String) {
          productVariants(query: $query, first: $first, last: $last, after: $after, before: $before, sortKey: SKU) {
            edges {
              node {
                id
                sku
                title
                displayName
                price
                compareAtPrice
                inventoryQuantity
                barcodes(first: 3) { nodes { value type } }
                product { id title status vendor productType }
                inventoryItem {
                  id
                  tracked
                  unitCost { amount currencyCode }
                  ${levels}
                }
              }
            }
            ${PAGE_INFO_SELECTION}
          }
        }
      `;

      const data = (await shopifyClient.request(query, {
        query: filter,
        ...pageVariables(input.limit, input.after, input.before),
      })) as { productVariants: any };

      const variants = edgesToNodes(data.productVariants).map((v: any) => ({
        id: v.id,
        sku: v.sku,
        barcode: v.barcodes?.nodes?.[0]?.value ?? null,
        title: v.title,
        displayName: v.displayName,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        inventoryQuantity: v.inventoryQuantity,
        product: v.product,
        inventoryItemId: v.inventoryItem?.id ?? null,
        tracked: v.inventoryItem?.tracked ?? null,
        unitCost: v.inventoryItem?.unitCost ?? null,
        ...(input.includeInventoryLevels && {
          locations: (v.inventoryItem?.inventoryLevels?.nodes ?? []).map((l: any) => ({
            locationId: l.location.id,
            location: l.location.name,
            ...Object.fromEntries(l.quantities.map((q: any) => [q.name, q.quantity])),
          })),
        }),
      }));

      return { variants, pageInfo: data.productVariants.pageInfo };
    } catch (error) {
      handleToolError("search product variants", error);
    }
  },
};

export { searchProductVariants };
