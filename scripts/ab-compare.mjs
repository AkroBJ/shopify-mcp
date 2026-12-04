#!/usr/bin/env node
// A/B comparison between two built checkouts (A = baseline, B = candidate).
//
//   node scripts/ab-compare.mjs <A-dir> <B-dir> <schema-old.graphql[.gz]> <schema-new.graphql[.gz]> [report.md]
//
// For each side it measures, with the same inputs:
//   1. what an MCP client sees (tools, descriptions, annotations) via stdio
//   2. behaviour on an auth error against a real *.myshopify.com host
//   3. contract runs of every tool against both schema versions
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = path.dirname(fileURLToPath(import.meta.url));
const [, , A, B, schemaOld, schemaNew, reportPath] = process.argv;
if (!A || !B || !schemaOld || !schemaNew) {
  console.error("usage: ab-compare.mjs <A-dir> <B-dir> <schema-old> <schema-new> [report.md]");
  process.exit(2);
}
const label = (f) => path.basename(f).replace(/\.graphql(\.gz)?$/, "");

async function mcpProbe(dir) {
  const req = createRequire(path.join(B, "package.json"));
  const { Client } = await import(req.resolve("@modelcontextprotocol/sdk/client/index.js"));
  const { StdioClientTransport } = await import(req.resolve("@modelcontextprotocol/sdk/client/stdio.js"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(dir, "dist/index.js"), "--domain=ab-test-nonexistent.myshopify.com"],
    env: { ...process.env, SHOPIFY_ACCESS_TOKEN: "shpat_invalid_ab_test", MYSHOPIFY_DOMAIN: "" },
    stderr: "ignore",
  });
  const client = new Client({ name: "ab", version: "1" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  let call;
  try {
    const r = await client.callTool({ name: "get-shop-info", arguments: {} });
    call = { isError: !!r.isError, text: (r.content?.[0]?.text ?? "").slice(0, 160) };
  } catch (e) {
    call = { isError: true, text: `protocol error: ${String(e.message).slice(0, 140)}` };
  }
  await client.close();
  return {
    tools: tools.length,
    withDescription: tools.filter((t) => t.description).length,
    withAnnotations: tools.filter((t) => t.annotations && typeof t.annotations.readOnlyHint === "boolean").length,
    errorCall: call,
  };
}

function contract(dir, schema) {
  const out = path.join(fs.mkdtempSync("/tmp/ab-"), "r.json");
  const r = spawnSync(process.execPath, [path.join(here, "contract-harness.mjs"), dir, schema, out], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const data = JSON.parse(fs.readFileSync(out, "utf8"));
  const runs = data.results.flatMap((t) => t.runs.map((x) => ({ ...x, tool: t.name })));
  const contractFail = runs.filter((x) => !x.ok && /GraphQL error/.test(x.error ?? ""));
  const fieldKeyMismatch = runs.filter(
    (x) => x.ok && x.mode.startsWith("fields:") && !x.out.includes(`"${x.mode.slice(7)}"`) && x.mode !== "fields:media",
  );
  return {
    tools: data.tot.tools,
    runs: data.tot.runs,
    contractFailures: contractFail.map((x) => `${x.tool} [${x.mode}]: ${x.error.replace(/^.*GraphQL error: /, "").slice(0, 140)}`),
    deprecated: data.summary.flatMap((s) => s.deprecated.map((d) => `${s.tool}: ${d.slice(0, 120)}`)),
    fieldKeyMismatch: fieldKeyMismatch.map((x) => `${x.tool} ${x.mode}`),
  };
}

const result = {};
for (const [side, dir] of [["A", A], ["B", B]]) {
  result[side] = {
    mcp: await mcpProbe(dir),
    old: contract(dir, schemaOld),
    new: contract(dir, schemaNew),
  };
}

const lines = [];
const row = (k, a, b) => lines.push(`| ${k} | ${a} | ${b} |`);
lines.push(`# A/B test report`, "", `A = ${A}`, `B = ${B}`, "", "| Metric | A (baseline) | B (this fork) |", "|---|---|---|");
row("Tools listed via MCP", result.A.mcp.tools, result.B.mcp.tools);
row("Tools with description sent to client", result.A.mcp.withDescription, result.B.mcp.withDescription);
row("Tools with safety annotations", result.A.mcp.withAnnotations, result.B.mcp.withAnnotations);
row("Auth error returned as isError result", result.A.mcp.errorCall.isError, result.B.mcp.errorCall.isError);
for (const s of ["old", "new"]) {
  const v = label(s === "old" ? schemaOld : schemaNew);
  row(`Contract runs (${v})`, result.A[s].runs, result.B[s].runs);
  row(`Schema contract failures (${v})`, result.A[s].contractFailures.length, result.B[s].contractFailures.length);
  row(`Deprecated fields/inputs used (${v})`, result.A[s].deprecated.length, result.B[s].deprecated.length);
  row(`'fields' responses with wrong keys (${v})`, result.A[s].fieldKeyMismatch.length, result.B[s].fieldKeyMismatch.length);
}
lines.push("", "## Auth error message", "", `- A: ${result.A.mcp.errorCall.text}`, `- B: ${result.B.mcp.errorCall.text}`);
for (const side of ["A", "B"]) {
  for (const s of ["old", "new"]) {
    const v = label(s === "old" ? schemaOld : schemaNew);
    const r = result[side][s];
    if (r.contractFailures.length + r.deprecated.length + r.fieldKeyMismatch.length === 0) continue;
    lines.push("", `## ${side} details (${v})`, "");
    for (const f of r.contractFailures) lines.push(`- contract: ${f}`);
    for (const d of r.deprecated) lines.push(`- deprecated: ${d}`);
    for (const m of r.fieldKeyMismatch) lines.push(`- wrong keys: ${m}`);
  }
}
const md = lines.join("\n") + "\n";
if (reportPath) fs.writeFileSync(reportPath, md);
console.log(md);
