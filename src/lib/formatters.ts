import { z } from "zod";

// ── Shared Zod schemas ────────────────────────────────────────────────

/**
 * Mailing address schema shared by createDraftOrder (shipping + billing)
 * and manageCustomerAddress. Uses countryCode/provinceCode (API input type).
 *
 * NOTE: updateOrder.shippingAddress intentionally uses country/province
 * (different Shopify input type) and is NOT shared here.
 */
export const shippingAddressSchema = z.object({
  address1: z.string().optional(),
  address2: z.string().optional(),
  city: z.string().optional(),
  company: z.string().optional(),
  countryCode: z.string().optional().describe("Two-letter country code"),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  phone: z.string().optional().describe("Phone in E.164 format, e.g. +16135551111"),
  provinceCode: z.string().optional(),
  zip: z.string().optional(),
});

// ── Shared formatters ─────────────────────────────────────────────────

type RawMoneyBag = { shopMoney: { amount: string; currencyCode: string } };

interface RawLineItemNode {
  id: string;
  title: string;
  quantity: number;
  sku?: string | null;
  originalUnitPriceSet?: RawMoneyBag;
  originalTotalSet: RawMoneyBag;
  discountedTotalSet?: RawMoneyBag;
  taxLines?: Array<{ title: string; rate: number | null; priceSet: RawMoneyBag }>;
  variant: {
    id: string;
    title: string;
    sku: string;
  } | null;
}

interface RawLineItemConnection {
  edges: Array<{ node: RawLineItemNode }>;
  pageInfo?: { hasNextPage: boolean };
}

/**
 * Format a line-item connection into a clean array.
 * Used by getOrders, getOrderById, and getCustomerOrders.
 */
export function formatLineItems(lineItems: RawLineItemConnection) {
  return lineItems.edges.map((edge) => {
    const item = edge.node;
    return {
      id: item.id,
      title: item.title,
      quantity: item.quantity,
      sku: item.sku ?? item.variant?.sku ?? null,
      unitPrice: item.originalUnitPriceSet?.shopMoney ?? null,
      originalTotal: item.originalTotalSet.shopMoney,
      discountedTotal: item.discountedTotalSet?.shopMoney ?? null,
      taxLines: (item.taxLines ?? []).map((t) => ({
        title: t.title,
        rate: t.rate,
        amount: t.priceSet.shopMoney,
      })),
      variant: item.variant
        ? {
            id: item.variant.id,
            title: item.variant.title,
            sku: item.variant.sku,
          }
        : null,
    };
  });
}

interface RawOrderNode {
  id: string;
  name: string;
  createdAt: string;
  displayFinancialStatus: string;
  displayFulfillmentStatus: string;
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  subtotalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  totalShippingPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  totalTaxSet: { shopMoney: { amount: string; currencyCode: string } };
  totalDiscountsSet?: RawMoneyBag;
  taxesIncluded?: boolean;
  currencyCode?: string;
  processedAt?: string;
  customer: {
    id: string;
    firstName: string;
    lastName: string;
    defaultEmailAddress?: { emailAddress: string } | null;
    defaultPhoneNumber?: { phoneNumber: string } | null;
  } | null;
  shippingAddress: Record<string, unknown> | null;
  lineItems: RawLineItemConnection;
  tags: string[];
  note: string | null;
}

/**
 * Format a raw order node into the standard order summary shape.
 * Used by getOrders, getCustomerOrders, and getOrderById (as a base).
 */
export function formatOrderSummary(order: RawOrderNode) {
  return {
    id: order.id,
    name: order.name,
    createdAt: order.createdAt,
    financialStatus: order.displayFinancialStatus,
    fulfillmentStatus: order.displayFulfillmentStatus,
    totalPrice: order.totalPriceSet.shopMoney,
    subtotalPrice: order.subtotalPriceSet.shopMoney,
    totalShippingPrice: order.totalShippingPriceSet.shopMoney,
    totalTax: order.totalTaxSet.shopMoney,
    totalDiscounts: order.totalDiscountsSet?.shopMoney ?? null,
    taxesIncluded: order.taxesIncluded ?? null,
    currencyCode: order.currencyCode ?? null,
    processedAt: order.processedAt ?? null,
    customer: order.customer
      ? {
          id: order.customer.id,
          firstName: order.customer.firstName,
          lastName: order.customer.lastName,
          email: order.customer.defaultEmailAddress?.emailAddress || null,
        }
      : null,
    shippingAddress: order.shippingAddress,
    lineItems: formatLineItems(order.lineItems),
    // true when the order has more line items than were fetched
    lineItemsTruncated: order.lineItems.pageInfo?.hasNextPage ?? false,
    tags: order.tags,
    note: order.note,
  };
}

/**
 * Bring an order returned in `fields` mode into the same shape as the
 * default output: money bags become { amount, currencyCode }, line items use
 * formatLineItems, and the customer exposes email/phone directly.
 */
export function normalizeOrderFields(order: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(order)) {
    if (value && typeof value === "object" && !Array.isArray(value) && "shopMoney" in value) {
      out[key] = value.shopMoney;
    } else if (key === "lineItems" && Array.isArray(value)) {
      out[key] = formatLineItems({ edges: value.map((node: any) => ({ node })) } as any);
    } else if (key === "customer" && value && typeof value === "object") {
      const { defaultEmailAddress, defaultPhoneNumber, ...rest } = value;
      out[key] = {
        ...rest,
        email: defaultEmailAddress?.emailAddress ?? null,
        ...(defaultPhoneNumber !== undefined && { phone: defaultPhoneNumber?.phoneNumber ?? null }),
      };
    } else {
      out[key] = value;
    }
  }
  return out;
}
