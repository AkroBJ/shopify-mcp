import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHttpTransport, isLoopbackHost } from "../src/lib/httpTransport.js";
import { createMcpServer } from "../src/server.js";
import { tools } from "../src/tools/registry.js";

const PORT = 39_000 + Math.floor(Math.random() * 1000);
const URL_ = `http://127.0.0.1:${PORT}/mcp`;
const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
};
const headers = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

describe("HTTP transport", () => {
  beforeAll(async () => {
    await startHttpTransport(() => createMcpServer(tools, "1.0.0"), {
      host: "127.0.0.1",
      port: PORT,
      path: "/mcp",
      token: "s3cret",
      allowedOrigins: ["https://n8n.example.com"],
      maxBodyBytes: 10_000,
    });
  });
  afterAll(() => {
    // the server is unref'd by process exit in vitest workers
  });

  it("refuses to listen publicly without a token", () => {
    expect(() =>
      startHttpTransport(() => createMcpServer([], "1"), { host: "0.0.0.0", port: PORT + 1, path: "/mcp", allowedOrigins: [] }),
    ).toThrow(/MCP_HTTP_TOKEN/);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
  });

  it("serves a health check", async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/healthz`);
    expect(r.status).toBe(200);
  });

  it("requires the bearer token", async () => {
    const r = await fetch(URL_, { method: "POST", headers, body: JSON.stringify(INIT) });
    expect(r.status).toBe(401);
    const wrong = await fetch(URL_, { method: "POST", headers: { ...headers, Authorization: "Bearer nope!!" }, body: JSON.stringify(INIT) });
    expect(wrong.status).toBe(401);
  });

  it("blocks foreign browser origins", async () => {
    const r = await fetch(URL_, {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer s3cret", Origin: "https://evil.example.com" },
      body: JSON.stringify(INIT),
    });
    expect(r.status).toBe(403);
  });

  it("rejects GET and oversized bodies", async () => {
    const get = await fetch(URL_, { headers: { Authorization: "Bearer s3cret" } });
    expect(get.status).toBe(405);
    const big = await fetch(URL_, {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer s3cret" },
      body: JSON.stringify({ x: "a".repeat(20_000) }),
    });
    expect(big.status).toBe(413);
  });

  it("initializes an MCP session with a valid token and allowed origin", async () => {
    const r = await fetch(URL_, {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer s3cret", Origin: "https://n8n.example.com" },
      body: JSON.stringify(INIT),
    });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).toContain('"serverInfo"');
  });
});
