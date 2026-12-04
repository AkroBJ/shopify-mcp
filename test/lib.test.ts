import { describe, expect, it } from "vitest";
import { pageVariables, cursorParams } from "../src/lib/pagination.js";
import { defineProjection, fetchCount } from "../src/lib/projection.js";
import { checkUserErrors, handleToolError, quoteSearchValue, edgesToNodes } from "../src/lib/toolUtils.js";
import { formatOrderSummary } from "../src/lib/formatters.js";
import { z } from "zod";

describe("pagination", () => {
  it("uses first/after for forward paging", () => {
    expect(pageVariables(10)).toEqual({ first: 10 });
    expect(pageVariables(10, "abc")).toEqual({ first: 10, after: "abc" });
  });
  it("uses last/before for backward paging (first+before is rejected by Shopify)", () => {
    expect(pageVariables(10, undefined, "xyz")).toEqual({ last: 10, before: "xyz" });
  });
  it("rejects after and before together", () => {
    expect(() => pageVariables(10, "a", "b")).toThrow(/either 'after' or 'before'/);
  });
  it("exposes optional cursor params", () => {
    const schema = z.object(cursorParams());
    expect(schema.parse({})).toEqual({});
  });
});

describe("projection", () => {
  const p = defineProjection({
    id: "id",
    financialStatus: "displayFinancialStatus",
    email: "defaultEmailAddress { emailAddress }",
    lines: "lineItems(first: 5) { edges { node { id } } }",
    aliased: "x: something",
  });

  it("selects all raw fields without aliases in default mode", () => {
    const sel = p.selection();
    expect(sel).toContain("displayFinancialStatus");
    expect(sel).not.toContain("financialStatus: ");
  });

  it("aliases renamed fields in fields mode so keys match the request", () => {
    const sel = p.selection(["financialStatus", "email"]);
    expect(sel).toContain("financialStatus: displayFinancialStatus");
    expect(sel).toContain("email: defaultEmailAddress { emailAddress }");
    expect(sel.split("\n")[0]).toBe("id");
  });

  it("does not double-alias already aliased fragments", () => {
    expect(p.selection(["aliased"])).toContain("x: something");
    expect(p.selection(["aliased"])).not.toContain("aliased: x:");
  });

  it("flattens connections by shape", () => {
    const out = p.normalize({ id: "1", lines: { edges: [{ node: { id: "a" } }] } } as any);
    expect(out.lines).toEqual([{ id: "a" }]);
  });

  it("builds the fields param with an example from its own fields", () => {
    const param = p.fieldsParam({ noun: "order" });
    expect(param.description).toContain('["id", "financialStatus"]');
    expect(param.parse(["email"])).toEqual(["email"]);
    expect(() => param.parse(["nope"])).toThrow();
  });

  it("fetchCount asks for an uncapped count with precision", async () => {
    let seen = "";
    const client = {
      request: async (q: string) => {
        seen = q;
        return { ordersCount: { count: 12345, precision: "EXACT" } };
      },
      setHeader() {},
    };
    await expect(fetchCount(client, "ordersCount", "status:open")).resolves.toEqual({
      count: 12345,
      precision: "EXACT",
    });
    expect(seen).toContain("limit: null");
  });
});

describe("toolUtils", () => {
  it("quotes search values with spaces or syntax characters", () => {
    expect(quoteSearchValue("ABC-123")).toBe("ABC-123");
    expect(quoteSearchValue("#1001")).toBe("#1001");
    expect(quoteSearchValue("Blue Shirt")).toBe('"Blue Shirt"');
    expect(quoteSearchValue('a"b')).toBe('"a\\"b"');
    expect(quoteSearchValue("a:b")).toBe('"a:b"');
  });

  it("checkUserErrors throws a readable message", () => {
    expect(() => checkUserErrors([], "x")).not.toThrow();
    expect(() => checkUserErrors([{ field: "title", message: "can't be blank" }], "create product")).toThrow(
      "Failed to create product: title: can't be blank",
    );
  });

  it("handleToolError does not double-wrap", () => {
    expect(() => handleToolError("a", new Error("Failed to a: boom"))).toThrow(/^Failed to a: boom$/);
    expect(() => handleToolError("a", "boom")).toThrow("Failed to a: boom");
  });

  it("edgesToNodes", () => {
    expect(edgesToNodes({ edges: [{ node: 1 }, { node: 2 }] })).toEqual([1, 2]);
  });
});

describe("formatOrderSummary", () => {
  const money = (a: string) => ({ shopMoney: { amount: a, currencyCode: "CHF" } });
  const order = {
    id: "gid://shopify/Order/1",
    name: "#1001",
    createdAt: "2026-12-01",
    displayFinancialStatus: "PAID",
    displayFulfillmentStatus: "UNFULFILLED",
    totalPriceSet: money("108.10"),
    subtotalPriceSet: money("100.00"),
    totalShippingPriceSet: money("0.00"),
    totalTaxSet: money("8.10"),
    totalDiscountsSet: money("0.00"),
    taxesIncluded: false,
    currencyCode: "CHF",
    customer: null,
    shippingAddress: null,
    tags: [],
    note: null,
    lineItems: {
      edges: [
        {
          node: {
            id: "li1",
            title: "Widget",
            quantity: 2,
            sku: "AK-1",
            originalUnitPriceSet: money("50.00"),
            originalTotalSet: money("100.00"),
            discountedTotalSet: money("100.00"),
            taxLines: [{ title: "MWST", rate: 0.081, priceSet: money("8.10") }],
            variant: { id: "v1", title: "Default", sku: "AK-1" },
          },
        },
      ],
      pageInfo: { hasNextPage: true },
    },
  };

  it("includes accounting fields and flags truncated line items", () => {
    const out = formatOrderSummary(order as any);
    expect(out.taxesIncluded).toBe(false);
    expect(out.currencyCode).toBe("CHF");
    expect(out.lineItemsTruncated).toBe(true);
    expect(out.lineItems[0]).toMatchObject({
      sku: "AK-1",
      unitPrice: { amount: "50.00", currencyCode: "CHF" },
      taxLines: [{ title: "MWST", rate: 0.081, amount: { amount: "8.10", currencyCode: "CHF" } }],
    });
  });
});
