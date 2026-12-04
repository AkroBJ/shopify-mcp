/**
 * Minimal Shopify Admin GraphQL client.
 *
 * Replaces graphql-request. Compared to the previous setup it adds:
 *   - request timeout (default 30 s)
 *   - automatic retry with backoff for throttling (HTTP 429 / THROTTLED),
 *     transient 5xx errors and network failures
 *   - a single forced token refresh on HTTP 401 (client-credentials apps)
 *   - error messages that never contain the access token
 *   - clear guidance when a query exceeds Shopify's cost limit
 */

import type { DocumentNode } from "graphql";
import { print } from "graphql";

export interface GraphQLErrorPayload {
  message: string;
  path?: Array<string | number>;
  extensions?: { code?: string; [key: string]: unknown };
}

export class ShopifyGraphQLError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly errors: GraphQLErrorPayload[] = [],
  ) {
    super(message);
    this.name = "ShopifyGraphQLError";
  }
}

export interface ClientOptions {
  /** Max retries for throttling / transient errors (default 4). */
  maxRetries?: number;
  /** Request timeout in ms (default 30 000). */
  timeoutMs?: number;
  /** Called on HTTP 401 to obtain a fresh token; returns the new token. */
  onUnauthorized?: () => Promise<string>;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** The subset of the client the tools depend on. */
export interface GraphQLClient {
  request<T = any>(query: string | DocumentNode, variables?: Record<string, unknown>): Promise<T>;
  setHeader(key: string, value: string): void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class ShopifyClient implements GraphQLClient {
  private headers: Record<string, string>;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onUnauthorized?: () => Promise<string>;

  constructor(
    private readonly endpoint: string,
    accessToken: string,
    opts: ClientOptions = {},
  ) {
    this.headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Shopify-Access-Token": accessToken,
    };
    this.maxRetries = opts.maxRetries ?? 4;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? defaultSleep;
    this.onUnauthorized = opts.onUnauthorized;
  }

  setHeader(key: string, value: string): void {
    this.headers[key] = value;
  }

  async request<T = any>(
    query: string | DocumentNode,
    variables: Record<string, unknown> = {},
  ): Promise<T> {
    const body = JSON.stringify({
      query: typeof query === "string" ? query : print(query),
      variables,
    });

    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(this.endpoint, {
          method: "POST",
          headers: this.headers,
          body,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        if (attempt < this.maxRetries) {
          await this.sleep(backoff(attempt));
          continue;
        }
        const reason = err instanceof Error ? err.message : String(err);
        throw new ShopifyGraphQLError(`Network error contacting Shopify: ${reason}`, 0);
      }

      if (res.status === 401 && this.onUnauthorized && !refreshed) {
        refreshed = true;
        this.setHeader("X-Shopify-Access-Token", await this.onUnauthorized());
        continue;
      }

      if ((res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
        continue;
      }

      const text = await res.text();
      let json: { data?: T; errors?: GraphQLErrorPayload[] | string; extensions?: any } | undefined;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }

      if (!res.ok) {
        const detail = json?.errors
          ? formatErrors(json.errors)
          : text.slice(0, 300) || res.statusText;
        throw new ShopifyGraphQLError(`Shopify API HTTP ${res.status}: ${detail}`, res.status);
      }
      if (!json) {
        throw new ShopifyGraphQLError("Shopify returned an empty or non-JSON response", res.status);
      }

      const errors = Array.isArray(json.errors) ? json.errors : [];
      if (errors.length > 0) {
        const throttled = errors.some((e) => e.extensions?.code === "THROTTLED");
        if (throttled && attempt < this.maxRetries) {
          await this.sleep(throttleWait(json.extensions, attempt));
          continue;
        }
        if (errors.some((e) => e.extensions?.code === "MAX_COST_EXCEEDED")) {
          throw new ShopifyGraphQLError(
            `Query is too expensive for Shopify's cost limit. Lower 'limit' or use 'fields' to drop nested lists (variants, line items, media). Details: ${formatErrors(errors)}`,
            res.status,
            errors,
          );
        }
        throw new ShopifyGraphQLError(formatErrors(errors), res.status, errors);
      }
      return json.data as T;
    }
  }
}

function backoff(attempt: number): number {
  return Math.min(500 * 2 ** attempt, 8000) + Math.floor(Math.random() * 250);
}

/** Wait long enough for the leaky bucket to refill what the query needs. */
function throttleWait(extensions: any, attempt: number): number {
  const cost = extensions?.cost;
  const requested = Number(cost?.requestedQueryCost);
  const status = cost?.throttleStatus;
  if (status && Number.isFinite(requested)) {
    const missing = requested - Number(status.currentlyAvailable);
    const rate = Number(status.restoreRate) || 50;
    if (missing > 0) return Math.ceil((missing / rate) * 1000) + 100;
  }
  return backoff(attempt);
}

function formatErrors(errors: GraphQLErrorPayload[] | string): string {
  if (typeof errors === "string") return errors;
  return errors
    .map((e) => {
      const where = e.path?.length ? ` (at ${e.path.join(".")})` : "";
      const code = e.extensions?.code ? ` [${e.extensions.code}]` : "";
      return `${e.message}${where}${code}`;
    })
    .join("; ");
}

/**
 * Identity template tag. Marks GraphQL documents so editors and the schema
 * contract test can find them; returns the plain query string.
 */
export function gql(strings: TemplateStringsArray, ...values: unknown[]): string {
  return strings.reduce((acc, s, i) => acc + s + (i < values.length ? String(values[i]) : ""), "");
}
