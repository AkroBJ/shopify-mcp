/**
 * Behaviour tests for tools with non-trivial logic, using the schema-backed
 * mock (requests must still be valid against the Admin API schema).
 */
import { describe, expect, it } from "vitest";
import { createSchemaClient } from "./helpers/schemaMock.js";
import { createRefund } from "../src/tools/createRefund.js";
import { setInventoryQuantities } from "../src/tools/setInventoryQuantities.js";
import { adjustInventoryQuantities } from "../src/tools/adjustInventoryQuantities.js";
import { getOrderById } from "../src/tools/getOrderById.js";
import { searchProductVariants, buildVariantQuery } from "../src/tools/searchProductVariants.js";
import { runGraphqlMutation, runGraphqlQuery, selectOperation } from "../src/tools/runGraphql.js";
import { createCustomer } from "../src/tools/createCustomer.js";
import { manageCollection } from "../src/tools/manageCollection.js";
import { upsertThemeFiles } from "../src/tools/themes.js";
import { getProducts } from "../src/tools/getProducts.js";
import { getOrders } from "../src/tools/getOrders.js";
import { runShopifyqlQuery } from "../src/tools/runShopifyqlQuery.js";
import { typeRefToString } from "../src/tools/introspectAdminSchema.js";

function setup(tool: { initialize(c: any): void }, overrides?: Record<string, unknown>) {
  const client = createSchemaClient({ overrides });
  tool.initialize(client);
  return client;
}

const money = (amount: string) => ({ shopMoney: { amount, currencyCode: "CHF" }, presentmentMoney: { amount, currencyCode: "CHF" } });

describe("refund-create", () => {
  const order = {
    order: {
      id: "gid://shopify/Order/1",
      name: "#1001",
      suggestedRefund: {
        amountSet: money("50.00"),
        subtotalSet: money("46.25"),
        totalTaxSet: money("3.75"),
        shipping: { amountSet: money("0.00") },
        suggestedTransactions: [
          { gateway: "shopify_payments", kind: "SUGGESTED_REFUND", amountSet: money("50.00"), parentTransaction: { id: "gid://shopify/OrderTransaction/9" } },
          { gateway: "gift_card", kind: "SUGGESTED_REFUND", amountSet: money("0.00"), parentTransaction: { id: "gid://shopify/OrderTransaction/8" } },
        ],
      },
    },
  };
  const input = {
    orderId: "gid://shopify/Order/1",
    refundLineItems: [{ lineItemId: "gid://shopify/LineItem/1", quantity: 1, restockType: "RETURN" }],
  };

  it("pays the money back using Shopify's suggested transactions", async () => {
    const client = setup(createRefund, order);
    await createRefund.execute(createRefund.schema.parse(input));
    const mutation = client.calls.find((c) => c.query.includes("refundCreate"))!;
    const vars = mutation.variables as any;
    expect(vars.input.transactions).toEqual([
      { orderId: "gid://shopify/Order/1", gateway: "shopify_payments", kind: "REFUND", amount: "50.00", parentId: "gid://shopify/OrderTransaction/9" },
    ]);
    expect(vars.input.currency).toBe("CHF");
    expect(vars.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(mutation.query).toContain("@idempotent(key: $idempotencyKey)");
  });

  it("records only, without transactions, when refundMoney is false", async () => {
    const client = setup(createRefund, order);
    await createRefund.execute(createRefund.schema.parse({ ...input, refundMoney: false }));
    const vars = client.calls.find((c) => c.query.includes("refundCreate"))!.variables as any;
    expect(vars.input.transactions).toBeUndefined();
  });

  it("dryRun returns the calculation without creating a refund", async () => {
    const client = setup(createRefund, order);
    const out: any = await createRefund.execute(createRefund.schema.parse({ ...input, dryRun: true }));
    expect(out.dryRun).toBe(true);
    expect(out.suggestedRefund.total).toEqual({ amount: "50.00", currencyCode: "CHF" });
    expect(client.calls.some((c) => c.query.includes("refundCreate("))).toBe(false);
  });

  it("requires something to refund", async () => {
    setup(createRefund, order);
    await expect(createRefund.execute(createRefund.schema.parse({ orderId: "gid://shopify/Order/1" }))).rejects.toThrow(
      /refundLineItems and\/or shipping/,
    );
  });
});

describe("inventory tools", () => {
  it("set: sends changeFromQuantity explicitly and an idempotency key", async () => {
    const client = setup(setInventoryQuantities);
    await setInventoryQuantities.execute(
      setInventoryQuantities.schema.parse({
        reason: "correction",
        name: "available",
        quantities: [
          { inventoryItemId: "gid://shopify/InventoryItem/1", locationId: "gid://shopify/Location/1", quantity: 5 },
          { inventoryItemId: "gid://shopify/InventoryItem/2", locationId: "gid://shopify/Location/1", quantity: 7, changeFromQuantity: 6 },
        ],
      }),
    );
    const vars = client.calls[0].variables as any;
    expect(vars.input.quantities[0]).toHaveProperty("changeFromQuantity", null);
    expect(vars.input.quantities[1].changeFromQuantity).toBe(6);
    expect(vars.input).not.toHaveProperty("ignoreCompareQuantity");
    expect(vars.idempotencyKey).toBeTruthy();
  });

  it("set: keeps a caller-provided idempotency key", async () => {
    const client = setup(setInventoryQuantities);
    await setInventoryQuantities.execute(
      setInventoryQuantities.schema.parse({
        reason: "correction",
        name: "on_hand",
        idempotencyKey: "bexio-sync-2026-12-04",
        quantities: [{ inventoryItemId: "gid://shopify/InventoryItem/1", locationId: "gid://shopify/Location/1", quantity: 1 }],
      }),
    );
    expect((client.calls[0].variables as any).idempotencyKey).toBe("bexio-sync-2026-12-04");
  });

  it("adjust: sends deltas with null compare values", async () => {
    const client = setup(adjustInventoryQuantities);
    await adjustInventoryQuantities.execute(
      adjustInventoryQuantities.schema.parse({
        reason: "received",
        changes: [{ inventoryItemId: "gid://shopify/InventoryItem/1", locationId: "gid://shopify/Location/1", delta: -2 }],
      }),
    );
    const vars = client.calls[0].variables as any;
    expect(vars.input.name).toBe("available");
    expect(vars.input.changes[0]).toEqual({
      inventoryItemId: "gid://shopify/InventoryItem/1",
      locationId: "gid://shopify/Location/1",
      delta: -2,
      changeFromQuantity: null,
    });
  });
});

describe("get-order-by-id name resolution", () => {
  const found = (name: string) => ({
    orders: { edges: [{ node: { id: "gid://shopify/Order/555", name } }] },
  });

  it("uses GIDs and long numeric IDs directly", async () => {
    const client = setup(getOrderById);
    await getOrderById.execute(getOrderById.schema.parse({ orderId: "5512345678901" }));
    expect(client.calls).toHaveLength(1);
    expect((client.calls[0].variables as any).id).toBe("gid://shopify/Order/5512345678901");
  });

  it("resolves order numbers via name:#1001", async () => {
    const client = setup(getOrderById, found("#1001"));
    await getOrderById.execute(getOrderById.schema.parse({ orderId: "1001" }));
    expect((client.calls[0].variables as any).query).toBe("name:#1001");
    expect((client.calls[1].variables as any).id).toBe("gid://shopify/Order/555");
  });

  it("resolves custom-prefixed names", async () => {
    const client = setup(getOrderById, found("AK-1001"));
    await getOrderById.execute(getOrderById.schema.parse({ orderId: "AK-1001" }));
    // first try "#AK-1001" (no exact match), then "AK-1001"
    expect(client.calls.map((c) => (c.variables as any).query).filter(Boolean)).toEqual(["name:#AK-1001", "name:AK-1001"]);
  });

  it("reports unknown names", async () => {
    setup(getOrderById, { orders: { edges: [] } });
    await expect(getOrderById.execute(getOrderById.schema.parse({ orderId: "9999" }))).rejects.toThrow(/not found/);
  });
});

describe("search-product-variants", () => {
  it("builds SKU / barcode queries", () => {
    expect(buildVariantQuery({ sku: "AK-100" })).toBe("sku:AK-100");
    expect(buildVariantQuery({ sku: "AK 10*" })).toBe("sku:AK10*");
    expect(buildVariantQuery({ sku: "A B" })).toBe('sku:"A B"');
    expect(buildVariantQuery({ barcode: "7612345678901", query: "product_status:active" })).toBe(
      "barcode:7612345678901 product_status:active",
    );
    expect(buildVariantQuery({})).toBeUndefined();
  });

  it("returns SKU, barcode and stock per location", async () => {
    setup(searchProductVariants, {
      productVariants: {
        edges: [
          {
            node: {
              id: "gid://shopify/ProductVariant/1",
              sku: "AK-1",
              barcodes: { nodes: [{ value: "7612345678901", type: "EAN" }] },
              inventoryItem: {
                id: "gid://shopify/InventoryItem/1",
                inventoryLevels: {
                  nodes: [
                    {
                      location: { id: "gid://shopify/Location/1", name: "Lager Zürich" },
                      quantities: [
                        { name: "available", quantity: 4 },
                        { name: "on_hand", quantity: 6 },
                      ],
                    },
                  ],
                },
              },
            },
          },
        ],
        pageInfo: { hasNextPage: false, hasPreviousPage: false, startCursor: null, endCursor: null },
      },
    });
    const out: any = await searchProductVariants.execute(searchProductVariants.schema.parse({ sku: "AK-1" }));
    expect(out.variants[0]).toMatchObject({
      sku: "AK-1",
      barcode: "7612345678901",
      inventoryItemId: "gid://shopify/InventoryItem/1",
      locations: [{ locationId: "gid://shopify/Location/1", location: "Lager Zürich", available: 4, on_hand: 6 }],
    });
    expect(out.pageInfo.hasNextPage).toBe(false);
  });

  it("supports backward pagination", async () => {
    const client = setup(searchProductVariants);
    await searchProductVariants.execute(searchProductVariants.schema.parse({ before: "cur", limit: 5 }));
    expect(client.calls[0].variables).toMatchObject({ last: 5, before: "cur" });
  });
});

describe("generic GraphQL tools", () => {
  it("selectOperation honours operationName and keeps fragments", () => {
    const doc = "query A { shop { ...F } } query B { shop { id } } fragment F on Shop { name }";
    const op = selectOperation(doc, "A");
    expect(op.standalone).toContain("query A");
    expect(op.standalone).toContain("fragment F");
    expect(op.standalone).not.toContain("query B");
    expect(() => selectOperation(doc)).toThrow(/operationName/);
  });

  it("run-graphql-query rejects mutations", async () => {
    setup(runGraphqlQuery);
    await expect(
      runGraphqlQuery.execute(runGraphqlQuery.schema.parse({ query: "mutation { tagsAdd(id: \"x\", tags: [\"a\"]) { userErrors { message } } }" })),
    ).rejects.toThrow(/Only queries/);
  });

  it("run-graphql-mutation rejects queries", async () => {
    setup(runGraphqlMutation);
    await expect(runGraphqlMutation.execute(runGraphqlMutation.schema.parse({ query: "{ shop { name } }" }))).rejects.toThrow(
      /Only mutations/,
    );
  });

  it("run-graphql-query runs a valid query with variables", async () => {
    setup(runGraphqlQuery);
    const out: any = await runGraphqlQuery.execute(
      runGraphqlQuery.schema.parse({ query: "query P($id: ID!) { product(id: $id) { title } }", variables: { id: "gid://shopify/Product/1" } }),
    );
    expect(out.data.product.title).toBe("text");
  });

  it("typeRefToString renders wrappers", () => {
    expect(
      typeRefToString({ kind: "NON_NULL", name: null, ofType: { kind: "LIST", name: null, ofType: { kind: "NON_NULL", name: null, ofType: { kind: "OBJECT", name: "Product", ofType: null } } } }),
    ).toBe("[Product!]!");
  });
});

describe("create-customer", () => {
  it("creates addresses with customerAddressCreate instead of the deprecated input", async () => {
    const client = setup(createCustomer);
    await createCustomer.execute(
      createCustomer.schema.parse({
        firstName: "Anna",
        email: "anna@example.com",
        addresses: [
          { address1: "Bahnhofstrasse 1", city: "Zürich", zip: "8001", countryCode: "CH" },
          { address1: "Rue 2", city: "Genève", zip: "1201", countryCode: "CH" },
        ],
      }),
    );
    expect((client.calls[0].variables as any).input).not.toHaveProperty("addresses");
    const addressCalls = client.calls.filter((c) => c.query.includes("customerAddressCreate"));
    expect(addressCalls).toHaveLength(2);
    expect((addressCalls[0].variables as any).setAsDefault).toBe(true);
    expect((addressCalls[1].variables as any).setAsDefault).toBe(false);
  });
});

describe("manage-collection", () => {
  it("adds products to an existing conditions source", async () => {
    const client = setup(manageCollection, {
      collection: { id: "gid://shopify/Collection/1", sources: [{ __typename: "CollectionConditionsSource", id: "gid://shopify/CollectionConditionsSource/7", title: "Products" }] },
    });
    await manageCollection.execute(
      manageCollection.schema.parse({ action: "update", id: "gid://shopify/Collection/1", addProductIds: ["gid://shopify/Product/2"] }),
    );
    const update = client.calls.find((c) => c.query.includes("collectionUpdate"))!;
    expect((update.variables as any).collection.sourcesToUpdate[0].condition).toEqual({
      id: "gid://shopify/CollectionConditionsSource/7",
      inclusion: { selectionsToAdd: [{ productId: "gid://shopify/Product/2" }] },
    });
  });

  it("creates a collection with products", async () => {
    const client = setup(manageCollection);
    await manageCollection.execute(
      manageCollection.schema.parse({ action: "create", title: "Sale", addProductIds: ["gid://shopify/Product/2"] }),
    );
    expect((client.calls[0].variables as any).collection.sources[0].source.inclusion.selections).toEqual([
      { productId: "gid://shopify/Product/2" },
    ]);
  });
});

describe("upsert-theme-files", () => {
  const files = { themeId: "gid://shopify/OnlineStoreTheme/1", files: [{ filename: "snippets/x.liquid", content: "hi" }] };

  it("refuses the live theme without explicit permission", async () => {
    setup(upsertThemeFiles, { theme: { id: "gid://shopify/OnlineStoreTheme/1", role: "MAIN" } });
    await expect(upsertThemeFiles.execute(upsertThemeFiles.schema.parse(files))).rejects.toThrow(/live \(MAIN\) theme/);
  });

  it("writes to an unpublished theme", async () => {
    const client = setup(upsertThemeFiles, { theme: { id: "gid://shopify/OnlineStoreTheme/1", role: "UNPUBLISHED" } });
    await upsertThemeFiles.execute(upsertThemeFiles.schema.parse(files));
    const call = client.calls.find((c) => c.query.includes("themeFilesUpsert"))!;
    expect((call.variables as any).files[0]).toEqual({ filename: "snippets/x.liquid", body: { type: "TEXT", value: "hi" } });
  });
});

describe("list tools", () => {
  it("get-products splits multi-word title searches", async () => {
    const client = setup(getProducts);
    await getProducts.execute(getProducts.schema.parse({ searchTitle: "Blue  Shirt", query: "status:active" }));
    expect((client.calls[0].variables as any).query).toBe("title:*Blue* title:*Shirt* status:active");
  });

  it("get-orders: before cursor uses last (issue #15)", async () => {
    const client = setup(getOrders);
    await getOrders.execute(getOrders.schema.parse({ before: "c1", limit: 20 }));
    expect(client.calls[0].variables).toMatchObject({ last: 20, before: "c1" });
    expect(client.calls[0].variables).not.toHaveProperty("first");
  });

  it("get-orders: status filter combined with raw query", async () => {
    const client = setup(getOrders);
    await getOrders.execute(getOrders.schema.parse({ status: "open", query: "financial_status:paid" }));
    expect((client.calls[0].variables as any).query).toBe("status:open financial_status:paid");
  });
});

describe("run-shopifyql-query", () => {
  it("maps positional rows to objects", async () => {
    setup(runShopifyqlQuery, {
      shopifyqlQuery: {
        parseErrors: [],
        parseWarnings: [],
        tableData: {
          columns: [
            { name: "product_title", dataType: "STRING", displayName: "Product" },
            { name: "total_sales", dataType: "MONEY", displayName: "Total sales" },
          ],
          rows: [["Widget", "120.00"]],
        },
      },
    });
    const out: any = await runShopifyqlQuery.execute({ query: "FROM sales SHOW total_sales GROUP BY product_title" });
    expect(out.rows).toEqual([{ product_title: "Widget", total_sales: "120.00" }]);
  });

  it("surfaces parse errors", async () => {
    setup(runShopifyqlQuery, { shopifyqlQuery: { parseErrors: ["Unexpected token"], parseWarnings: [], tableData: null } });
    await expect(runShopifyqlQuery.execute({ query: "FROM x" })).rejects.toThrow(/parse error: Unexpected token/);
  });
});
