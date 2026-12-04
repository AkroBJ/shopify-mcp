import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

// Optional Streamable HTTP transport (upstream PR #3 / #6, issue #4: n8n and
// other HTTP-only MCP clients). Unlike those PRs it is opt-in, binds to
// localhost by default, requires a bearer token whenever it listens on a
// non-loopback interface, rejects foreign browser origins (DNS rebinding) and
// limits request body size.

export interface HttpTransportOptions {
  host: string;
  port: number;
  path: string;
  token?: string;
  allowedOrigins: string[];
  maxBodyBytes?: number;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host);
}

function tokenMatches(expected: string, header: string | undefined): boolean {
  if (!header || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice("Bearer ".length).trim());
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null });
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("Request body too large");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}

/**
 * Start a stateless Streamable HTTP endpoint. A fresh McpServer is created
 * per request (stateless mode, as recommended by the MCP SDK).
 */
export function startHttpTransport(
  makeServer: () => McpServer,
  opts: HttpTransportOptions,
): Promise<void> {
  if (!opts.token && !isLoopbackHost(opts.host)) {
    throw new Error(
      `Refusing to listen on ${opts.host} without MCP_HTTP_TOKEN. Set a token or bind to 127.0.0.1.`,
    );
  }
  const limit = opts.maxBodyBytes ?? 1_000_000;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/healthz" && req.method === "GET") {
        return sendJson(res, 200, { status: "ok" });
      }
      if (url.pathname !== opts.path) {
        return rpcError(res, 404, "Not found");
      }

      const origin = req.headers.origin;
      if (origin && !opts.allowedOrigins.includes(origin)) {
        return rpcError(res, 403, "Origin not allowed");
      }
      if (opts.token && !tokenMatches(opts.token, req.headers.authorization)) {
        res.setHeader("WWW-Authenticate", "Bearer");
        return rpcError(res, 401, "Unauthorized");
      }
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        return rpcError(res, 405, "Method not allowed (stateless server: use POST)");
      }

      let body: unknown;
      try {
        body = await readJsonBody(req, limit);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return rpcError(res, msg.includes("too large") ? 413 : 400, msg);
      }

      const mcp = makeServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      console.error("HTTP transport error:", error instanceof Error ? error.message : error);
      if (!res.headersSent) rpcError(res, 500, "Internal server error");
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => {
      console.error(`Shopify MCP server listening on http://${opts.host}:${opts.port}${opts.path}`);
      resolve();
    });
  });
}
