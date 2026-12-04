import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { edgesToNodes, handleToolError } from "../lib/toolUtils.js";

const GetLocationsInputSchema = z.object({
  after: z.string().optional().describe("Cursor for the next page (pageInfo.endCursor from the previous response)"),
  includeInactive: z
    .boolean()
    .default(false)
    .optional()
    .describe("Whether to include deactivated locations (default false)"),
  first: z
    .number()
    .min(1)
    .max(100)
    .default(50)
    .optional()
    .describe("Number of locations to return (default 50, max 100)"),
});
type GetLocationsInput = z.infer<typeof GetLocationsInputSchema>;

let shopifyClient: GraphQLClient;

const getLocations = {
  name: "get-locations",
  description:
    "Get all inventory/fulfillment locations with addresses, capabilities, and active status",
  schema: GetLocationsInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: GetLocationsInput) => {
    try {
      const query = gql`
        #graphql

        query GetLocations($first: Int!, $after: String, $includeInactive: Boolean!) {
          locations(first: $first, after: $after, includeInactive: $includeInactive) {
            edges {
              node {
                id
                name
                isActive
                isFulfillmentService
                fulfillsOnlineOrders
                shipsInventory
                hasActiveInventory
                hasUnfulfilledOrders
                address {
                  address1
                  address2
                  city
                  province
                  provinceCode
                  country
                  countryCode
                  zip
                  phone
                  latitude
                  longitude
                }
                fulfillmentService {
                  serviceName
                  handle
                }
                localPickupSettingsV2 {
                  instructions
                  pickupTime
                }
              }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      `;

      const variables = {
        first: input.first ?? 50,
        after: input.after,
        includeInactive: input.includeInactive ?? false,
      };

      const data: any = await shopifyClient.request(query, variables);
      const locations = edgesToNodes(data.locations);

      return {
        locationsCount: locations.length,
        locations,
        pageInfo: data.locations.pageInfo,
      };
    } catch (error) {
      handleToolError("fetch locations", error);
    }
  },
};

export { getLocations };
