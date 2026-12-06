// Files created by `sdkloom init`: a small, working petstore SDK project.

const PROJECT_NAME = "petstore";

/** Targets `sdkloom init --targets` can write, in the order the README lists languages. */
export const INIT_TARGETS = ["typescript", "python", "java", "go", "rust", "csharp"] as const;
export type InitTarget = (typeof INIT_TARGETS)[number];

/** Placeholder coordinates for each language, derived from the project name; the author replaces them. */
const TARGET_LINES: Readonly<Record<InitTarget, (name: string) => string>> = {
  typescript: (name) => `typescript: { package: "@acme/${name}" }`,
  python: (name) => `python: { package: "${name}-sdk", module: "${name}" }`,
  java: (name) => `java: { package: "com.example.${name}", groupId: "com.example", artifactId: "${name}" }`,
  go: (name) => `go: { module: "example.com/${name}" }`,
  rust: (name) => `rust: { crate: "${name}-sdk" }`,
  csharp: (name) => `csharp: { package: "Example.${name.charAt(0).toUpperCase()}${name.slice(1)}" }`,
};

const PUBLISH_BLOCK = (name: string): string[] => [
  "  publish: {",
  '    license: "Apache-2.0",',
  `    homepage: "https://example.com/${name}",`,
  `    repository: "https://github.com/example/${name}",`,
  '    authors: ["Your Name"],',
  "  },",
];

/** The default config: the TypeScript target only, no publish block. */
const CONFIG = [
  'import { defineConfig } from "@sdkloom/core";',
  "",
  "export default defineConfig({",
  `  name: "${PROJECT_NAME}",`,
  '  version: "0.1.0",',
  '  source: "sdk/index.ts",',
  `  targets: { typescript: { package: "${PROJECT_NAME}-sdk" } },`,
  "});",
  "",
].join("\n");

/** sdkloom.config.ts for the given targets, with placeholder package names and a publish block. */
function configFor(targets: readonly InitTarget[]): string {
  return [
    'import { defineConfig } from "@sdkloom/core";',
    "",
    "export default defineConfig({",
    `  name: "${PROJECT_NAME}",`,
    '  version: "0.1.0",',
    '  source: "sdk/index.ts",',
    "  targets: {",
    ...targets.map((target) => `    ${TARGET_LINES[target](PROJECT_NAME)},`),
    "  },",
    ...PUBLISH_BLOCK(PROJECT_NAME),
    "});",
    "",
  ].join("\n");
}

/** The sample definition `sdkloom init` writes; `import openapi` may replace it while it is unchanged. */
export const DEFINITION = [
  'import { get, middleware, model, post, sdk, t } from "@sdkloom/core";',
  "",
  'const Pet = model("Pet", { id: t.string({ doc: "Pet id." }), name: t.string(), tag: t.optional(t.string()) }, { doc: "A pet." });',
  'const NewPet = model("NewPet", { name: t.string(), tag: t.optional(t.string()) });',
  "",
  'const bearer = middleware("bearer", { config: { apiKey: t.secret({ doc: "API key." }) } }, async (req, next, ctx) =>',
  '  next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),',
  ");",
  "",
  'export default sdk("Petstore", {',
  '  doc: "A small pet store API.",',
  '  servers: { production: "https://petstore.example.com/v1" },',
  "  use: [bearer],",
  "  operations: {",
  '    getPet: get("/pets/{id}", { path: { id: t.string() }, returns: Pet, errors: { 404: "NotFound" }, doc: "Returns one pet." }),',
  '    listPets: get("/pets", { query: { limit: t.optional(t.int()) }, returns: t.list(Pet), doc: "Lists pets." }),',
  '    createPet: post("/pets", { body: NewPet, returns: Pet, doc: "Adds a pet." }),',
  "  },",
  "});",
  "",
].join("\n");

const TESTS = [
  'import { test } from "node:test";',
  'import assert from "node:assert/strict";',
  'import { NotFoundError } from "../generated/typescript/src/index.ts";',
  'import { examples, mockClient } from "../generated/typescript/src/testing.ts";',
  "",
  'test("getPet returns the pet and sends the API key", async () => {',
  '  const { client, mock } = mockClient({ apiKey: "secret" });',
  '  mock.getPet.returns(examples.Pet({ id: "p1", name: "Rex" }));',
  "",
  '  const pet = await client.getPet({ id: "p1" });',
  "",
  '  assert.equal(pet.name, "Rex");',
  '  assert.equal(mock.getPet.calls[0]?.header("authorization"), "Bearer secret");',
  "});",
  "",
  'test("getPet turns a 404 into NotFoundError", async () => {',
  "  const { client, mock } = mockClient();",
  '  mock.getPet.fails(404, { message: "no such pet" });',
  "",
  '  await assert.rejects(client.getPet({ id: "missing" }), NotFoundError);',
  "});",
  "",
].join("\n");

const SCENARIO = `${JSON.stringify(
  {
    id: "0001-get-pet",
    name: "getPet encodes the id in the path and decodes the pet",
    level: "MUST",
    requirements: ["PETSTORE-GET-PET"],
    config: { apiKey: "test" },
    call: { op: "getPet", args: { id: "p 1" } },
    expectRequest: { method: "GET", path: "/pets/p%201", headers: { authorization: "Bearer test" } },
    respond: { status: 200, json: { id: "p 1", name: "Rex" } },
    expect: { equals: { id: "p 1", name: "Rex" } },
  },
  null,
  2,
)}\n`;

const SAMPLE_FILES: readonly (readonly [string, string])[] = [
  ["tests/pets.test.ts", TESTS],
  ["scenarios/0001-get-pet.json", SCENARIO],
];

/** SECURITY.md for the SDK project: private reporting through the repository's Security tab and a versions table. */
const SECURITY = (name: string): string =>
  [
    `# Security Policy for ${name}`,
    "",
    "## Reporting a vulnerability",
    "",
    "Please do **not** open a public issue for security problems.",
    "",
    "Report vulnerabilities privately through GitHub: open the repository's **Security** tab and choose",
    `**Report a vulnerability** (or go to https://github.com/example/${name}/security/advisories/new).`,
    "Include the affected version, steps to reproduce and the impact you expect.",
    "",
    "We aim to acknowledge reports within 3 working days and to agree on a fix and disclosure timeline with you.",
    "",
    "## Supported versions",
    "",
    "Replace this table with the versions you support.",
    "",
    "| Version | Supported |",
    "|---|---|",
    "| 0.1.x | yes |",
    "",
    "## Scope",
    "",
    `Vulnerabilities in ${name} and in the SDK packages published from it, for every language. Problems in the sdkloom`,
    "toolchain itself go to https://github.com/Atanur/sdkloom/security/advisories/new.",
    "",
  ].join("\n");

/** Files init writes only when the project does not have them yet; an existing one is kept. */
export const KEPT_IF_PRESENT: readonly string[] = ["SECURITY.md"];

export interface TemplateOptions {
  /** Targets to write into the config; undefined keeps the default (TypeScript only). */
  readonly targets?: readonly InitTarget[] | undefined;
  /** Skip the sample scenario and test: definition and config only. */
  readonly empty?: boolean;
}

export function templateFiles(options: TemplateOptions = {}): readonly (readonly [string, string])[] {
  return [
    [".gitignore", "generated/\ndist/\n"],
    ["sdkloom.config.ts", options.targets === undefined ? CONFIG : configFor(options.targets)],
    ["sdk/index.ts", DEFINITION],
    ["SECURITY.md", SECURITY(PROJECT_NAME)],
    ...(options.empty === true ? [] : SAMPLE_FILES),
  ];
}

export const TEMPLATE_FILES: readonly (readonly [string, string])[] = templateFiles();
