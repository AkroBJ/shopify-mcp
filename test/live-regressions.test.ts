/**
 * Regression tests for bugs found while testing against the live test shop
 * (MCPTest, 2026-12-07). Each test reproduces the live failure.
 */
import { describe, expect, it } from "vitest";
import { createSchemaClient } from "./helpers/schemaMock.js";
import { getProductById } from "../src/tools/getProductById.js";
import { getMetafields } from "../src/tools/getMetafields.js";
import { updateCustomer } from "../src/tools/updateCustomer.js";
import { deleteCustomer } from "../src/tools/deleteCustomer.js";
import { getCustomerById } from "../src/tools/getCustomerById.js";
import { getCollections } from "../src/tools/getCollections.js";
import { getPublications } from "../src/tools/publications.js";
import { getOrderById } from "../src/tools/getOrderById.js";
import { createCustomer } from "../src/tools/createCustomer.js";
import { normalizeOrderFields } from "../src/lib/formatters.js";

function setup(tool: { initialize(c: any): void }, overrides?: Record<string, unknown>) {
  const client = createSchemaClient({ overrides });
  tool.initialize(client);
  return client;
}

describe("live regressions", () => {
  it("get-product-by-id accepts a bare numeric ID (live: INVALID_VARIABLE)", async () => {
    const client = setup(getProductById);
    await getProductById.execute(getProductById.schema.parse({ productId: "11204899963219" }));
    expect((client.calls[0].variables as any).id).toBe("gid://shopify/Product/11204899963219");
  });

  it("get-metafields returns the plain key also with the 'keys' filter (live: 'custom.specs')", async () => {
    setup(getMetafields, {
      node: {
        __typename: "Product",
        metafields: {
          edges: [{ node: { id: "gid://shopify/Metafield/1", namespace: "custom", key: "custom.specs", value: "{}", type: "json" } }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    });
    const out: any = await getMetafields.execute(
      getMetafields.schema.parse({ ownerId: "gid://shopify/Product/1", keys: ["custom.specs"] }),
    );
    expect(out.metafields[0].key).toBe("specs");
  });

  it("update-customer sends marketing consent via its own mutation (live: customerUpdate rejected it)", async () => {
    const client = setup(updateCustomer);
    await updateCustomer.execute(
      updateCustomer.schema.parse({
        id: "gid://shopify/Customer/12436992262483",
        note: "x",
        emailMarketingConsent: { marketingState: "UNSUBSCRIBED" },
      }),
    );
    const update = client.calls.find((c) => c.query.includes("customerUpdate("))!;
    expect((update.variables as any).input).not.toHaveProperty("emailMarketingConsent");
    expect((update.variables as any).input.id).toBe("gid://shopify/Customer/12436992262483");
    const consent = client.calls.find((c) => c.query.includes("customerEmailMarketingConsentUpdate"))!;
    expect((consent.variables as any).input).toEqual({
      customerId: "gid://shopify/Customer/12436992262483",
      emailMarketingConsent: { marketingState: "UNSUBSCRIBED" },
    });
    expect(() =>
      updateCustomer.schema.parse({ id: "1", emailMarketingConsent: { marketingState: "NOT_SUBSCRIBED" } }),
    ).toThrow();
  });

  it("delete-customer accepts a GID like the other customer tools", async () => {
    const client = setup(deleteCustomer);
    await deleteCustomer.execute(deleteCustomer.schema.parse({ id: "gid://shopify/Customer/5" }));
    expect(JSON.stringify(client.calls[0].variables)).toContain("gid://shopify/Customer/5");
    expect(JSON.stringify(client.calls[0].variables)).not.toContain("Customer/gid:");
  });

  it("customer addresses include their ID (needed for manage-customer-address)", async () => {
    const client = setup(getCustomerById);
    await getCustomerById.execute(getCustomerById.schema.parse({ id: "1", fields: ["addresses", "defaultAddress"] }));
    expect(client.calls[0].query).toMatch(/addressesV2\(first: 10\) \{ edges \{ node \{ id /);
    expect(client.calls[0].query).toMatch(/defaultAddress \{ id /);
  });

  it("create-customer reports the first created address as default (live: null)", async () => {
    setup(createCustomer);
    const out: any = await createCustomer.execute(
      createCustomer.schema.parse({
        firstName: "A",
        addresses: [{ address1: "Bahnhofstrasse 1", city: "Zürich", zip: "8001", countryCode: "CH" }],
      }),
    );
    expect(out.customer.defaultAddress).not.toBeNull();
  });

  it("collections return productsCount as a number", async () => {
    setup(getCollections);
    const out: any = await getCollections.execute(getCollections.schema.parse({ fields: ["title", "productsCount"] }));
    expect(out.collections[0].productsCount).toBe(3);
  });

  it("publications show the sales channel name, not the catalog title", async () => {
    setup(getPublications, {
      publications: {
        edges: [
          {
            node: {
              id: "gid://shopify/Publication/1",
              autoPublish: false,
              supportsFuturePublishing: true,
              catalog: { title: "Channel Catalog 1 for Online Store" },
              channels: { nodes: [{ name: "Online Store" }] },
            },
          },
        ],
      },
    });
    const out: any = await getPublications.execute({ limit: 10 });
    expect(out.publications[0].name).toBe("Online Store");
  });

  it("fields mode returns orders in the same flat format as the default mode", async () => {
    setup(getOrderById);
    const out: any = await getOrderById.execute(
      getOrderById.schema.parse({ orderId: "gid://shopify/Order/1", fields: ["totalPrice", "lineItems", "customer"] }),
    );
    expect(out.order.totalPrice).toEqual({ amount: "10.00", currencyCode: expect.any(String) });
    expect(out.order.lineItems[0]).toHaveProperty("unitPrice");
    expect(out.order.lineItems[0]).not.toHaveProperty("originalUnitPriceSet");
    expect(out.order.customer).toHaveProperty("email");
    expect(out.order.customer).not.toHaveProperty("defaultEmailAddress");
  });

  it("normalizeOrderFields leaves plain values alone", () => {
    expect(normalizeOrderFields({ name: "#1", tags: ["a"], note: null })).toEqual({ name: "#1", tags: ["a"], note: null });
  });
});
