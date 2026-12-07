import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { checkUserErrors, handleToolError } from "../lib/toolUtils.js";

// Create, update and delete collections and add/remove products, using the
// collection "sources" model of API 2026-10 (collectionAddProducts and
// CollectionInput are deprecated).

const ManageCollectionInputSchema = z.object({
  action: z.enum(["create", "update", "delete"]).describe("What to do"),
  id: z.string().optional().describe("Collection GID (required for update and delete)"),
  title: z.string().optional().describe("Title (required for create)"),
  descriptionHtml: z.string().optional(),
  handle: z.string().optional(),
  sortOrder: z
    .enum(["ALPHA_ASC", "ALPHA_DESC", "BEST_SELLING", "CREATED", "CREATED_DESC", "MANUAL", "PRICE_ASC", "PRICE_DESC"])
    .optional(),
  templateSuffix: z.string().optional(),
  seo: z.object({ title: z.string().optional(), description: z.string().optional() }).optional(),
  imageUrl: z.string().url().optional().describe("Public image URL for the collection image"),
  imageAlt: z.string().optional(),
  addProductIds: z.array(z.string()).max(250).optional().describe("Product GIDs to add (create/update)"),
  removeProductIds: z.array(z.string()).max(250).optional().describe("Product GIDs to remove (update)"),
});

type ManageCollectionInput = z.infer<typeof ManageCollectionInputSchema>;

let shopifyClient: GraphQLClient;

const COLLECTION_FIELDS = `
  id
  title
  handle
  updatedAt
  productsCount { count }
`;

const CREATE = gql`
  #graphql

  mutation collectionCreate($collection: CollectionCreateInput!) {
    collectionCreate(collection: $collection) {
      collection { ${COLLECTION_FIELDS} }
      userErrors { field message }
    }
  }
`;

const UPDATE = gql`
  #graphql

  mutation collectionUpdate($collection: CollectionUpdateInput!) {
    collectionUpdate(collection: $collection) {
      collection { ${COLLECTION_FIELDS} }
      userErrors { field message }
    }
  }
`;

const DELETE = gql`
  #graphql

  mutation collectionDelete($input: CollectionDeleteInput!) {
    collectionDelete(input: $input) {
      deletedCollectionId
      userErrors { field message }
    }
  }
`;

const SOURCES = gql`
  #graphql

  query CollectionSources($id: ID!) {
    collection(id: $id) {
      id
      sources {
        __typename
        id
        title
      }
    }
  }
`;

function baseFields(input: ManageCollectionInput): Record<string, unknown> {
  return {
    ...(input.title !== undefined && { title: input.title }),
    ...(input.descriptionHtml !== undefined && { descriptionHtml: input.descriptionHtml }),
    ...(input.handle !== undefined && { handle: input.handle }),
    ...(input.sortOrder && { sortOrder: input.sortOrder }),
    ...(input.templateSuffix !== undefined && { templateSuffix: input.templateSuffix }),
    ...(input.seo && { seo: input.seo }),
    ...(input.imageUrl && { image: { src: input.imageUrl, ...(input.imageAlt && { altText: input.imageAlt }) } }),
  };
}

/** productsCount { count } -> number (updated asynchronously by Shopify) */
const flattenCount = (c: any) =>
  c ? { ...c, productsCount: c.productsCount?.count ?? null } : c;

const selections = (ids: string[]) => ids.map((productId) => ({ productId }));

const manageCollection = {
  name: "manage-collection",
  description:
    "Create, update or delete a collection and add/remove products. For smart (rule-based) collection conditions use run-graphql-mutation.",
  schema: ManageCollectionInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: ManageCollectionInput) => {
    try {
      if (input.action === "delete") {
        if (!input.id) throw new Error("id is required for delete");
        const data = (await shopifyClient.request(DELETE, { input: { id: input.id } })) as any;
        checkUserErrors(data.collectionDelete.userErrors, "delete collection");
        return { deletedCollectionId: data.collectionDelete.deletedCollectionId };
      }

      if (input.action === "create") {
        if (!input.title) throw new Error("title is required for create");
        const collection: Record<string, unknown> = { ...baseFields(input) };
        if (input.addProductIds?.length) {
          collection.sources = [
            { source: { title: "Products", inclusion: { selections: selections(input.addProductIds) } } },
          ];
        }
        const data = (await shopifyClient.request(CREATE, { collection })) as any;
        checkUserErrors(data.collectionCreate.userErrors, "create collection");
        return { collection: flattenCount(data.collectionCreate.collection) };
      }

      // update
      if (!input.id) throw new Error("id is required for update");
      const collection: Record<string, unknown> = { id: input.id, ...baseFields(input) };
      if (input.addProductIds?.length || input.removeProductIds?.length) {
        const src = (await shopifyClient.request(SOURCES, { id: input.id })) as any;
        if (!src.collection) throw new Error(`Collection not found: ${input.id}`);
        const conditionSource = (src.collection.sources ?? []).find(
          (s: any) => s.__typename === "CollectionConditionsSource",
        );
        if (conditionSource) {
          collection.sourcesToUpdate = [
            {
              condition: {
                id: conditionSource.id,
                inclusion: {
                  ...(input.addProductIds?.length && { selectionsToAdd: selections(input.addProductIds) }),
                  ...(input.removeProductIds?.length && { selectionsToRemove: selections(input.removeProductIds) }),
                },
              },
            },
          ];
        } else if (input.addProductIds?.length) {
          collection.sourcesToCreate = [
            { source: { title: "Products", inclusion: { selections: selections(input.addProductIds) } } },
          ];
        } else {
          throw new Error("The collection has no product source to remove products from");
        }
      }
      const data = (await shopifyClient.request(UPDATE, { collection })) as any;
      checkUserErrors(data.collectionUpdate.userErrors, "update collection");
      return { collection: flattenCount(data.collectionUpdate.collection) };
    } catch (error) {
      handleToolError(`${input.action} collection`, error);
    }
  },
};

export { manageCollection };
