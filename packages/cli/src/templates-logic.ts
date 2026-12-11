// Files `sdkloom init --logic-only` writes: a package of pure functions and models with no HTTP operations, such as
// shared fee rules, formatting or validation a team ships to every language. The functions are written once in the
// TypeScript subset and transpiled; a scenario proves every language computes the same result.

const NAME = "pricing";

export const LOGIC_CONFIG = [
  'import { defineConfig } from "@sdkloom/core";',
  "",
  "export default defineConfig({",
  `  name: "${NAME}",`,
  '  version: "0.1.0",',
  '  source: "sdk/index.ts",',
  `  targets: { typescript: { package: "${NAME}-logic" } },`,
  "});",
  "",
].join("\n");

export const LOGIC_DEFINITION = [
  'import { logic, model, sdk, t } from "@sdkloom/core";',
  "",
  "/** A price in minor units, the shape every language shares. */",
  'export const Price = model("Price", { cents: t.int({ doc: "Amount in minor units." }), currency: t.string({ doc: "ISO 4217 code." }) }, { doc: "A price." });',
  "",
  "/** The fee for an amount: 2.9% rounded up, plus 30 cents. */",
  "export const feeCents = logic(",
  '  "feeCents",',
  '  { input: { amountCents: t.int() }, returns: t.int(), doc: "The fee for an amount in minor units: 2.9% rounded up, plus 30." },',
  "  (input) => Math.ceil(input.amountCents * 0.029) + 30,",
  ");",
  "",
  "/** A price as text, e.g. \"EUR 12.05\". */",
  "export const formatCents = logic(",
  '  "formatCents",',
  '  { input: { cents: t.int(), currency: t.string() }, returns: t.string(), doc: "A price as text, such as EUR 12.05." },',
  "  (input) => {",
  "    const whole = Math.floor(input.cents / 100);",
  "    const rest = input.cents % 100;",
  '    return `${input.currency} ${whole}.${rest < 10 ? "0" : ""}${rest}`;',
  "  },",
  ");",
  "",
  "// A logic-only package: no operations and no servers, so the generated packages make no HTTP calls.",
  `export default sdk("${NAME.charAt(0).toUpperCase()}${NAME.slice(1)}", {`,
  '  doc: "Pricing rules shared by every language.",',
  "  operations: {},",
  "  types: [Price],",
  "  logic: [feeCents, formatCents],",
  "});",
  "",
].join("\n");

const SCENARIO = `${JSON.stringify(
  {
    id: "0001-fee",
    name: "feeCents rounds 2.9% up and adds 30 in every language",
    level: "MUST",
    requirements: ["PRICING-FEE"],
    logic: { name: "feeCents", args: { amountCents: 1000 } },
    expect: { equals: 59 },
  },
  null,
  2,
)}\n`;

export function logicTemplateFiles(empty: boolean): readonly (readonly [string, string])[] {
  return [
    [".gitignore", "generated/\ndist/\n"],
    ["sdkloom.config.ts", LOGIC_CONFIG],
    ["sdk/index.ts", LOGIC_DEFINITION],
    ...(empty ? [] : [["scenarios/0001-fee.json", SCENARIO] as const]),
  ];
}
