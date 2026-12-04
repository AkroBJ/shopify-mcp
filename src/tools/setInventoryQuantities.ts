import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { checkUserErrors, handleToolError } from "../lib/toolUtils.js";

const SetInventoryQuantitiesInputSchema = z.object({
  reason: z.enum([
    "correction", "cycle_count_available", "damaged",
    "movement_created", "movement_updated", "movement_received", "movement_canceled",
    "other", "promotion", "quality_control", "received",
    "reservation_created", "reservation_deleted", "reservation_updated",
    "restock", "safety_stock", "shrinkage"
  ]).describe("Reason for the quantity change"),
  name: z.enum(["available", "on_hand"]).describe("Which quantity to set: 'available' or 'on_hand'"),
  quantities: z
    .array(
      z.object({
        inventoryItemId: z.string().describe("Inventory item GID"),
        locationId: z.string().describe("Location GID"),
        quantity: z.number().int().describe("Absolute quantity to set"),
        changeFromQuantity: z
          .number()
          .int()
          .nullable()
          .optional()
          .describe(
            "Compare-and-set: the quantity you expect Shopify to have right now. The update fails if it differs " +
              "(protects against overwriting concurrent changes, e.g. a sale). Omit to skip the check.",
          ),
      })
    )
    .min(1)
    .describe("Quantities to set for each inventory item at each location"),
  referenceDocumentUri: z
    .string()
    .optional()
    .describe("Optional URI recorded in the inventory history, e.g. 'bexio://delivery/123' or a document URL"),
  idempotencyKey: z
    .string()
    .min(1)
    .optional()
    .describe("Idempotency key (generated automatically if omitted). Reuse the same key when retrying the same change."),
});

type SetInventoryQuantitiesInput = z.infer<typeof SetInventoryQuantitiesInputSchema>;

let shopifyClient: GraphQLClient;

const setInventoryQuantities = {
  name: "inventory-set-quantities",
  description:
    "Set absolute inventory quantities for items at specific locations. Use for inventory corrections, cycle counts, etc.",
  schema: SetInventoryQuantitiesInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: SetInventoryQuantitiesInput) => {
    try {
      const query = gql`
        #graphql

        mutation inventorySetQuantities($input: InventorySetQuantitiesInput!, $idempotencyKey: String!) {
          inventorySetQuantities(input: $input) @idempotent(key: $idempotencyKey) {
            inventoryAdjustmentGroup {
              reason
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
          // changeFromQuantity must always be sent explicitly (null = no compare check)
          quantities: input.quantities.map((q) => ({
            inventoryItemId: q.inventoryItemId,
            locationId: q.locationId,
            quantity: q.quantity,
            changeFromQuantity: q.changeFromQuantity ?? null,
          })),
        },
        idempotencyKey: input.idempotencyKey ?? randomUUID(),
      })) as {
        inventorySetQuantities: {
          inventoryAdjustmentGroup: any;
          userErrors: Array<{ field: string; message: string; code: string }>;
        };
      };

      checkUserErrors(data.inventorySetQuantities.userErrors, "set inventory quantities");

      return {
        adjustmentGroup: data.inventorySetQuantities.inventoryAdjustmentGroup,
      };
    } catch (error) {
      handleToolError("set inventory quantities", error);
    }
  },
};

export { setInventoryQuantities };
