import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { handleToolError, edgesToNodes, quoteSearchValue } from "../lib/toolUtils.js";
import { defineProjection } from "../lib/projection.js";
import { formatLineItems, formatOrderSummary, normalizeOrderFields } from "../lib/formatters.js";

/** Selectable fields for order-by-id */
const orderByIdProjection = defineProjection({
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
  currentTotalPrice: "currentTotalPriceSet { shopMoney { amount currencyCode } }",
  customer: "customer { id firstName lastName defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber } }",
  shippingAddress: "shippingAddress { address1 address2 city provinceCode zip country phone }",
  billingAddress: "billingAddress { address1 address2 city provinceCode zip country company phone firstName lastName }",
  lineItems: "lineItems(first: 250) { edges { node { id title quantity sku originalUnitPriceSet { shopMoney { amount currencyCode } } originalTotalSet { shopMoney { amount currencyCode } } discountedTotalSet { shopMoney { amount currencyCode } } taxLines { title rate priceSet { shopMoney { amount currencyCode } } } variant { id title sku } } } pageInfo { hasNextPage } }",
  tags: "tags",
  note: "note",
  cancelReason: "cancelReason",
  cancelledAt: "cancelledAt",
  updatedAt: "updatedAt",
  returnStatus: "returnStatus",
  poNumber: "poNumber",
  discountCodes: "discountCodes",
  metafields: "metafields(first: 20) { edges { node { id namespace key value type } } }",
});

// Input schema for getOrderById
const GetOrderByIdInputSchema = z.object({
  orderId: z
    .string()
    .min(1)
    .describe(
      "Accepts order names/numbers (e.g. 1001, #1001, AK-1001), numeric order IDs, or full GIDs (gid://shopify/Order/...)",
    ),
  fields: orderByIdProjection.fieldsParam({ noun: "order" }),
});

type GetOrderByIdInput = z.infer<typeof GetOrderByIdInputSchema>;

// Will be initialized in index.ts
let shopifyClient: GraphQLClient;

/**
 * Resolve an order name ("1001", "#1001", "AK-1001") to its GID.
 * Tries the value as given and with a leading "#", because shops without a
 * custom prefix store names as "#1001".
 */
async function findOrderIdByName(name: string): Promise<string> {
  const candidates = name.startsWith("#") ? [name] : [`#${name}`, name];
  const nameQuery = gql`
    #graphql

    query FindOrderByName($query: String!) {
      orders(first: 5, query: $query) {
        edges {
          node {
            id
            name
          }
        }
      }
    }
  `;
  for (const candidate of candidates) {
    const nameData = (await shopifyClient.request(nameQuery, {
      query: `name:${quoteSearchValue(candidate)}`,
    })) as { orders: { edges: Array<{ node: { id: string; name: string } }> } };
    const exact = nameData.orders.edges.find(
      (e) => e.node.name.toLowerCase() === candidate.toLowerCase(),
    );
    if (exact) return exact.node.id;
  }
  throw new Error(`Order with name ${name} not found`);
}

const getOrderById = {
  name: "get-order-by-id",
  description: "Get a specific order by GID, numeric ID or order name (e.g. #1001). Supports field selection via 'fields' to reduce response size.",
  schema: GetOrderByIdInputSchema,

  // Add initialize method to set up the GraphQL client
  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: GetOrderByIdInput) => {
    try {
      const { orderId, fields } = input;

      // Smart lookup: detect format and resolve to GID
      let resolvedId: string;
      const trimmed = orderId.trim();

      if (trimmed.startsWith("gid://")) {
        // Already a full GID
        resolvedId = trimmed;
      } else if (/^\d{10,}$/.test(trimmed)) {
        // Long numeric ID (Shopify order IDs are 10+ digits) — convert to GID
        resolvedId = `gid://shopify/Order/${trimmed}`;
      } else {
        // Anything else is treated as an order name / number, e.g. "1001",
        // "#1001" or a custom-prefixed name such as "AK-1001" (PR #6 / #23).
        resolvedId = await findOrderIdByName(trimmed);
      }

      const query = `
        query GetOrderById($id: ID!) {
          order(id: $id) {
            ${orderByIdProjection.selection(fields)}
          }
        }
      `;

      const variables = {
        id: resolvedId
      };

      const data = (await shopifyClient.request(query, variables)) as {
        order: any;
      };

      if (!data.order) {
        throw new Error(`Order with ID ${orderId} not found`);
      }

      const order = data.order;

      // When custom fields are specified, return raw nodes (run edgesToNodes on connection fields)
      if (fields) {
        const result: any = normalizeOrderFields(orderByIdProjection.normalize(order));
        return { order: result };
      }

      // Default: full formatting
      const base = formatOrderSummary(order);
      const formattedOrder = {
        ...base,
        customer: order.customer
          ? {
              ...base.customer,
              phone: order.customer.defaultPhoneNumber?.phoneNumber || null,
            }
          : null,
        billingAddress: order.billingAddress,
        cancelReason: order.cancelReason,
        cancelledAt: order.cancelledAt,
        updatedAt: order.updatedAt,
        returnStatus: order.returnStatus,
        processedAt: order.processedAt,
        poNumber: order.poNumber,
        discountCodes: order.discountCodes,
        currentTotalPrice: order.currentTotalPriceSet?.shopMoney,
        metafields: edgesToNodes(order.metafields),
      };

      return { order: formattedOrder };
    } catch (error) {
      handleToolError("fetch order", error);
    }
  }
};

export { getOrderById };
