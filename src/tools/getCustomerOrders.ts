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
  lineItems: "lineItems(first: 10) { edges { node { id title quantity sku originalUnitPriceSet { shopMoney { amount currencyCode } } originalTotalSet { shopMoney { amount currencyCode } } discountedTotalSet { shopMoney { amount currencyCode } } taxLines { title rate priceSet { shopMoney { amount currencyCode } } } variant { id title sku } } } pageInfo { hasNextPage } }",
  tags: "tags",
  note: "note",
});

// Input schema for getting customer orders
const GetCustomerOrdersInputSchema = z.object({
  customerId: z.string().regex(/^(gid:\/\/shopify\/Customer\/)?\d+$/, "Customer ID must be numeric or a Customer GID").describe("Customer ID: numeric (e.g. 7832529321) or GID (gid://shopify/Customer/7832529321)"),
  limit: z.number().min(1).max(250).default(10)
    .describe("Number of orders to return (default 10, max 250)"),
  countOnly: countOnlyParam(),
  ...cursorParams(),
  sortKey: z.enum([
    "CREATED_AT", "ORDER_NUMBER", "TOTAL_PRICE", "FINANCIAL_STATUS",
    "FULFILLMENT_STATUS", "UPDATED_AT", "CUSTOMER_NAME", "PROCESSED_AT",
    "ID", "RELEVANCE"
  ]).optional().describe("Sort key for orders"),
  reverse: z.boolean().optional().describe("Reverse the sort order"),
  fields: orderProjection.fieldsParam({ noun: "order" }),
});

type GetCustomerOrdersInput = z.infer<typeof GetCustomerOrdersInputSchema>;

// Will be initialized in index.ts
let shopifyClient: GraphQLClient;

const getCustomerOrders = {
  name: "get-customer-orders",
  description: "Get orders for a specific customer. Supports field selection via 'fields' to reduce response size.",
  schema: GetCustomerOrdersInputSchema,

  // Add initialize method to set up the GraphQL client
  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: GetCustomerOrdersInput) => {
    try {
      const { customerId: rawCustomerId, limit, after, before, sortKey, reverse, fields, countOnly } = input;

      const customerId = rawCustomerId.replace(/^gid:\/\/shopify\/Customer\//, "");

      // Count-only mode: return just the count
      if (countOnly) {
        return fetchCount(shopifyClient, "ordersCount", `customer_id:${customerId}`);
      }

      const query = `
        query GetCustomerOrders($query: String!, $first: Int, $last: Int, $after: String, $before: String, $sortKey: OrderSortKeys, $reverse: Boolean) {
          orders(query: $query, first: $first, last: $last, after: $after, before: $before, sortKey: $sortKey, reverse: $reverse) {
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

      // We use the query parameter to filter orders by customer ID
      const variables = {
        query: `customer_id:${customerId}`,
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
      handleToolError("fetch customer orders", error);
    }
  }
};

export { getCustomerOrders };
