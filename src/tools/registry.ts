import type { ShopifyTool } from "../lib/toolUtils.js";

// Product tools
import { getProducts } from "./getProducts.js";
import { getProductById } from "./getProductById.js";
import { createProduct } from "./createProduct.js";
import { updateProduct } from "./updateProduct.js";
import { deleteProduct } from "./deleteProduct.js";
import { manageProductVariants } from "./manageProductVariants.js";
import { deleteProductVariants } from "./deleteProductVariants.js";
import { manageProductOptions } from "./manageProductOptions.js";

// Order tools
import { getOrders } from "./getOrders.js";
import { getOrderById } from "./getOrderById.js";
import { updateOrder } from "./updateOrder.js";
import { createDraftOrder } from "./createDraftOrder.js";
import { completeDraftOrder } from "./completeDraftOrder.js";
import { orderCancel } from "./orderCancel.js";
import { orderCloseOpen } from "./orderCloseOpen.js";
import { orderMarkAsPaid } from "./orderMarkAsPaid.js";
import { createFulfillment } from "./createFulfillment.js";
import { createRefund } from "./createRefund.js";

// Customer tools
import { getCustomers } from "./getCustomers.js";
import { getCustomerById } from "./getCustomerById.js";
import { getCustomerOrders } from "./getCustomerOrders.js";
import { createCustomer } from "./createCustomer.js";
import { updateCustomer } from "./updateCustomer.js";
import { deleteCustomer } from "./deleteCustomer.js";
import { mergeCustomers } from "./mergeCustomers.js";
import { manageCustomerAddress } from "./manageCustomerAddress.js";

// Metafield tools
import { getMetafields } from "./getMetafields.js";
import { setMetafields } from "./setMetafields.js";
import { deleteMetafields } from "./deleteMetafields.js";

// Convenience / cross-resource tools
import { manageTags } from "./manageTags.js";
import { manageTagsBulk } from "./manageTagsBulk.js";
import { setInventoryQuantities } from "./setInventoryQuantities.js";

// Configuration & discovery tools
import { getShopInfo } from "./getShopInfo.js";
import { getMetafieldDefinitions } from "./getMetafieldDefinitions.js";
import { getLocations } from "./getLocations.js";
import { getMarkets } from "./getMarkets.js";
import { getCollections } from "./getCollections.js";

// Enhanced order & fulfillment tools
import { getOrderTransactions } from "./getOrderTransactions.js";
import { getFulfillmentOrders } from "./getFulfillmentOrders.js";
import { getOrderRefundDetails } from "./getOrderRefundDetails.js";
import { getCollectionById } from "./getCollectionById.js";

// Inventory & pricing read tools
import { getInventoryLevels } from "./getInventoryLevels.js";
import { getInventoryItems } from "./getInventoryItems.js";
import { getPriceLists } from "./getPriceLists.js";
import { getProductVariantsDetailed } from "./getProductVariantsDetailed.js";

// Analytics & marketing (issue #18, PR #23)
import { runShopifyqlQuery } from "./runShopifyqlQuery.js";
import { getDiscounts } from "./getDiscounts.js";

// Shopify MCP parity: generic Admin GraphQL, schema, store/catalog management
import { runGraphqlQuery, runGraphqlMutation } from "./runGraphql.js";
import { introspectAdminSchema } from "./introspectAdminSchema.js";
import { searchProductVariants } from "./searchProductVariants.js";
import { adjustInventoryQuantities } from "./adjustInventoryQuantities.js";
import { manageCollection } from "./manageCollection.js";
import { getPublications, publishResource } from "./publications.js";
import { addProductMedia } from "./addProductMedia.js";
import { getThemes, getThemeFiles, upsertThemeFiles } from "./themes.js";

export const tools: ShopifyTool[] = [
  // Products (8)
  getProducts,
  getProductById,
  createProduct,
  updateProduct,
  deleteProduct,
  manageProductVariants,
  deleteProductVariants,
  manageProductOptions,
  // Orders (10)
  getOrders,
  getOrderById,
  updateOrder,
  createDraftOrder,
  completeDraftOrder,
  orderCancel,
  orderCloseOpen,
  orderMarkAsPaid,
  createFulfillment,
  createRefund,
  // Customers (8)
  getCustomers,
  getCustomerById,
  getCustomerOrders,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  mergeCustomers,
  manageCustomerAddress,
  // Metafields (3)
  getMetafields,
  setMetafields,
  deleteMetafields,
  // Convenience (3)
  manageTags,
  manageTagsBulk,
  setInventoryQuantities,
  // Configuration & discovery (5)
  getShopInfo,
  getMetafieldDefinitions,
  getLocations,
  getMarkets,
  getCollections,
  // Enhanced order & fulfillment (4)
  getOrderTransactions,
  getFulfillmentOrders,
  getOrderRefundDetails,
  getCollectionById,
  // Inventory & pricing reads (4)
  getInventoryLevels,
  getInventoryItems,
  getPriceLists,
  getProductVariantsDetailed,
  // Analytics & marketing (2)
  runShopifyqlQuery,
  getDiscounts,
  // Inventory & ERP reconciliation (2)
  searchProductVariants,
  adjustInventoryQuantities,
  // Catalog & sales channels (4)
  manageCollection,
  addProductMedia,
  getPublications,
  publishResource,
  // Themes (3)
  getThemes,
  getThemeFiles,
  upsertThemeFiles,
  // Generic Admin GraphQL (3)
  introspectAdminSchema,
  runGraphqlQuery,
  runGraphqlMutation,
];

// ── Tool safety classification ────────────────────────────────────────
//
// Read-only tools never change store data. Destructive tools delete data,
// move money, notify customers or are hard to undo; MCP clients use these
// hints to ask the user for confirmation.

const READ_ONLY_PREFIXES = ["get-", "search-", "list-"];
const EXTRA_READ_ONLY = new Set<string>([
  "run-shopifyql-query",
  "run-graphql-query",
  "introspect-admin-schema",
]);
const DESTRUCTIVE = new Set<string>([
  "delete-product",
  "delete-product-variants",
  "delete-customer",
  "delete-metafields",
  "customer-merge",
  "order-cancel",
  "refund-create",
  "order-mark-as-paid",
  "complete-draft-order",
  "create-fulfillment",
  "manage-product-options",
  "manage-customer-address",
  "inventory-set-quantities",
  "inventory-adjust-quantities",
  "manage-collection",
  "upsert-theme-files",
  "run-graphql-mutation",
]);

export function isReadOnlyTool(name: string): boolean {
  return EXTRA_READ_ONLY.has(name) || READ_ONLY_PREFIXES.some((p) => name.startsWith(p));
}

export function isDestructiveTool(name: string): boolean {
  return DESTRUCTIVE.has(name);
}

export function toolAnnotations(name: string) {
  const readOnly = isReadOnlyTool(name);
  return {
    title: name
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" "),
    readOnlyHint: readOnly,
    destructiveHint: readOnly ? false : isDestructiveTool(name),
    idempotentHint: readOnly,
    openWorldHint: false,
  };
}
