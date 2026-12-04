import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ShopifyTool } from "./lib/toolUtils.js";
import { toolAnnotations, isReadOnlyTool } from "./tools/registry.js";

export interface ToolFilter {
  readOnly: boolean;
  enabledTools?: string[];
  disabledTools: string[];
}

/** Apply read-only mode and allow/deny lists to the tool list. */
export function selectTools(all: ShopifyTool[], filter: ToolFilter): ShopifyTool[] {
  const known = new Set(all.map((t) => t.name));
  for (const name of [...(filter.enabledTools ?? []), ...filter.disabledTools]) {
    if (!known.has(name)) throw new Error(`Unknown tool in tool filter: ${name}`);
  }
  return all.filter((tool) => {
    if (filter.readOnly && !isReadOnlyTool(tool.name)) return false;
    if (filter.enabledTools && !filter.enabledTools.includes(tool.name)) return false;
    if (filter.disabledTools.includes(tool.name)) return false;
    return true;
  });
}

/**
 * Run a tool and convert the outcome into an MCP tool result. Errors are
 * returned as isError results (instead of thrown) so every MCP client shows
 * the Shopify error message to the model.
 */
export async function runTool(tool: ShopifyTool, args: Record<string, unknown>) {
  try {
    const result = await tool.execute(args);
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result ?? null) }],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      isError: true,
      content: [{ type: "text" as const, text: message }],
    };
  }
}

export function createMcpServer(tools: ShopifyTool[], version: string): McpServer {
  const server = new McpServer(
    { name: "shopify", version },
    {
      instructions:
        "Shopify Admin API tools for one store. Prefer the 'fields' parameter on read tools to keep responses small, " +
        "use cursor pagination (pageInfo.endCursor -> after) for large lists, and confirm with the user before any " +
        "tool that changes store data, notifies customers, cancels, refunds or deletes.",
    },
  );

  for (const tool of tools) {
    // registerTool passes the description and annotations to the client;
    // the previous server.tool(name, shape, cb) call silently dropped the
    // description of every tool.
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.schema.shape,
        annotations: toolAnnotations(tool.name),
      },
      async (args: Record<string, unknown>) => runTool(tool, args),
    );
  }
  return server;
}
