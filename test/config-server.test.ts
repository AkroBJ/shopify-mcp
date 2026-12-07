import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ConfigError, DEFAULT_API_VERSION, loadConfig } from "../src/lib/config.js";
import { createMcpServer, runTool, selectTools } from "../src/server.js";
import { isReadOnlyTool, toolAnnotations, tools } from "../src/tools/registry.js";
import { z } from "zod";

const base = { MYSHOPIFY_DOMAIN: "shop.myshopify.com", SHOPIFY_ACCESS_TOKEN: "shpat_x" };

describe("loadConfig", () => {
  it("reads env defaults", () => {
    const c = loadConfig({}, base);
    expect(c).toMatchObject({
      domain: "shop.myshopify.com",
      accessToken: "shpat_x",
      apiVersion: DEFAULT_API_VERSION,
      readOnly: false,
      transport: "stdio",
    });
    expect(c.http.host).toBe("127.0.0.1");
  });

  it("normalises the domain and rejects foreign hosts", () => {
    expect(loadConfig({ domain: "https://Shop.myshopify.com/" }, base).domain).toBe("shop.myshopify.com");
    expect(() => loadConfig({ domain: "evil.example.com" }, base)).toThrow(ConfigError);
    expect(loadConfig({ domain: "shop.example.com", allowCustomDomain: true }, base).warnings[0]).toMatch(
      /non-standard/,
    );
  });

  it("ignores empty and unfilled .mcpb placeholders", () => {
    const c = loadConfig({}, { ...base, SHOPIFY_CLIENT_ID: "", SHOPIFY_CLIENT_SECRET: "${user_config.client_secret}", SHOPIFY_DISABLED_TOOLS: "" });
    expect(c.clientId).toBeUndefined();
    expect(c.clientSecret).toBeUndefined();
    expect(c.disabledTools).toEqual([]);
  });

  it("requires credentials", () => {
    expect(() => loadConfig({}, { MYSHOPIFY_DOMAIN: "a.myshopify.com" })).toThrow(/credentials/);
    expect(loadConfig({}, { MYSHOPIFY_DOMAIN: "a.myshopify.com", SHOPIFY_CLIENT_ID: "i", SHOPIFY_CLIENT_SECRET: "s" }).clientId).toBe("i");
  });

  it("warns about secrets on the command line", () => {
    expect(loadConfig({ accessToken: "shpat_cli" }, { MYSHOPIFY_DOMAIN: "a.myshopify.com" }).warnings.join()).toMatch(
      /process list/,
    );
  });

  it("warns about API versions older than the tested one", () => {
    expect(loadConfig({ apiVersion: "2026-01" }, base).warnings.join()).toMatch(/older than/);
    expect(loadConfig({}, base).warnings).toEqual([]);
  });

  it("validates version, transport and port", () => {
    expect(() => loadConfig({ apiVersion: "2026-13" }, base)).toThrow(/API_VERSION/);
    expect(() => loadConfig({ transport: "sse" }, base)).toThrow(/transport/);
    expect(() => loadConfig({ port: "99999" }, base)).toThrow(/PORT/);
  });

  it("parses read-only mode and tool lists", () => {
    const c = loadConfig({}, { ...base, SHOPIFY_READ_ONLY: "true", SHOPIFY_TOOLS: "get-orders, get-products", SHOPIFY_DISABLED_TOOLS: "get-products" });
    expect(c.readOnly).toBe(true);
    expect(c.enabledTools).toEqual(["get-orders", "get-products"]);
    expect(c.disabledTools).toEqual(["get-products"]);
  });
});

describe("tool registry", () => {
  it("has unique names, descriptions and object schemas", () => {
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of tools) {
      expect(t.description.length, t.name).toBeGreaterThan(20);
      expect(t.schema).toBeInstanceOf(z.ZodObject);
    }
  });

  it("classifies read-only and destructive tools", () => {
    for (const t of tools) {
      const a = toolAnnotations(t.name);
      if (t.name.startsWith("get-")) expect(a.readOnlyHint, t.name).toBe(true);
      if (/^(delete|create|update|manage|set|order|refund|inventory|upsert|publish|add|complete|customer)-/.test(t.name)) {
        expect(a.readOnlyHint, t.name).toBe(false);
      }
      if (a.readOnlyHint) expect(a.destructiveHint).toBe(false);
    }
    expect(toolAnnotations("refund-create").destructiveHint).toBe(true);
    expect(toolAnnotations("run-graphql-mutation").destructiveHint).toBe(true);
    expect(isReadOnlyTool("run-graphql-query")).toBe(true);
    expect(isReadOnlyTool("run-graphql-mutation")).toBe(false);
  });

  it("selectTools applies read-only mode and allow/deny lists", () => {
    const ro = selectTools(tools, { readOnly: true, disabledTools: [] });
    expect(ro.length).toBeGreaterThan(20);
    expect(ro.every((t) => isReadOnlyTool(t.name))).toBe(true);
    const only = selectTools(tools, { readOnly: false, enabledTools: ["get-orders"], disabledTools: [] });
    expect(only.map((t) => t.name)).toEqual(["get-orders"]);
    expect(() => selectTools(tools, { readOnly: false, disabledTools: ["nope"] })).toThrow(/Unknown tool/);
  });
});

describe("MCP server", () => {
  it("exposes every tool with description, input schema and annotations", async () => {
    const server = createMcpServer(tools, "9.9.9");
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);

    expect(client.getServerVersion()).toMatchObject({ name: "shopify", version: "9.9.9" });
    const { tools: listed } = await client.listTools();
    expect(listed).toHaveLength(tools.length);
    for (const t of listed) {
      expect(t.description, t.name).toBeTruthy();
      expect(t.inputSchema.type).toBe("object");
      expect(t.annotations?.readOnlyHint).toBeTypeOf("boolean");
    }
    await client.close();
  });

  it("returns tool errors as isError results", async () => {
    const failing = {
      name: "x",
      description: "x",
      schema: z.object({}),
      initialize() {},
      execute: async () => {
        throw new Error("Failed to do x: boom");
      },
    };
    await expect(runTool(failing as any, {})).resolves.toEqual({
      isError: true,
      content: [{ type: "text", text: "Failed to do x: boom" }],
    });
  });

  it("rejects invalid arguments before calling Shopify", async () => {
    const server = createMcpServer(tools, "1.0.0");
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const res: any = await client.callTool({ name: "get-orders", arguments: { limit: 9999 } });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/limit|250/);
    await client.close();
  });
});
