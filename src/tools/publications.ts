import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { checkUserErrors, edgesToNodes, handleToolError } from "../lib/toolUtils.js";

// Sales channels (publications) and publishing products/collections to them.
// Requires read_publications / write_publications.

let readClient: GraphQLClient;
let writeClient: GraphQLClient;

const GetPublicationsInputSchema = z.object({
  limit: z.number().min(1).max(100).default(50).describe("Number of publications to return"),
});

const getPublications = {
  name: "get-publications",
  description: "List sales channels / publications (Online Store, POS, Shop, …) with their IDs, for use with publish-resource.",
  schema: GetPublicationsInputSchema,

  initialize(client: GraphQLClient) {
    readClient = client;
  },

  execute: async (input: z.infer<typeof GetPublicationsInputSchema>) => {
    try {
      const query = gql`
        #graphql

        query GetPublications($first: Int!) {
          publications(first: $first) {
            edges {
              node {
                id
                catalog {
                  title
                }
                channels(first: 1) {
                  nodes {
                    name
                  }
                }
                autoPublish
                supportsFuturePublishing
              }
            }
          }
        }
      `;
      const data = (await readClient.request(query, { first: input.limit })) as any;
      return {
        publications: edgesToNodes<any>(data.publications).map((p) => ({
          id: p.id,
          // Prefer the sales channel name ("Online Store") over the catalog title
          name: p.channels?.nodes?.[0]?.name ?? p.catalog?.title ?? null,
          autoPublish: p.autoPublish,
          supportsFuturePublishing: p.supportsFuturePublishing,
        })),
      };
    } catch (error) {
      handleToolError("fetch publications", error);
    }
  },
};

const PublishResourceInputSchema = z.object({
  id: z.string().min(1).describe("GID of the product or collection to (un)publish"),
  publicationIds: z.array(z.string()).min(1).describe("Publication GIDs from get-publications"),
  action: z.enum(["publish", "unpublish"]).default("publish"),
  publishDate: z
    .string()
    .optional()
    .describe("ISO 8601 date to schedule publishing (only for publications that support future publishing)"),
});

const publishResource = {
  name: "publish-resource",
  description: "Publish or unpublish a product or collection on one or more sales channels (publications).",
  schema: PublishResourceInputSchema,

  initialize(client: GraphQLClient) {
    writeClient = client;
  },

  execute: async (input: z.infer<typeof PublishResourceInputSchema>) => {
    try {
      const publish = gql`
        #graphql

        mutation publishablePublish($id: ID!, $input: [PublicationInput!]!) {
          publishablePublish(id: $id, input: $input) {
            userErrors { field message }
          }
        }
      `;
      const unpublish = gql`
        #graphql

        mutation publishableUnpublish($id: ID!, $input: [PublicationInput!]!) {
          publishableUnpublish(id: $id, input: $input) {
            userErrors { field message }
          }
        }
      `;
      const variables = {
        id: input.id,
        input: input.publicationIds.map((publicationId) => ({
          publicationId,
          ...(input.action === "publish" && input.publishDate && { publishDate: input.publishDate }),
        })),
      };
      if (input.action === "publish") {
        const data = (await writeClient.request(publish, variables)) as any;
        checkUserErrors(data.publishablePublish.userErrors, "publish resource");
      } else {
        const data = (await writeClient.request(unpublish, variables)) as any;
        checkUserErrors(data.publishableUnpublish.userErrors, "unpublish resource");
      }
      return { id: input.id, action: input.action, publicationIds: input.publicationIds };
    } catch (error) {
      handleToolError(`${input.action} resource`, error);
    }
  },
};

export { getPublications, publishResource };
