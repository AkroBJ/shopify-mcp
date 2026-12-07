import type { GraphQLClient } from "../lib/shopifyClient.js";
import { z } from "zod";
import { handleToolError, edgesToNodes, type ShopifyConnection } from "../lib/toolUtils.js";
import { cursorParams, pageVariables } from "../lib/pagination.js";
import { defineProjection, countOnlyParam, fetchCount } from "../lib/projection.js";
import { formatOrderSummary, normalizeOrderFields } from "../lib/formatters.js";

/** Selectable fields for orders */
const orderProjection = defineProjection({
  id: "id",
  name: "name",
  createdAt: "createdAt",
  financialStatus: "displayFinancialStatus",
  fulfillmentStatus: "displayFulfillmentStatus",
  totalPrice: "totalPriceSet { shopMoney { amount currencyCode } }",
  subtotalPrice: "subtotalPriceSet { shopMoney { amount currencyCode } }",
  shippingPrice: "totalShippingPriceSet { shopMoney { amount currencyCode } }",
  tax: "totalTaxSet { shopMoney { amount currencyCode } }",
  discounts: "totalDiscountsSet { shopMoney { amount currencyCode } }",
  taxesIncluded: "taxesIncluded",
  currencyCode: "currencyCode",
  processedAt: "processedAt",
  customer: "customer { id firstName lastName defaultEmailAddress { emailAddress } }",
  shippingAddress: "shippingAddress { address1 address2 city provinceCode zip country phone }",
  lineItems: "lineItems(first: 25) { edges { node { id title quantity sku originalUnitPriceSet { shopMoney { amount currencyCode } } originalTotalSet { shopMoney { amount currencyCode } } discountedTotalSet { shopMoney { amount currencyCode } } taxLines { title rate priceSet { shopMoney { amount currencyCode } } } variant { id title sku } } } pageInfo { hasNextPage } }",
  tags: "tags",
  note: "note",
});

// Input schema for getOrders
const GetOrdersInputSchema = z.object({
  status: z.enum(["any", "open", "closed", "cancelled"]).default("any"),
  limit: z.number().min(1).max(250).default(10)
    .describe("Number of orders to return (default 10, max 250)"),
  ...cursorParams(),
  sortKey: z.enum([
    "CREATED_AT", "ORDER_NUMBER", "TOTAL_PRICE", "FINANCIAL_STATUS",
    "FULFILLMENT_STATUS", "UPDATED_AT", "CUSTOMER_NAME", "PROCESSED_AT",
    "ID", "RELEVANCE"
  ]).optional().describe("Sort key for orders"),
  reverse: z.boolean().optional().describe("Reverse the sort order"),
  query: z.string().optional().describe("Raw query string for advanced filtering (e.g. 'financial_status:paid fulfillment_status:shipped')"),
  fields: orderProjection.fieldsParam({ noun: "order" }),
  countOnly: countOnlyParam(),
});

type GetOrdersInput = z.infer<typeof GetOrdersInputSchema>;

// Will be initialized in index.ts
let shopifyClient: GraphQLClient;

const getOrders = {
  name: "get-orders",
  description: "Get orders with optional filtering by status. Supports field selection via 'fields' and 'countOnly' to get just the count.",
  schema: GetOrdersInputSchema,

  // Add initialize method to set up the GraphQL client
  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: GetOrdersInput) => {
    try {
      const { status, limit, after, before, sortKey, reverse, query: rawQuery, fields, countOnly } = input;

      // Build query filters
      const queryParts: string[] = [];
      if (status !== "any") {
        queryParts.push(`status:${status}`);
      }
      if (rawQuery) {
        queryParts.push(rawQuery);
      }
      const queryFilter = queryParts.join(" ") || undefined;

      // Count-only mode: return just the count
      if (countOnly) {
        return fetchCount(shopifyClient, "ordersCount", queryFilter);
      }

      const query = `
        query GetOrders($query: String, $first: Int, $last: Int, $after: String, $before: String, $sortKey: OrderSortKeys, $reverse: Boolean) {
          orders(first: $first, last: $last, query: $query, after: $after, before: $before, sortKey: $sortKey, reverse: $reverse) {
            edges {
              node {
                ${orderProjection.selection(fields)}
              }
            }
            pageInfo {
              hasNextPage
              hasPreviousPage
              startCursor
              endCursor
            }
          }
        }
      `;

      const variables = {
                query: queryFilter,
        ...pageVariables(limit, after, before),
        ...(sortKey && { sortKey }),
        ...(reverse !== undefined && { reverse })
      };

      const data = (await shopifyClient.request(query, variables)) as {
        orders: ShopifyConnection<any>;
      };

      // When custom fields are specified, return raw nodes with connection sub-fields flattened
      if (fields) {
        const orders = edgesToNodes(data.orders).map((order: any) => {
          const result: any = normalizeOrderFields(orderProjection.normalize(order));
          return result;
        });
        return {
          orders,
          pageInfo: data.orders.pageInfo
        };
      }

      const orders = edgesToNodes(data.orders).map(formatOrderSummary);

      return {
        orders,
        pageInfo: data.orders.pageInfo
      };
    } catch (error) {
      handleToolError("fetch orders", error);
    }
  }
};

export { getOrders };
