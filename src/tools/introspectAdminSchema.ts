import type { GraphQLClient } from "../lib/shopifyClient.js";
import { gql } from "../lib/shopifyClient.js";
import { z } from "zod";
import { handleToolError } from "../lib/toolUtils.js";

// Equivalent of the Shopify Dev MCP's introspect_graphql_schema, but against
// the connected store's own API version: search types, queries and
// mutations by name, or show one type in detail. Lets the model write correct
// documents for run-graphql-query / run-graphql-mutation.

const IntrospectInputSchema = z.object({
  search: z
    .string()
    .optional()
    .describe("Case-insensitive term to search in type, query and mutation names, e.g. 'inventory' or 'metaobject'"),
  typeName: z
    .string()
    .optional()
    .describe("Exact type name to describe in detail (fields, arguments, input fields, enum values), e.g. 'InventoryItem'"),
  includeDeprecated: z.boolean().default(false).describe("Include deprecated fields and enum values"),
});

type IntrospectInput = z.infer<typeof IntrospectInputSchema>;

let shopifyClient: GraphQLClient;

interface TypeRef {
  kind: string;
  name: string | null;
  ofType: TypeRef | null;
}

/** Render a type reference as GraphQL notation, e.g. [Product!]! */
export function typeRefToString(t: TypeRef | null): string {
  if (!t) return "?";
  if (t.kind === "NON_NULL") return `${typeRefToString(t.ofType)}!`;
  if (t.kind === "LIST") return `[${typeRefToString(t.ofType)}]`;
  return t.name ?? "?";
}

const TYPE_REF = "kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } }";

const INDEX_QUERY = gql`
  #graphql

  query SchemaIndex {
    __schema {
      queryType { fields { name description } }
      mutationType { fields { name description } }
      types { name kind }
    }
  }
`;

const TYPE_QUERY = `
  query TypeDetail($name: String!, $deprecated: Boolean!) {
    __type(name: $name) {
      name
      kind
      description
      fields(includeDeprecated: $deprecated) {
        name
        description
        isDeprecated
        deprecationReason
        type { ${TYPE_REF} }
        args { name description defaultValue type { ${TYPE_REF} } }
      }
      inputFields { name description defaultValue type { ${TYPE_REF} } }
      enumValues(includeDeprecated: $deprecated) { name description isDeprecated }
      possibleTypes { name }
      interfaces { name }
    }
  }
`;

type SchemaIndex = {
  __schema: {
    queryType: { fields: Array<{ name: string; description: string | null }> };
    mutationType: { fields: Array<{ name: string; description: string | null }> } | null;
    types: Array<{ name: string; kind: string }>;
  };
};

let indexCache: SchemaIndex | null = null;

const shorten = (s: string | null | undefined, n = 160) =>
  s ? (s.length > n ? `${s.slice(0, n)}…` : s) : null;

const introspectAdminSchema = {
  name: "introspect-admin-schema",
  description:
    "Search the store's Admin GraphQL schema (types, queries, mutations) or describe one type in detail. " +
    "Use before writing documents for run-graphql-query / run-graphql-mutation.",
  schema: IntrospectInputSchema,

  initialize(client: GraphQLClient) {
    shopifyClient = client;
    indexCache = null;
  },

  execute: async (input: IntrospectInput) => {
    try {
      if (!input.search && !input.typeName) {
        throw new Error("Pass 'search' or 'typeName'.");
      }
      const result: Record<string, unknown> = {};

      if (input.search) {
        indexCache ??= (await shopifyClient.request(INDEX_QUERY)) as SchemaIndex;
        const term = input.search.toLowerCase();
        const match = (name: string) => name.toLowerCase().includes(term);
        const s = indexCache.__schema;
        result.queries = s.queryType.fields
          .filter((f) => match(f.name))
          .slice(0, 40)
          .map((f) => ({ name: f.name, description: shorten(f.description) }));
        result.mutations = (s.mutationType?.fields ?? [])
          .filter((f) => match(f.name))
          .slice(0, 40)
          .map((f) => ({ name: f.name, description: shorten(f.description) }));
        result.types = s.types
          .filter((t) => !t.name.startsWith("__") && match(t.name))
          .slice(0, 60)
          .map((t) => `${t.name} (${t.kind})`);
      }

      if (input.typeName) {
        const data = (await shopifyClient.request(TYPE_QUERY, {
          name: input.typeName,
          deprecated: input.includeDeprecated,
        })) as { __type: any };
        const t = data.__type;
        if (!t) throw new Error(`Type ${input.typeName} not found`);
        result.type = {
          name: t.name,
          kind: t.kind,
          description: shorten(t.description, 400),
          fields: t.fields?.map((f: any) => ({
            name: f.name,
            type: typeRefToString(f.type),
            description: shorten(f.description),
            ...(f.isDeprecated && { deprecated: f.deprecationReason }),
            ...(f.args?.length && {
              args: f.args.map((a: any) => `${a.name}: ${typeRefToString(a.type)}${a.defaultValue != null ? ` = ${a.defaultValue}` : ""}`),
            }),
          })),
          inputFields: t.inputFields?.map((f: any) => ({
            name: f.name,
            type: typeRefToString(f.type),
            description: shorten(f.description),
          })),
          enumValues: t.enumValues?.map((e: any) => e.name),
          possibleTypes: t.possibleTypes?.map((p: any) => p.name),
          interfaces: t.interfaces?.map((i: any) => i.name),
        };
      }
      return result;
    } catch (error) {
      handleToolError("introspect admin schema", error);
    }
  },
};

export { introspectAdminSchema };
