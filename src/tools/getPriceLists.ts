import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { edgesToNodes, handleToolError } from "../lib/toolUtils.js";

const GetPriceListsInputSchema = z.object({
  after: z.string().optional().describe("Cursor for the next page (pageInfo.endCursor from the previous response)"),
  first: z
    .number()
    .min(1)
    .max(50)
    .default(25)
    .optional()
    .describe("Number of price lists to return (default 25, max 50)"),
});
type GetPriceListsInput = z.infer<typeof GetPriceListsInputSchema>;

let shopifyClient: GraphQLClient;

const getPriceLists = {
  name: "get-price-lists",
  description:
    "Get all price lists with their currency, fixed/relative adjustments, and associated catalog context",
  schema: GetPriceListsInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: GetPriceListsInput) => {
    try {
      const query = gql`
        #graphql

        query GetPriceLists($first: Int!, $after: String) {
          priceLists(first: $first, after: $after) {
            edges {
              node {
                id
                name
                currency
                fixedPricesCount
                parent {
                  adjustment {
                    type
                    value
                  }
                }
                catalog {
                  ... on MarketCatalog {
                    id
                    title
                  }
                }
                prices(first: 10) {
                  edges {
                    node {
                      variant {
                        id
                        title
                        product {
                          id
                          title
                        }
                      }
                      price {
                        amount
                        currencyCode
                      }
                      compareAtPrice {
                        amount
                        currencyCode
                      }
                      originType
                    }
                  }
                }
              }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      `;

      const variables = {
        first: input.first ?? 25,
        after: input.after,
      };

      const data: any = await shopifyClient.request(query, variables);
      const priceLists = edgesToNodes(data.priceLists).map(
        (priceList: any) => ({
          ...priceList,
          prices: edgesToNodes(priceList.prices),
        }),
      );

      return {
        priceListsCount: priceLists.length,
        priceLists,
        pageInfo: data.priceLists.pageInfo,
      };
    } catch (error) {
      handleToolError("fetch price lists", error);
    }
  },
};

export { getPriceLists };
