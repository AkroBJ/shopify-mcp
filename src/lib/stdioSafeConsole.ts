import { format, inspect, type InspectOptions } from "node:util";

/**
 * The MCP stdio transport requires stdout to carry JSON-RPC frames only.
 * Any console.log from this code base or a dependency would corrupt the
 * protocol stream, so route the stdout-writing console methods to stderr.
 * (Adopted from upstream PR #11.)
 */
export function routeConsoleStdoutToStderr(): void {
  const write = (...args: unknown[]) => {
    process.stderr.write(`${format(...args)}\n`);
  };
  console.log = write;
  console.info = write;
  console.debug = write;
  console.dir = (item: unknown, options?: InspectOptions) => {
    process.stderr.write(`${inspect(item, options)}\n`);
  };
}
