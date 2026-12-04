import { randomUUID } from "node:crypto";
import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { checkUserErrors, handleToolError } from "../lib/toolUtils.js";

// Relative stock changes (+/-), e.g. goods received or a correction booked in
// the ERP. Complements inventory-set-quantities (absolute values).

const AdjustInventoryQuantitiesInputSchema = z.object({
  reason: z
    .enum([
      "correction", "cycle_count_available", "damaged", "movement_created", "movement_updated",
      "movement_received", "movement_canceled", "other", "promotion", "quality_control",
      "received", "reservation_created", "reservation_deleted", "reservation_updated",
      "restock", "safety_stock", "shrinkage",
    ])
    .describe("Reason recorded in the inventory history"),
  name: z
    .enum(["available", "incoming", "damaged", "quality_control", "reserved", "safety_stock"])
    .default("available")
    .describe("Quantity state to adjust (default 'available'). States other than 'available' need ledgerDocumentUri."),
  changes: z
    .array(
      z.object({
        inventoryItemId: z.string().describe("Inventory item GID (from search-product-variants or get-inventory-items)"),
        locationId: z.string().describe("Location GID (from get-locations)"),
        delta: z.number().int().describe("Change in quantity, e.g. 5 or -2"),
        changeFromQuantity: z
          .number()
          .int()
          .nullable()
          .optional()
          .describe("Compare-and-set: expected current quantity; the change fails if it differs. Omit to skip."),
        ledgerDocumentUri: z
          .string()
          .optional()
          .describe("Non-Shopify URI of the source document, required for states other than 'available'"),
      }),
    )
    .min(1)
    .max(250),
  referenceDocumentUri: z
    .string()
    .optional()
    .describe("Optional URI recorded in the inventory history, e.g. 'bexio://delivery/123'"),
  idempotencyKey: z
    .string()
    .min(1)
    .optional()
    .describe("Idempotency key (generated automatically if omitted). Reuse it when retrying the same change."),
});

type AdjustInventoryQuantitiesInput = z.infer<typeof AdjustInventoryQuantitiesInputSchema>;

let shopifyClient: GraphQLClient;

const adjustInventoryQuantities = {
  name: "inventory-adjust-quantities",
  description:
    "Adjust inventory quantities by a delta (+/-) per item and location, e.g. for goods receipts or corrections. " +
    "Use inventory-set-quantities to set absolute values.",
  schema: AdjustInventoryQuantitiesInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: AdjustInventoryQuantitiesInput) => {
    try {
      const query = gql`
        #graphql

        mutation inventoryAdjustQuantities($input: InventoryAdjustQuantitiesInput!, $idempotencyKey: String!) {
          inventoryAdjustQuantities(input: $input) @idempotent(key: $idempotencyKey) {
            inventoryAdjustmentGroup {
              reason
              referenceDocumentUri
              changes {
                name
                delta
                quantityAfterChange
                item {
                  id
                  sku
                }
                location {
                  id
                  name
                }
              }
            }
            userErrors {
              field
              message
              code
            }
          }
        }
      `;

      const data = (await shopifyClient.request(query, {
        input: {
          reason: input.reason,
          name: input.name,
          ...(input.referenceDocumentUri && { referenceDocumentUri: input.referenceDocumentUri }),
          changes: input.changes.map((c) => ({
            inventoryItemId: c.inventoryItemId,
            locationId: c.locationId,
            delta: c.delta,
            // must be sent explicitly; null disables the compare check
            changeFromQuantity: c.changeFromQuantity ?? null,
            ...(c.ledgerDocumentUri && { ledgerDocumentUri: c.ledgerDocumentUri }),
          })),
        },
        idempotencyKey: input.idempotencyKey ?? randomUUID(),
      })) as {
        inventoryAdjustQuantities: {
          inventoryAdjustmentGroup: unknown;
          userErrors: Array<{ field: string; message: string; code?: string }>;
        };
      };

      checkUserErrors(data.inventoryAdjustQuantities.userErrors, "adjust inventory quantities");
      return { adjustmentGroup: data.inventoryAdjustQuantities.inventoryAdjustmentGroup };
    } catch (error) {
      handleToolError("adjust inventory quantities", error);
    }
  },
};

export { adjustInventoryQuantities };
