// Contract harness used by the A/B comparison: loads a built checkout's
// dist/tools/registry.js and runs every tool against a mock Admin API built
// from a schema SDL file (plain or .gz). Works for old and new code alike.
//   node scripts/contract-harness.mjs <repoDir> <schema.graphql[.gz]> [json-out]
import fs from "fs";
import path from "path";
import { createRequire } from "module";
const [,, repoDir, schemaFile, outFile] = process.argv;
const req = createRequire(path.join(repoDir, "package.json"));
const G = req("graphql");
const { buildSchema, parse, validate, execute, NoDeprecatedCustomRule, getNamedType, getNullableType,
  isListType, isScalarType, isEnumType, isObjectType, isAbstractType, isInputObjectType, isNonNullType } = G;
const raw = fs.readFileSync(schemaFile);
const schema = buildSchema((schemaFile.endsWith(".gz") ? (await import("zlib")).gunzipSync(raw) : raw).toString("utf8"));

function mockScalar(name, field) {
  switch (name) {
    case "ID": return `gid://shopify/Mock/${Math.floor(Math.random()*1e9)}`;
    case "Int": return 3;
    case "Float": return 1.5;
    case "Boolean": return true;
    case "DateTime": return "2026-12-01T10:00:00Z";
    case "Date": return "2026-12-01";
    case "Money": case "Decimal": return "10.00";
    case "UnsignedInt64": return "100";
    case "URL": return "https://example.com/x.png";
    case "JSON": return field === "rows" ? [["a", 1], ["b", 2]] : {};
    case "HTML": return "<p>x</p>";
    case "FormattedString": return "x";
    default: return "text";
  }
}
function resolver(source, args, ctx, info) {
  if (source && Object.prototype.hasOwnProperty.call(source, info.fieldName)) return source[info.fieldName];
  let t = getNullableType(info.returnType);
  if (isListType(t)) {
    if (/[uU]serErrors|parseErrors|^errors$/.test(info.fieldName)) return [];
    const inner = getNullableType(t.ofType);
    if (isScalarType(inner)) return [mockScalar(inner.name, info.fieldName), mockScalar(inner.name, info.fieldName)];
    if (isEnumType(inner)) return [inner.getValues()[0].value];
    if (isListType(inner)) return [[mockScalar("String")]];
    return [{}, {}];
  }
  if (isScalarType(t)) return mockScalar(t.name, info.fieldName);
  if (isEnumType(t)) return t.getValues()[0].value;
  return {};
}
const typeResolver = (value, ctx, info, abstractType) => {
  const types = schema.getPossibleTypes(abstractType);
  const want = ctx?.gidType && types.find(t => t.name === ctx.gidType);
  return (want ?? types[0]).name;
};

// deprecated input field usage inside variables
function deprecatedInputs(type, value, p, out) {
  if (value === null || value === undefined) return;
  type = getNullableType(type);
  if (isListType(type)) { if (Array.isArray(value)) value.forEach((v,i)=>deprecatedInputs(type.ofType, v, `${p}[${i}]`, out)); return; }
  if (isInputObjectType(type) && typeof value === "object") {
    const fields = type.getFields();
    for (const [k,v] of Object.entries(value)) {
      const f = fields[k];
      if (!f) continue;
      if (f.deprecationReason) out.push(`${p}.${k} deprecated: ${f.deprecationReason.slice(0,90)}`);
      deprecatedInputs(f.type, v, `${p}.${k}`, out);
    }
  }
}

// ---- sample input generation from zod -----------------------------------
function sample(schemaZ, key = "", full = true) {
  const def = schemaZ._def ?? schemaZ.def;
  const tn = def.typeName ?? def.type;
  switch (tn) {
    case "ZodOptional": case "optional": return full ? sample(def.innerType, key, full) : undefined;
    case "ZodDefault": case "default": return full ? sample(def.innerType, key, full) : undefined;
    case "ZodNullable": case "nullable": return sample(def.innerType, key, full);
    case "ZodEffects": case "pipe": return sample(def.schema ?? def.in, key, full);
    case "ZodObject": case "object": {
      const shape = typeof def.shape === "function" ? def.shape() : def.shape;
      const o = {};
      for (const [k, v] of Object.entries(shape)) { const s = sample(v, k, full); if (s !== undefined) o[k] = s; }
      return o;
    }
    case "ZodArray": case "array": return [sample(def.element ?? def.type, key, full)];
    case "ZodEnum": case "enum": { const vals = def.entries ? Object.values(def.entries) : def.values; return vals[0]; }
    case "ZodNativeEnum": return Object.values(def.values)[0];
    case "ZodLiteral": case "literal": return def.value ?? def.values?.[0];
    case "ZodUnion": case "union": return sample(def.options[0], key, full);
    case "ZodRecord": case "record": return { k: "v" };
    case "ZodBoolean": case "boolean": return true;
    case "ZodNumber": case "number": return 2;
    case "ZodAny": case "ZodUnknown": case "any": case "unknown": return "x";
    case "ZodString": case "string": {
      const checks = def.checks ?? [];
      if (checks.some(c => (c.kind ?? c._zod?.def?.format) === "email" || c.format === "email")) return "test@example.com";
      if (checks.some(c => c.kind === "regex" || c._zod?.def?.format === "regex")) return "1234567890123";
      if (/^(after|before)$/.test(key)) return undefined;
      if (/email/i.test(key)) return "test@example.com";
      if (/currency/i.test(key)) return "CHF";
      if (/countryCode/i.test(key)) return "CH";
      if (/(amount|price|value)$/i.test(key)) return "10.00";
      if (key === "keys") return "custom.color";
      if (/(^id$|Id$|Ids$|^gid|^owner)/.test(key)) return "gid://shopify/Product/1234567890123";
      if (/query/i.test(key)) return "FROM sales SHOW total_sales SINCE -7d";
      if (/date|At$/i.test(key)) return "2026-12-01T00:00:00Z";
      if (/url|src/i.test(key)) return "https://example.com/a.png";
      return "test";
    }
    default: return undefined;
  }
}

const reg = await import(path.join(repoDir, "dist/tools/registry.js"));
const tools = reg.tools;
const results = [];
for (const tool of tools) {
  const calls = [];
  const client = {
    async request(query, variables = {}) {
      const doc = typeof query === "string" ? parse(query) : query;
      const errs = validate(schema, doc).map(e => e.message);
      const dep = validate(schema, doc, [NoDeprecatedCustomRule]).map(e => e.message);
      const depIn = [];
      for (const d of doc.definitions) if (d.kind === "OperationDefinition") for (const vd of d.variableDefinitions ?? []) {
        const t = G.typeFromAST(schema, vd.type); if (t) deprecatedInputs(t, variables[vd.variable.name.value], "$"+vd.variable.name.value, depIn);
      }
      const ex = errs.length ? { errors: [] } : await execute({ schema, document: doc, variableValues: variables, fieldResolver: resolver, typeResolver, contextValue: { gidType: (JSON.stringify(variables).match(/gid:\/\/shopify\/(\w+)\//) || [])[1] } });
      const execErr = (ex.errors ?? []).map(e => e.message);
      calls.push({ errs, dep: [...dep, ...depIn], execErr });
      if (errs.length || execErr.length) throw new Error("GraphQL error: " + [...errs, ...execErr].join(" | "));
      return ex.data;
    },
    setHeader() {}, setHeaders() {},
  };
  tool.initialize(client);
  const r = { name: tool.name, runs: [] };
  for (const mode of ["full", "minimal"]) {
    let input = sample(tool.schema, "", mode === "full") ?? {};
    // countOnly / fields handled separately
    if (mode === "full") { delete input.countOnly; delete input.fields; }
    let parsed; try { parsed = tool.schema.parse(input); } catch (e) { r.runs.push({ mode, ok: false, stage: "zod", error: (e.issues ?? [e]).map(i=>i.path?.join(".")+": "+i.message).join("; ") }); continue; }
    calls.length = 0;
    try { const out = await tool.execute(parsed); r.runs.push({ mode, ok: true, calls: [...calls], outKeys: out && typeof out === "object" ? Object.keys(out) : typeof out }); }
    catch (e) { r.runs.push({ mode, ok: false, stage: "exec", error: e.message.slice(0, 400), calls: [...calls] }); }
  }
  // every selectable field on its own + countOnly
  const shape = tool.schema.shape;
  if (shape.fields) {
    const def = shape.fields._def; const arr = def.innerType ?? def.schema; 
    const en = (arr._def.element ?? arr._def.type); const names = en._def.entries ? Object.values(en._def.entries) : en._def.values;
    for (const f of names) {
      const base = sample(tool.schema, "", false) ?? {};
      let parsed; try { parsed = tool.schema.parse({ ...base, fields: [f] }); } catch(e) { r.runs.push({mode:`fields:${f}`, ok:false, stage:"zod", error:String(e).slice(0,200)}); continue; }
      calls.length = 0;
      try { const out = await tool.execute(parsed); r.runs.push({ mode: `fields:${f}`, ok: true, calls: [...calls], out: JSON.stringify(out).slice(0, 300) }); }
      catch (e) { r.runs.push({ mode: `fields:${f}`, ok: false, stage: "exec", error: e.message.slice(0, 300), calls: [...calls] }); }
    }
  }
  if (shape.countOnly) {
    const base = sample(tool.schema, "", false) ?? {};
    calls.length = 0;
    try { const out = await tool.execute(tool.schema.parse({ ...base, countOnly: true })); r.runs.push({ mode: "countOnly", ok: true, calls: [...calls], out: JSON.stringify(out) }); }
    catch (e) { r.runs.push({ mode: "countOnly", ok: false, stage: "exec", error: e.message.slice(0,300), calls: [...calls] }); }
  }
  results.push(r);
}
const summary = results.map(r => ({ tool: r.name, runs: r.runs.length, failed: r.runs.filter(x => !x.ok).length,
  deprecated: [...new Set(r.runs.flatMap(x => (x.calls ?? []).flatMap(c => c.dep)))] }));
const tot = { tools: results.length, runs: summary.reduce((a,b)=>a+b.runs,0), failedRuns: summary.reduce((a,b)=>a+b.failed,0),
  toolsWithFailures: summary.filter(s=>s.failed).length, toolsUsingDeprecated: summary.filter(s=>s.deprecated.length).length };
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ tot, summary, results }, null, 1));
console.log(JSON.stringify(tot));
for (const r of results) for (const x of r.runs) if (!x.ok) console.log(`FAIL ${r.name} [${x.mode}] ${x.stage}: ${x.error}`);
for (const s of summary) for (const d of s.deprecated) console.log(`DEPR ${s.tool}: ${d}`);
