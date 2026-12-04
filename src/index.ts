#!/usr/bin/env node

import { createRequire } from "node:module";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import dotenv from "dotenv";
import minimist from "minimist";

import { routeConsoleStdoutToStderr } from "./lib/stdioSafeConsole.js";
import { ConfigError, loadConfig } from "./lib/config.js";
import { ShopifyAuth } from "./lib/shopifyAuth.js";
import { ShopifyClient } from "./lib/shopifyClient.js";
import { startHttpTransport } from "./lib/httpTransport.js";
import { createMcpServer, selectTools } from "./server.js";
import { tools as allTools } from "./tools/registry.js";

// stdout belongs to the JSON-RPC stream; send all console output to stderr.
routeConsoleStdoutToStderr();

// Load .env (quiet: dotenv 17 would otherwise log to stdout).
dotenv.config({ quiet: true });

const require = createRequire(import.meta.url);
const { version } = require("../package.json") as { version: string };

const argv = minimist(process.argv.slice(2), {
  string: ["domain", "accessToken", "clientId", "clientSecret", "apiVersion", "httpToken", "tools", "disableTools"],
  boolean: ["readOnly", "allowCustomDomain"],
  default: { readOnly: undefined, allowCustomDomain: undefined },
});

async function main(): Promise<void> {
  const config = loadConfig(argv);
  for (const w of config.warnings) console.error(`Warning: ${w}`);

  // Resolve the access token (client credentials or static token)
  let auth: ShopifyAuth | null = null;
  let accessToken: string;
  if (config.clientId && config.clientSecret) {
    auth = new ShopifyAuth({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      shopDomain: config.domain,
    });
    accessToken = await auth.initialize();
  } else {
    accessToken = config.accessToken!;
  }

  const client = new ShopifyClient(
    `https://${config.domain}/admin/api/${config.apiVersion}/graphql.json`,
    accessToken,
    { onUnauthorized: auth ? () => auth!.refresh() : undefined },
  );
  // Let the auth manager hot-swap the token header on scheduled refresh
  auth?.setGraphQLClient(client);

  const tools = selectTools(allTools, config);
  for (const tool of tools) tool.initialize(client);

  console.error(
    `Shopify MCP server ${version}: ${config.domain}, API ${config.apiVersion}, ` +
      `${tools.length} tools${config.readOnly ? " (read-only)" : ""}, transport ${config.transport}`,
  );

  if (config.transport === "http") {
    await startHttpTransport(() => createMcpServer(tools, version), config.http);
  } else {
    await createMcpServer(tools, version).connect(new StdioServerTransport());
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(error instanceof ConfigError ? `Error: ${message}` : `Failed to start Shopify MCP Server: ${message}`);
  process.exit(1);
});
