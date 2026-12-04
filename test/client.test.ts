import { describe, expect, it, vi } from "vitest";
import { ShopifyClient, ShopifyGraphQLError, gql } from "../src/lib/shopifyClient.js";

const TOKEN = "shpat_supersecret_token_value";

function response(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function makeClient(responses: Array<Response | Error>, extra: Partial<ConstructorParameters<typeof ShopifyClient>[2]> = {}) {
  const fetchImpl = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = vi.fn(async () => {});
  const client = new ShopifyClient("https://x.myshopify.com/admin/api/2026-10/graphql.json", TOKEN, {
    fetchImpl: fetchImpl as any,
    sleep,
    ...extra,
  });
  return { client, fetchImpl, sleep };
}

describe("ShopifyClient", () => {
  it("returns data and sends token + JSON body", async () => {
    const { client, fetchImpl } = makeClient([response(200, { data: { shop: { name: "A" } } })]);
    await expect(client.request("{ shop { name } }", { a: 1 })).resolves.toEqual({ shop: { name: "A" } });
    const [, init] = fetchImpl.mock.calls[0] as any;
    expect(init.headers["X-Shopify-Access-Token"]).toBe(TOKEN);
    expect(JSON.parse(init.body)).toEqual({ query: "{ shop { name } }", variables: { a: 1 } });
    expect(init.signal).toBeDefined();
  });

  it("retries HTTP 429 honouring Retry-After", async () => {
    const { client, sleep } = makeClient([
      response(429, "Too many", { "Retry-After": "2" }),
      response(200, { data: { ok: true } }),
    ]);
    await expect(client.request("{ ok }")).resolves.toEqual({ ok: true });
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("retries THROTTLED GraphQL errors using the cost info", async () => {
    const { client, sleep } = makeClient([
      response(200, {
        errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
        extensions: { cost: { requestedQueryCost: 300, throttleStatus: { currentlyAvailable: 100, restoreRate: 100 } } },
      }),
      response(200, { data: { ok: 1 } }),
    ]);
    await expect(client.request("{ ok }")).resolves.toEqual({ ok: 1 });
    expect(sleep).toHaveBeenCalledWith(2100);
  });

  it("retries 5xx and network errors, then gives up", async () => {
    const { client, fetchImpl } = makeClient(
      [response(502, "bad gateway"), new Error("ECONNRESET"), response(503, "x")],
      { maxRetries: 2 },
    );
    await expect(client.request("{ ok }")).rejects.toThrow(/HTTP 503/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("refreshes the token once on 401", async () => {
    const onUnauthorized = vi.fn(async () => "shpat_new");
    const { client, fetchImpl } = makeClient(
      [response(401, { errors: "Invalid API key or access token" }), response(200, { data: { ok: 1 } })],
      { onUnauthorized },
    );
    await expect(client.request("{ ok }")).resolves.toEqual({ ok: 1 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect((fetchImpl.mock.calls[1] as any)[1].headers["X-Shopify-Access-Token"]).toBe("shpat_new");
  });

  it("does not loop on repeated 401", async () => {
    const onUnauthorized = vi.fn(async () => "shpat_new");
    const { client } = makeClient(
      [response(401, { errors: "Invalid" }), response(401, { errors: "Invalid" })],
      { onUnauthorized },
    );
    await expect(client.request("{ ok }")).rejects.toThrow(/HTTP 401: Invalid/);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("explains MAX_COST_EXCEEDED", async () => {
    const { client } = makeClient([
      response(200, { errors: [{ message: "Query cost is 2000", extensions: { code: "MAX_COST_EXCEEDED" } }] }),
    ]);
    await expect(client.request("{ x }")).rejects.toThrow(/Lower 'limit' or use 'fields'/);
  });

  it("formats GraphQL errors with path and code and never leaks the token", async () => {
    const { client } = makeClient([
      response(200, { errors: [{ message: "Field 'x' doesn't exist", path: ["query", "x"], extensions: { code: "undefinedField" } }] }),
    ]);
    const err = await client.request("{ x }").catch((e) => e);
    expect(err).toBeInstanceOf(ShopifyGraphQLError);
    expect(err.message).toBe("Field 'x' doesn't exist (at query.x) [undefinedField]");
    expect(err.message).not.toContain(TOKEN);
  });

  it("rejects non-JSON success responses", async () => {
    const { client } = makeClient([response(200, "<html>")]);
    await expect(client.request("{ x }")).rejects.toThrow(/non-JSON/);
  });

  it("setHeader swaps the token for later requests", async () => {
    const { client, fetchImpl } = makeClient([response(200, { data: {} })]);
    client.setHeader("X-Shopify-Access-Token", "shpat_rotated");
    await client.request("{ x }");
    expect((fetchImpl.mock.calls[0] as any)[1].headers["X-Shopify-Access-Token"]).toBe("shpat_rotated");
  });

  it("gql is an identity tag", () => {
    const name = "World";
    expect(gql`hello ${name}`).toBe("hello World");
  });
});
