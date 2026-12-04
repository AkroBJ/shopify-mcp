#!/usr/bin/env node
// Download the public Shopify Admin GraphQL schema for an API version and
// store it (descriptions stripped, deprecations kept) as a gzipped SDL
// fixture for the schema contract tests.
//
//   node scripts/update-schema.mjs [version]     (default: config DEFAULT_API_VERSION)
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildClientSchema, getIntrospectionQuery, parse, print, printSchema, visit } from "graphql";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configSrc = fs.readFileSync(path.join(root, "src/lib/config.ts"), "utf8");
const defaultVersion = /DEFAULT_API_VERSION = "([^"]+)"/.exec(configSrc)[1];
const version = process.argv[2] ?? defaultVersion;

const res = await fetch(`https://shopify.dev/admin-graphql-direct-proxy/${version}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ query: getIntrospectionQuery({ inputValueDeprecation: true }) }),
});
if (!res.ok) throw new Error(`Schema download failed: HTTP ${res.status}`);
const { data } = await res.json();
const sdl = printSchema(buildClientSchema(data));
const stripped = print(visit(parse(sdl), { enter: (n) => (n.description ? { ...n, description: undefined } : undefined) }));
const out = path.join(root, "test/fixtures", `admin-${version}.graphql.gz`);
fs.writeFileSync(out, zlib.gzipSync(stripped, { level: 9 }));
console.log(`Wrote ${path.relative(root, out)} (${fs.statSync(out).size} bytes)`);
