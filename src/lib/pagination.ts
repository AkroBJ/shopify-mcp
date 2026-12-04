import { z } from "zod";

// ── Cursor pagination helpers ─────────────────────────────────────────
//
// Shopify connections accept either `first` + `after` (forward) or
// `last` + `before` (backward). Combining `first` with `before` is rejected
// by the API, which the previous implementation did whenever a caller passed
// a `before` cursor. These helpers build the correct argument pair.

export const PAGE_INFO_SELECTION =
  "pageInfo { hasNextPage hasPreviousPage startCursor endCursor }";

/** Zod params for cursor pagination, shared by all list tools. */
export function cursorParams() {
  return {
    after: z
      .string()
      .optional()
      .describe(
        "Cursor for the next page: pass pageInfo.endCursor from the previous response.",
      ),
    before: z
      .string()
      .optional()
      .describe(
        "Cursor for the previous page: pass pageInfo.startCursor from the previous response. Do not combine with 'after'.",
      ),
  };
}

/**
 * Translate (limit, after, before) into the GraphQL variables Shopify expects.
 * Forward paging uses first/after, backward paging uses last/before.
 */
export function pageVariables(
  limit: number,
  after?: string,
  before?: string,
): { first?: number; last?: number; after?: string; before?: string } {
  if (after && before) {
    throw new Error("Pass either 'after' or 'before', not both.");
  }
  if (before) {
    return { last: limit, before };
  }
  return after ? { first: limit, after } : { first: limit };
}

/** GraphQL variable definitions matching pageVariables(). */
export const PAGE_VARIABLE_DEFS =
  "$first: Int, $last: Int, $after: String, $before: String";

/** GraphQL connection arguments matching pageVariables(). */
export const PAGE_ARGS =
  "first: $first, last: $last, after: $after, before: $before";
