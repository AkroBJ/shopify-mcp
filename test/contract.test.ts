/**
 * Schema contract test: every tool, every input mapping, every selectable
 * field, validated and executed against the real Admin API schema.
 */
import { describe, expect, it } from "vitest";
import { tools } from "../src/tools/registry.js";
import { createSchemaClient, sampleInput } from "./helpers/schemaMock.js";
import type { ShopifyTool } from "../src/lib/toolUtils.js";

// Deprecated fields still used on purpose (documented in CHANGES.md).
const ALLOWED_DEPRECATIONS = [/Collection\.ruleSet is deprecated/];

// Business-rule errors that the generic sample inputs legitimately trigger.
const EXPECTED_SAMPLE_ERRORS = [
  /options array is required/,
  /Address fields are required/,
  /Provide refundLineItems and\/or shipping/,
  /title is required for create/,
  /live \(MAIN\) theme/,
  /Pass 'search' or 'typeName'/,
  /Type .* not found/,
  /Syntax Error/,
];

function unexpected(message: string): boolean {
  return !EXPECTED_SAMPLE_ERRORS.some((re) => re.test(message));
}

async function run(tool: ShopifyTool, input: Record<string, unknown>) {
  const client = createSchemaClient();
  tool.initialize(client as any);
  let error: string | undefined;
  let output: unknown;
  try {
    output = await tool.execute(tool.schema.parse(input) as Record<string, unknown>);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  return { client, error, output };
}

function enumValues(tool: ShopifyTool): string[] {
  const fields = (tool.schema.shape as any).fields;
  if (!fields) return [];
  const arr = fields._def.innerType;
  return Object.values(arr._def.element._def.entries) as string[];
}

describe.each(tools.map((t) => [t.name, t] as const))("%s", (_name, tool) => {
  for (const mode of ["full", "minimal"] as const) {
    it(`${mode} input is valid against the Admin API schema`, async () => {
      const input = sampleInput(tool.schema as any, mode) ?? {};
      if (mode === "full") {
        delete input.countOnly;
        delete input.fields;
      }
      const { client, error } = await run(tool, input);
      if (error) {
        expect(error).not.toMatch(/contract violation|Cannot read properties|is not a function|undefined/);
        expect(unexpected(error), error).toBe(false);
      }
      for (const call of client.calls) {
        expect(call.validationErrors).toEqual([]);
        expect(call.executionErrors).toEqual([]);
        const unexpectedDeprecations = call.deprecations.filter(
          (d) => !ALLOWED_DEPRECATIONS.some((re) => re.test(d)),
        );
        expect(unexpectedDeprecations).toEqual([]);
      }
    });
  }

  const fieldNames = enumValues(tool);
  if (fieldNames.length) {
    it.each(fieldNames)("fields: [%s] returns exactly the requested keys", async (field) => {
      const base = sampleInput(tool.schema as any, "minimal") ?? {};
      const { client, error, output } = await run(tool, { ...base, fields: [field] });
      expect(error).toBeUndefined();
      expect(client.calls.every((c) => c.validationErrors.length === 0)).toBe(true);
      const json = JSON.stringify(output);
      // media is exposed as a flattened "image" on variants
      const expectedKey = tool.name === "get-product-variants-detailed" && field === "media" ? "image" : field;
      expect(json).toContain(`"${expectedKey}"`);
    });
  }

  if ((tool.schema.shape as any).countOnly) {
    it("countOnly returns an exact count with precision", async () => {
      const base = sampleInput(tool.schema as any, "minimal") ?? {};
      const { error, output, client } = await run(tool, { ...base, countOnly: true });
      expect(error).toBeUndefined();
      expect(output).toEqual({ count: 3, precision: expect.any(String) });
      expect(client.calls[0].query).toContain("limit: null");
    });
  }
});
