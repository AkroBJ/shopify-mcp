/**
 * Schema-backed mock of the Shopify Admin API.
 *
 * Every request a tool makes is validated against the real Admin GraphQL
 * schema (test/fixtures/admin-<version>.graphql.gz): unknown fields,
 * wrong argument/variable types, invalid input objects and removed fields
 * fail the test. Valid requests are executed against the schema with
 * generated data, so the tool's response formatting runs end to end.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  buildSchema,
  execute,
  getNullableType,
  isEnumType,
  isInputObjectType,
  isListType,
  isScalarType,
  NoDeprecatedCustomRule,
  parse,
  typeFromAST,
  validate,
  type GraphQLFieldResolver,
  type GraphQLInputType,
  type GraphQLSchema,
  type GraphQLTypeResolver,
} from "graphql";
import { DEFAULT_API_VERSION } from "../../src/lib/config.js";

let cached: GraphQLSchema | null = null;

export function loadSchema(version = DEFAULT_API_VERSION): GraphQLSchema {
  if (cached) return cached;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, "..", "fixtures", `admin-${version}.graphql.gz`);
  cached = buildSchema(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  return cached;
}

export interface RecordedCall {
  query: string;
  variables: Record<string, unknown>;
  validationErrors: string[];
  deprecations: string[];
  executionErrors: string[];
}

function mockScalar(name: string, field: string): unknown {
  switch (name) {
    case "ID":
      return `gid://shopify/Mock/${Math.floor(Math.random() * 1e9)}`;
    case "Int":
      return 3;
    case "Float":
      return 1.5;
    case "Boolean":
      return true;
    case "DateTime":
      return "2026-12-01T10:00:00Z";
    case "Date":
      return "2026-12-01";
    case "Money":
    case "Decimal":
      return "10.00";
    case "UnsignedInt64":
      return "100";
    case "URL":
      return "https://example.com/x.png";
    case "JSON":
      return field === "rows" ? [["a", 1], ["b", 2]] : {};
    default:
      return "text";
  }
}

const resolver: GraphQLFieldResolver<any, any> = (source, _args, _ctx, info) => {
  if (source && Object.prototype.hasOwnProperty.call(source, info.fieldName)) return source[info.fieldName];
  const t = getNullableType(info.returnType);
  if (isListType(t)) {
    if (/[uU]serErrors$|^parseErrors$|^errors$/.test(info.fieldName)) return [];
    const inner = getNullableType(t.ofType);
    if (isScalarType(inner)) return [mockScalar(inner.name, info.fieldName), mockScalar(inner.name, info.fieldName)];
    if (isEnumType(inner)) return [inner.getValues()[0].value];
    if (isListType(inner)) return [[mockScalar("String", info.fieldName)]];
    return [{}, {}];
  }
  if (isScalarType(t)) return mockScalar(t.name, info.fieldName);
  if (isEnumType(t)) return t.getValues()[0].value;
  return {};
};

function deprecatedInputs(type: GraphQLInputType, value: unknown, at: string, out: string[]): void {
  if (value === null || value === undefined) return;
  const t = getNullableType(type);
  if (isListType(t)) {
    if (Array.isArray(value)) value.forEach((v, i) => deprecatedInputs(t.ofType, v, `${at}[${i}]`, out));
    return;
  }
  if (isInputObjectType(t) && typeof value === "object") {
    const fields = t.getFields();
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const f = fields[k];
      if (!f) continue;
      if (f.deprecationReason) out.push(`${at}.${k}: ${f.deprecationReason}`);
      deprecatedInputs(f.type, v, `${at}.${k}`, out);
    }
  }
}

export interface MockClientOptions {
  /** Override data per root field, e.g. { orders: {...} } (merged into the generated data). */
  overrides?: Record<string, unknown>;
}

/** A GraphQLClient whose requests are validated and executed against the schema. */
export function createSchemaClient(opts: MockClientOptions = {}) {
  const schema = loadSchema();
  const calls: RecordedCall[] = [];
  const client = {
    calls,
    async request(query: string, variables: Record<string, unknown> = {}) {
      const doc = parse(query);
      const validationErrors = validate(schema, doc).map((e) => e.message);
      const deprecations = validate(schema, doc, [NoDeprecatedCustomRule]).map((e) => e.message);
      for (const def of doc.definitions) {
        if (def.kind !== "OperationDefinition") continue;
        for (const vd of def.variableDefinitions ?? []) {
          const t = typeFromAST(schema, vd.type as any) as GraphQLInputType | undefined;
          if (t) deprecatedInputs(t, variables[vd.variable.name.value], `$${vd.variable.name.value}`, deprecations);
        }
      }
      const gidType = /gid:\/\/shopify\/(\w+)\//.exec(JSON.stringify(variables))?.[1];
      const typeResolver: GraphQLTypeResolver<any, any> = (_v, _c, _i, abstractType) => {
        const types = schema.getPossibleTypes(abstractType);
        return (types.find((t) => t.name === gidType) ?? types[0]).name;
      };
      // JSON round trip: drop undefined like a real HTTP request would
      const wireVariables = JSON.parse(JSON.stringify(variables));
      const result = validationErrors.length
        ? { errors: [] as Array<{ message: string }>, data: undefined }
        : await execute({
            schema,
            document: doc,
            variableValues: wireVariables,
            rootValue: opts.overrides ?? {},
            fieldResolver: resolver,
            typeResolver,
          });
      const executionErrors = (result.errors ?? []).map((e) => e.message);
      calls.push({ query, variables, validationErrors, deprecations, executionErrors });
      if (validationErrors.length || executionErrors.length) {
        throw new Error(`GraphQL contract violation: ${[...validationErrors, ...executionErrors].join(" | ")}`);
      }
      return result.data;
    },
    setHeader() {},
  };
  return client;
}

// ── Sample input generation from zod schemas ──────────────────────────

type AnyZod = { _def?: any; def?: any };

/**
 * Build a sample input: "full" fills every optional field (exercises every
 * input mapping), "minimal" only the required ones.
 */
export function sampleInput(schemaZ: AnyZod, mode: "full" | "minimal", key = ""): any {
  const def = schemaZ._def ?? schemaZ.def;
  const full = mode === "full";
  switch (def.type) {
    case "optional":
    case "default":
      return full ? sampleInput(def.innerType, mode, key) : undefined;
    case "nullable":
      return sampleInput(def.innerType, mode, key);
    case "pipe":
      return sampleInput(def.in, mode, key);
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(def.shape as Record<string, AnyZod>)) {
        const s = sampleInput(v, mode, k);
        if (s !== undefined) out[k] = s;
      }
      return out;
    }
    case "array":
      return [sampleInput(def.element, mode, key)];
    case "enum":
      return Object.values(def.entries)[0];
    case "literal":
      return def.values[0];
    case "union":
      return sampleInput(def.options[0], mode, key);
    case "record":
      return { k: "v" };
    case "boolean":
      return true;
    case "number":
      return 2;
    case "string": {
      if (key === "keys") return "custom.color";
      const checks: any[] = def.checks ?? [];
      const formats = checks.map((c) => c?._zod?.def?.format);
      if (formats.includes("email")) return "test@example.com";
      if (formats.includes("url")) return "https://example.com/a.png";
      if (formats.includes("regex")) return "1234567890123";
      if (/^(after|before)$/.test(key)) return undefined;
      if (/email/i.test(key)) return "test@example.com";
      if (/currency/i.test(key)) return "CHF";
      if (/countryCode/i.test(key)) return "CH";
      if (/(amount|price|value)$/i.test(key)) return "10.00";
      if (/(^id$|Id$|Ids$|^gid|^owner)/.test(key)) return "gid://shopify/Product/1234567890123";
      if (/date|At$/i.test(key)) return "2026-12-01T00:00:00Z";
      if (/url|src/i.test(key)) return "https://example.com/a.png";
      return "test";
    }
    default:
      return undefined;
  }
}
