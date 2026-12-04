import { parse, print, Kind, type DocumentNode, type OperationDefinitionNode } from "graphql";
import type { GraphQLClient } from "../lib/shopifyClient.js";
import { z } from "zod";
import { handleToolError } from "../lib/toolUtils.js";

// Generic Admin GraphQL access, as offered by Shopify's own MCP: any query or
// mutation of the Admin API, for everything the dedicated tools don't cover.
// Split into a read-only query tool and a separate mutation tool so read-only
// mode and client confirmation prompts keep working.

const RunGraphqlInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .describe(
      "GraphQL document for the Shopify Admin API. Use introspect-admin-schema first to look up exact field and argument names.",
    ),
  variables: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Variables for the document, as a JSON object"),
  operationName: z
    .string()
    .optional()
    .describe("Operation to run when the document contains several operations"),
});

type RunGraphqlInput = z.infer<typeof RunGraphqlInputSchema>;

/**
 * Pick the operation that should run (respecting operationName) and return it
 * together with a document that contains only that operation plus fragments.
 */
export function selectOperation(
  document: string,
  operationName?: string,
): OperationDefinitionNode & { standalone: string } {
  const doc = parse(document);
  const fragments = doc.definitions.filter((d) => d.kind === Kind.FRAGMENT_DEFINITION);
  const withDoc = (op: OperationDefinitionNode) =>
    Object.assign(op, {
      standalone: print({ kind: Kind.DOCUMENT, definitions: [op, ...fragments] } as DocumentNode),
    });
  const ops = doc.definitions.filter(
    (d): d is OperationDefinitionNode => d.kind === "OperationDefinition",
  );
  if (ops.length === 0) throw new Error("The document contains no operation");
  if (operationName) {
    const op = ops.find((o) => o.name?.value === operationName);
    if (!op) throw new Error(`Operation "${operationName}" not found in the document`);
    return withDoc(op);
  }
  if (ops.length > 1) throw new Error("The document contains several operations: pass operationName");
  return withDoc(ops[0]);
}

function makeTool(kind: "query" | "mutation") {
  let shopifyClient: GraphQLClient;
  return {
    name: kind === "query" ? "run-graphql-query" : "run-graphql-mutation",
    description:
      kind === "query"
        ? "Run any read-only GraphQL query against the Shopify Admin API (for data the dedicated tools don't cover). Mutations are rejected; use run-graphql-mutation for writes."
        : "Run a GraphQL mutation against the Shopify Admin API (for changes the dedicated tools don't cover). Always confirm with the user first: mutations change live store data.",
    schema: RunGraphqlInputSchema,

    initialize(client: GraphQLClient) {
      shopifyClient = client;
    },

    execute: async (input: RunGraphqlInput) => {
      try {
        const op = selectOperation(input.query, input.operationName);
        if (op.operation !== kind) {
          throw new Error(
            kind === "query"
              ? `Only queries are allowed here, got a ${op.operation}. Use run-graphql-mutation for writes.`
              : `Only mutations are allowed here, got a ${op.operation}. Use run-graphql-query for reads.`,
          );
        }
        // Send only the selected operation (and fragments) to Shopify
        const data = await shopifyClient.request(op.standalone, {
          ...(input.variables ?? {}),
        });
        return { data };
      } catch (error) {
        handleToolError(`run GraphQL ${kind}`, error);
      }
    },
  };
}

const runGraphqlQuery = makeTool("query");
const runGraphqlMutation = makeTool("mutation");

export { runGraphqlQuery, runGraphqlMutation };
