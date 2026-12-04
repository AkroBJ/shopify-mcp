import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { edgesToNodes, handleToolError } from "../lib/toolUtils.js";
import { cursorParams, pageVariables } from "../lib/pagination.js";

// Read discounts (code and automatic). Idea taken from upstream PR #23
// (get-discount), rewritten for the current discountNodes API.

const GetDiscountsInputSchema = z.object({
  query: z
    .string()
    .optional()
    .describe(
      "Shopify search syntax, e.g. 'status:active', 'type:percentage', 'title:Summer*' or a discount code via 'code:SUMMER10'",
    ),
  limit: z.number().min(1).max(250).default(25).describe("Number of discounts to return (default 25, max 250)"),
  ...cursorParams(),
});

type GetDiscountsInput = z.infer<typeof GetDiscountsInputSchema>;

let shopifyClient: GraphQLClient;

const getDiscounts = {
  name: "get-discounts",
  description:
    "List discounts (code and automatic) with title, status, validity period, summary, usage and codes. Requires the read_discounts scope.",
  schema: GetDiscountsInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: GetDiscountsInput) => {
    try {
      const query = gql`
        #graphql

        fragment DiscountCommon on Discount {
          __typename
          ... on DiscountCodeBasic { title status summary startsAt endsAt asyncUsageCount usageLimit codes(first: 5) { nodes { code } } }
          ... on DiscountCodeBxgy { title status summary startsAt endsAt asyncUsageCount usageLimit codes(first: 5) { nodes { code } } }
          ... on DiscountCodeFreeShipping { title status summary startsAt endsAt asyncUsageCount usageLimit codes(first: 5) { nodes { code } } }
          ... on DiscountCodeApp { title status startsAt endsAt asyncUsageCount usageLimit codes(first: 5) { nodes { code } } }
          ... on DiscountAutomaticBasic { title status summary startsAt endsAt asyncUsageCount }
          ... on DiscountAutomaticBxgy { title status summary startsAt endsAt asyncUsageCount }
          ... on DiscountAutomaticFreeShipping { title status summary startsAt endsAt asyncUsageCount }
          ... on DiscountAutomaticApp { title status startsAt endsAt asyncUsageCount }
        }

        query GetDiscounts($query: String, $first: Int, $last: Int, $after: String, $before: String) {
          discountNodes(query: $query, first: $first, last: $last, after: $after, before: $before) {
            edges {
              node {
                id
                discount {
                  ...DiscountCommon
                }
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

      const data = (await shopifyClient.request(query, {
        query: input.query,
        ...pageVariables(input.limit, input.after, input.before),
      })) as { discountNodes: any };

      const discounts = edgesToNodes(data.discountNodes).map((node: any) => {
        const d = node.discount ?? {};
        return {
          id: node.id,
          type: d.__typename,
          title: d.title,
          status: d.status,
          summary: d.summary ?? null,
          startsAt: d.startsAt,
          endsAt: d.endsAt ?? null,
          usageCount: d.asyncUsageCount,
          usageLimit: d.usageLimit ?? null,
          codes: d.codes ? d.codes.nodes.map((c: { code: string }) => c.code) : [],
        };
      });

      return { discounts, pageInfo: data.discountNodes.pageInfo };
    } catch (error) {
      handleToolError("fetch discounts", error);
    }
  },
};

export { getDiscounts };
