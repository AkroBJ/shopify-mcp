import { randomUUID } from "node:crypto";
import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { checkUserErrors, handleToolError } from "../lib/toolUtils.js";

const RefundLineItemSchema = z.object({
  lineItemId: z.string().describe("The line item GID to refund"),
  quantity: z.number().int().min(1).describe("Quantity to refund"),
  restockType: z
    .enum(["CANCEL", "NO_RESTOCK", "RETURN"])
    .optional()
    .describe("How to restock: CANCEL (not yet fulfilled), RETURN (already fulfilled), NO_RESTOCK"),
  locationId: z.string().optional().describe("Location GID for restocking"),
});

const CreateRefundInputSchema = z.object({
  orderId: z.string().describe("The order GID, e.g. gid://shopify/Order/123"),
  refundLineItems: z
    .array(RefundLineItemSchema)
    .optional()
    .describe("Line items to refund with quantities and restock type. Omit for a shipping-only refund."),
  shipping: z
    .object({
      amount: z.string().optional().describe("Shipping refund amount"),
      fullRefund: z.boolean().optional().describe("Whether to fully refund shipping"),
    })
    .optional()
    .describe("Shipping cost refund"),
  refundMoney: z
    .boolean()
    .default(true)
    .describe(
      "Pay the money back to the customer (default true). Shopify's suggested refund transactions for the " +
        "selected items/shipping are used. Set false to only record the refund (e.g. restock) without moving money.",
    ),
  dryRun: z
    .boolean()
    .default(false)
    .describe("Only calculate and return the suggested refund (amounts, transactions) without creating it."),
  note: z.string().optional().describe("Note attached to the refund"),
  notify: z
    .boolean()
    .optional()
    .describe(
      "Whether to send refund notification to customer. IMPORTANT: Always confirm with the user before enabling — sends a real email/SMS to the customer. Defaults to no notification if omitted.",
    ),
  idempotencyKey: z
    .string()
    .min(1)
    .optional()
    .describe("Idempotency key (generated automatically if omitted). Reuse it when retrying the same refund."),
});

type CreateRefundInput = z.infer<typeof CreateRefundInputSchema>;

let shopifyClient: GraphQLClient;

const SUGGESTED_REFUND = gql`
  #graphql

  query SuggestedRefund($id: ID!, $refundLineItems: [RefundLineItemInput!], $shippingAmount: Money, $refundShipping: Boolean) {
    order(id: $id) {
      id
      name
      suggestedRefund(refundLineItems: $refundLineItems, shippingAmount: $shippingAmount, refundShipping: $refundShipping) {
        amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        subtotalSet { shopMoney { amount currencyCode } }
        totalTaxSet { shopMoney { amount currencyCode } }
        shipping { amountSet { shopMoney { amount currencyCode } } }
        suggestedTransactions {
          gateway
          kind
          amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          parentTransaction { id }
        }
      }
    }
  }
`;

const REFUND_CREATE = gql`
  #graphql

  mutation refundCreate($input: RefundInput!, $idempotencyKey: String!) {
    refundCreate(input: $input) @idempotent(key: $idempotencyKey) {
      refund {
        id
        createdAt
        note
        totalRefundedSet {
          shopMoney {
            amount
            currencyCode
          }
        }
        refundLineItems(first: 50) {
          edges {
            node {
              lineItem {
                id
                title
              }
              quantity
              restockType
            }
          }
        }
        transactions(first: 10) {
          edges {
            node {
              id
              kind
              status
              gateway
              amountSet {
                shopMoney {
                  amount
                  currencyCode
                }
              }
            }
          }
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const createRefund = {
  name: "refund-create",
  description:
    "Create a full or partial refund for an order: refunds the selected line items and/or shipping, pays the money back " +
    "via the original payment method (Shopify's suggested transactions) and optionally restocks. Use dryRun to preview amounts.",
  schema: CreateRefundInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: CreateRefundInput) => {
    try {
      if (!input.refundLineItems?.length && !input.shipping) {
        throw new Error("Provide refundLineItems and/or shipping to refund.");
      }

      // 1) Ask Shopify for the refund calculation. Without transactions,
      //    refundCreate only records the refund and does not return money —
      //    the previous implementation never sent any.
      const suggestion = (await shopifyClient.request(SUGGESTED_REFUND, {
        id: input.orderId,
        refundLineItems: input.refundLineItems?.map(({ lineItemId, quantity, restockType, locationId }) => ({
          lineItemId,
          quantity,
          ...(restockType && { restockType }),
          ...(locationId && { locationId }),
        })),
        shippingAmount: input.shipping?.fullRefund ? undefined : input.shipping?.amount,
        refundShipping: input.shipping?.fullRefund || undefined,
      })) as { order: any };

      if (!suggestion.order) {
        throw new Error(`Order not found: ${input.orderId}`);
      }
      const suggested = suggestion.order.suggestedRefund;
      const presentmentCurrency =
        suggested?.amountSet?.presentmentMoney?.currencyCode ?? undefined;
      const transactions = input.refundMoney
        ? (suggested?.suggestedTransactions ?? [])
            .filter((t: any) => Number(t.amountSet?.presentmentMoney?.amount) > 0)
            .map((t: any) => ({
              orderId: input.orderId,
              gateway: t.gateway,
              kind: "REFUND",
              amount: t.amountSet.presentmentMoney.amount,
              ...(t.parentTransaction?.id && { parentId: t.parentTransaction.id }),
            }))
        : [];

      if (input.dryRun) {
        return {
          dryRun: true,
          order: { id: suggestion.order.id, name: suggestion.order.name },
          suggestedRefund: {
            total: suggested?.amountSet?.shopMoney,
            subtotal: suggested?.subtotalSet?.shopMoney,
            tax: suggested?.totalTaxSet?.shopMoney,
            shipping: suggested?.shipping?.amountSet?.shopMoney,
          },
          transactions,
        };
      }

      // 2) Create the refund
      const refundInput: Record<string, unknown> = {
        orderId: input.orderId,
        ...(input.refundLineItems && { refundLineItems: input.refundLineItems }),
        ...(input.shipping && { shipping: input.shipping }),
        ...(input.note && { note: input.note }),
        ...(input.notify !== undefined && { notify: input.notify }),
        ...(transactions.length > 0 && { transactions }),
        ...(transactions.length > 0 && presentmentCurrency && { currency: presentmentCurrency }),
      };

      const data = (await shopifyClient.request(REFUND_CREATE, {
        input: refundInput,
        idempotencyKey: input.idempotencyKey ?? randomUUID(),
      })) as {
        refundCreate: {
          refund: any;
          userErrors: Array<{ field: string; message: string }>;
        };
      };

      checkUserErrors(data.refundCreate.userErrors, "create refund");

      const refund = data.refundCreate.refund;
      return {
        refund: {
          id: refund.id,
          createdAt: refund.createdAt,
          note: refund.note,
          totalRefunded: refund.totalRefundedSet?.shopMoney,
          lineItems: refund.refundLineItems.edges.map((e: any) => ({
            lineItemId: e.node.lineItem.id,
            title: e.node.lineItem.title,
            quantity: e.node.quantity,
            restockType: e.node.restockType,
          })),
          transactions: refund.transactions.edges.map((e: any) => ({
            id: e.node.id,
            kind: e.node.kind,
            status: e.node.status,
            gateway: e.node.gateway,
            amount: e.node.amountSet?.shopMoney,
          })),
        },
      };
    } catch (error) {
      handleToolError("create refund", error);
    }
  },
};

export { createRefund };
