import type { GraphQLClient } from "../lib/shopifyClient.js";
import { z } from "zod";
import { handleToolError } from "../lib/toolUtils.js";
import { cursorParams, pageVariables } from "../lib/pagination.js";
import { defineProjection, countOnlyParam, fetchCount } from "../lib/projection.js";

/** Selectable fields for products */
const productProjection = defineProjection({
  id: "id",
  title: "title",
  description: "description",
  handle: "handle",
  status: "status",
  createdAt: "createdAt",
  updatedAt: "updatedAt",
  totalInventory: "totalInventory",
  priceRange: "priceRangeV2 { minVariantPrice { amount currencyCode } maxVariantPrice { amount currencyCode } }",
  media: "media(first: 1) { edges { node { ... on MediaImage { id image { url altText } } } } }",
  variants: "variants(first: 10) { edges { node { id title price inventoryQuantity sku } } pageInfo { hasNextPage } }",
});

// Input schema for getProducts
const GetProductsInputSchema = z.object({
  searchTitle: z.string().optional().describe("Search by title (convenience filter, wraps in title:*...*). Use 'query' for advanced filtering."),
  limit: z.number().min(1).max(250).default(10)
    .describe("Number of products to return (default 10, max 250)"),
  ...cursorParams(),
  sortKey: z.enum([
    "CREATED_AT", "ID", "INVENTORY_TOTAL", "PRODUCT_TYPE",
    "PUBLISHED_AT", "RELEVANCE", "TITLE", "UPDATED_AT", "VENDOR"
  ]).optional().describe("Sort key for products"),
  reverse: z.boolean().optional().describe("Reverse the sort order"),
  query: z.string().optional().describe("Raw query string for advanced filtering (e.g. 'status:active vendor:Nike tag:sale')"),
  fields: productProjection.fieldsParam({ noun: "product" }),
  countOnly: countOnlyParam(),
});

type GetProductsInput = z.infer<typeof GetProductsInputSchema>;

// Will be initialized in index.ts
let shopifyClient: GraphQLClient;

const getProducts = {
  name: "get-products",
  description: "Get all products or search by title. Supports field selection via 'fields' and 'countOnly' to get just the count.",
  schema: GetProductsInputSchema,

  // Add initialize method to set up the GraphQL client
  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: GetProductsInput) => {
    try {
      const { searchTitle, limit, after, before, sortKey, reverse, query: rawQuery, fields, countOnly } = input;

      // Build query string from convenience filters and raw query
      const queryParts: string[] = [];
      if (searchTitle) {
        // Each word becomes its own wildcard term, so "Blue Shirt" matches titles
        // containing both words instead of producing a broken search expression.
        for (const word of searchTitle.trim().split(/\s+/).filter(Boolean)) {
          queryParts.push(`title:*${word.replace(/[\\"():]/g, "")}*`);
        }
      }
      if (rawQuery) {
        queryParts.push(rawQuery);
      }
      const queryFilter = queryParts.join(" ") || undefined;

      // Count-only mode: return just the count
      if (countOnly) {
        return fetchCount(shopifyClient, "productsCount", queryFilter);
      }

      const query = `
        query GetProducts($query: String, $first: Int, $last: Int, $after: String, $before: String, $sortKey: ProductSortKeys, $reverse: Boolean) {
          products(first: $first, last: $last, query: $query, after: $after, before: $before, sortKey: $sortKey, reverse: $reverse) {
            edges {
              node {
                ${productProjection.selection(fields)}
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

      const variables = {
                query: queryFilter,
        ...pageVariables(limit, after, before),
        ...(sortKey && { sortKey }),
        ...(reverse !== undefined && { reverse })
      };

      const data = (await shopifyClient.request(query, variables)) as {
        products: any;
      };

      // When custom fields are specified, flatten connection fields to match default format
      if (fields) {
        const products = data.products.edges.map((edge: any) => {
          const product: any = productProjection.normalize(edge.node);
          if (product.priceRange) {
            product.priceRange = {
              minPrice: product.priceRange.minVariantPrice,
              maxPrice: product.priceRange.maxVariantPrice,
            };
          }
          return product;
        });
        return {
          products,
          pageInfo: data.products.pageInfo
        };
      }

      // Default: full formatting
      const products = data.products.edges.map((edge: any) => {
        const product = edge.node;

        // Format variants
        const variants = product.variants.edges.map((variantEdge: any) => ({
          id: variantEdge.node.id,
          title: variantEdge.node.title,
          price: variantEdge.node.price,
          inventoryQuantity: variantEdge.node.inventoryQuantity,
          sku: variantEdge.node.sku
        }));

        // Get first image if it exists
        const firstMedia = product.media.edges.find((e: any) => e.node.image);
        const imageUrl = firstMedia?.node.image?.url || null;

        return {
          id: product.id,
          title: product.title,
          description: product.description,
          handle: product.handle,
          status: product.status,
          createdAt: product.createdAt,
          updatedAt: product.updatedAt,
          totalInventory: product.totalInventory,
          priceRange: {
            minPrice: {
              amount: product.priceRangeV2.minVariantPrice.amount,
              currencyCode: product.priceRangeV2.minVariantPrice.currencyCode
            },
            maxPrice: {
              amount: product.priceRangeV2.maxVariantPrice.amount,
              currencyCode: product.priceRangeV2.maxVariantPrice.currencyCode
            }
          },
          imageUrl,
          variants,
          // more variants exist than were returned: use get-product-variants-detailed
          variantsTruncated: product.variants.pageInfo?.hasNextPage ?? false
        };
      });

      return {
        products,
        pageInfo: data.products.pageInfo
      };
    } catch (error) {
      handleToolError("fetch products", error);
    }
  }
};

export { getProducts };
