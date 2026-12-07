/**
 * Configuration from CLI flags and environment variables, validated once at
 * startup. CLI flags take precedence over environment variables.
 */

export const DEFAULT_API_VERSION = "2026-10";

export interface ServerConfig {
  domain: string;
  accessToken?: string;
  clientId?: string;
  clientSecret?: string;
  apiVersion: string;
  readOnly: boolean;
  enabledTools?: string[];
  disabledTools: string[];
  transport: "stdio" | "http";
  http: {
    host: string;
    port: number;
    path: string;
    token?: string;
    allowedOrigins: string[];
  };
  warnings: string[];
}

type Argv = Record<string, unknown>;

function pick(argv: Argv, flag: string, env: NodeJS.ProcessEnv, envName: string): string | undefined {
  const v = argv[flag] ?? env[envName];
  if (v === undefined || v === null || v === "" || v === true) return undefined;
  const s = String(v).trim();
  // Unfilled optional fields of a .mcpb bundle can arrive as empty strings or
  // as the literal placeholder; treat both as "not set".
  if (s === "" || /^\$\{user_config\.[\w-]+\}$/.test(s)) return undefined;
  return s;
}

function bool(argv: Argv, flag: string, env: NodeJS.ProcessEnv, envName: string): boolean {
  const v = argv[flag] ?? env[envName];
  if (v === undefined || v === null) return false;
  if (typeof v === "boolean") return v;
  return /^(1|true|yes|on)$/i.test(String(v));
}

function list(value: string | undefined): string[] {
  return (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const API_VERSION_RE = /^(\d{4}-(01|04|07|10)|unstable)$/;

export class ConfigError extends Error {}

export function loadConfig(argv: Argv, env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const warnings: string[] = [];

  let domain = pick(argv, "domain", env, "MYSHOPIFY_DOMAIN");
  if (!domain) {
    throw new ConfigError(
      "MYSHOPIFY_DOMAIN is required (e.g. --domain=your-store.myshopify.com or MYSHOPIFY_DOMAIN in the environment).",
    );
  }
  domain = domain.replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
  if (!SHOP_DOMAIN_RE.test(domain)) {
    // The access token is sent to this host, so only accept the canonical
    // *.myshopify.com domain unless explicitly overridden.
    if (!bool(argv, "allowCustomDomain", env, "SHOPIFY_ALLOW_CUSTOM_DOMAIN")) {
      throw new ConfigError(
        `MYSHOPIFY_DOMAIN must be the shop's *.myshopify.com domain, got "${domain}". ` +
          "Set SHOPIFY_ALLOW_CUSTOM_DOMAIN=true to override.",
      );
    }
    warnings.push(`Using non-standard shop domain ${domain}.`);
  }

  const accessToken = pick(argv, "accessToken", env, "SHOPIFY_ACCESS_TOKEN");
  const clientId = pick(argv, "clientId", env, "SHOPIFY_CLIENT_ID");
  const clientSecret = pick(argv, "clientSecret", env, "SHOPIFY_CLIENT_SECRET");
  if (!accessToken && !(clientId && clientSecret)) {
    throw new ConfigError(
      "Authentication credentials are required: either SHOPIFY_ACCESS_TOKEN (legacy custom apps) " +
        "or SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (Dev Dashboard apps).",
    );
  }
  if (argv.accessToken || argv.clientSecret) {
    warnings.push(
      "Secrets passed as command-line flags are visible in the process list; prefer environment variables.",
    );
  }

  const apiVersion = pick(argv, "apiVersion", env, "SHOPIFY_API_VERSION") ?? DEFAULT_API_VERSION;
  if (!API_VERSION_RE.test(apiVersion)) {
    throw new ConfigError(`Invalid SHOPIFY_API_VERSION "${apiVersion}" (expected e.g. ${DEFAULT_API_VERSION}).`);
  }

  if (apiVersion !== "unstable" && apiVersion < DEFAULT_API_VERSION) {
    warnings.push(
      `API version ${apiVersion} is older than ${DEFAULT_API_VERSION}, which all tools are tested against. ` +
        "Some tools (barcodes, ShopifyQL warnings, collections, inventory idempotency) may fail.",
    );
  }

  const transportRaw = (pick(argv, "transport", env, "MCP_TRANSPORT") ?? "stdio").toLowerCase();
  if (transportRaw !== "stdio" && transportRaw !== "http") {
    throw new ConfigError(`Unknown transport "${transportRaw}" (use stdio or http).`);
  }
  const port = Number(pick(argv, "port", env, "MCP_HTTP_PORT") ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`Invalid MCP_HTTP_PORT "${port}".`);
  }

  const enabled = list(pick(argv, "tools", env, "SHOPIFY_TOOLS"));

  return {
    domain,
    accessToken,
    clientId,
    clientSecret,
    apiVersion,
    readOnly: bool(argv, "readOnly", env, "SHOPIFY_READ_ONLY"),
    enabledTools: enabled.length ? enabled : undefined,
    disabledTools: list(pick(argv, "disableTools", env, "SHOPIFY_DISABLED_TOOLS")),
    transport: transportRaw,
    http: {
      host: pick(argv, "host", env, "MCP_HTTP_HOST") ?? "127.0.0.1",
      port,
      path: pick(argv, "path", env, "MCP_HTTP_PATH") ?? "/mcp",
      token: pick(argv, "httpToken", env, "MCP_HTTP_TOKEN"),
      allowedOrigins: list(pick(argv, "allowedOrigins", env, "MCP_ALLOWED_ORIGINS")),
    },
    warnings,
  };
}
