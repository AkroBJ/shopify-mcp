import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { checkUserErrors, handleToolError } from "../lib/toolUtils.js";

// Add images/videos to a product from public URLs (productUpdate with media;
// productCreateMedia is deprecated).

const AddProductMediaInputSchema = z.object({
  productId: z.string().min(1).describe("Product GID"),
  media: z
    .array(
      z.object({
        url: z.string().url().describe("Public URL of the file"),
        alt: z.string().optional().describe("Alt text"),
        mediaContentType: z.enum(["IMAGE", "VIDEO", "EXTERNAL_VIDEO", "MODEL_3D"]).default("IMAGE"),
      }),
    )
    .min(1)
    .max(50),
});

type AddProductMediaInput = z.infer<typeof AddProductMediaInputSchema>;

let shopifyClient: GraphQLClient;

const addProductMedia = {
  name: "add-product-media",
  description: "Add images or videos to a product from public URLs. Shopify downloads and processes them asynchronously.",
  schema: AddProductMediaInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
  },

  execute: async (input: AddProductMediaInput) => {
    try {
      const query = gql`
        #graphql

        mutation productAddMedia($product: ProductUpdateInput!, $media: [CreateMediaInput!]) {
          productUpdate(product: $product, media: $media) {
            product {
              id
              media(first: 50) {
                nodes {
                  id
                  alt
                  mediaContentType
                  status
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
      const data = (await shopifyClient.request(query, {
        product: { id: input.productId },
        media: input.media.map((m) => ({
          originalSource: m.url,
          mediaContentType: m.mediaContentType,
          ...(m.alt && { alt: m.alt }),
        })),
      })) as any;
      checkUserErrors(data.productUpdate.userErrors, "add product media");
      return {
        productId: data.productUpdate.product?.id,
        media: data.productUpdate.product?.media?.nodes ?? [],
      };
    } catch (error) {
      handleToolError("add product media", error);
    }
  },
};

export { addProductMedia };
