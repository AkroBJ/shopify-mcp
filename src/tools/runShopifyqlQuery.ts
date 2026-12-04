import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { handleToolError } from "../lib/toolUtils.js";

// Issue #18: run ShopifyQL analytics queries through the Admin API
// (QueryRoot.shopifyqlQuery). Requires the read_reports access scope.

const RunShopifyqlQueryInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .describe(
      "ShopifyQL query. Must contain FROM and SHOW, e.g. " +
        "'FROM sales SHOW total_sales, orders GROUP BY product_title SINCE -30d ORDER BY total_sales DESC LIMIT 20'. " +
        "Reference: https://shopify.dev/docs/api/shopifyql",
    ),
});

type RunShopifyqlQueryInput = z.infer<typeof RunShopifyqlQueryInputSchema>;

let shopifyClient: GraphQLClient;

const runShopifyqlQuery = {
  name: "run-shopifyql-query",
  description:
    "Run a ShopifyQL analytics query (sales, orders, products, customers reports) and return the result table. " +
    "Rows are returned as objects keyed by column name. Requires the read_reports scope.",
  schema: RunShopifyqlQueryInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: RunShopifyqlQueryInput) => {
    try {
      const query = gql`
        #graphql

        query RunShopifyql($query: String!) {
          shopifyqlQuery(query: $query) {
            parseErrors
            parseWarnings
            tableData {
              columns {
                name
                dataType
                displayName
              }
              rows
            }
          }
        }
      `;

      const data = (await shopifyClient.request(query, {
        query: input.query,
      })) as {
        shopifyqlQuery: {
          parseErrors: string[];
          parseWarnings: string[];
          tableData: {
            columns: Array<{ name: string; dataType: string; displayName: string }>;
            rows: unknown;
          } | null;
        } | null;
      };

      const result = data.shopifyqlQuery;
      if (!result) {
        throw new Error("Shopify returned no ShopifyQL result (check the read_reports scope)");
      }
      if (result.parseErrors.length > 0) {
        throw new Error(`ShopifyQL parse error: ${result.parseErrors.join("; ")}`);
      }

      const columns = result.tableData?.columns ?? [];
      const rawRows = Array.isArray(result.tableData?.rows)
        ? (result.tableData?.rows as unknown[])
        : [];

      // Rows come back either as arrays (positional) or as objects keyed by
      // column name, depending on API version. Normalise to objects.
      const rows = rawRows.map((row) => {
        if (Array.isArray(row)) {
          return Object.fromEntries(columns.map((c, i) => [c.name, row[i]]));
        }
        return row;
      });

      return {
        columns,
        rowCount: rows.length,
        rows,
        warnings: result.parseWarnings,
      };
    } catch (error) {
      handleToolError("run ShopifyQL query", error);
    }
  },
};

export { runShopifyqlQuery };
