// The /generate-sdk-from-openapi/ page. English is the source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts,
// pt-br.ts, de.ts in this folder) must have exactly this shape. Code, commands, identifiers and numbers are not
// translated. Imported by i18n/pages.ts (glob) and read by components/pages/generate-sdk-from-openapi.astro through
// getPage(); no data schema beyond the shape below. The user asked for all pages in six languages ("Hepsi", "Altı dilde").
// `mapped` and `warned` copy the English values of the openapi page on purpose: this page does not depend on that page's messages.

export const messages = {
  title: "Generate an SDK from OpenAPI in six languages",
  description: "Generate TypeScript, Python, Java, Go, Rust and C# SDKs from an OpenAPI 3.0 or 3.1 document with sdkloom: real commands, what carries over, and one guide per language.",
  crumbHome: "Home",
  crumb: "Generate an SDK from OpenAPI",
  kicker: "Guide",
  heading: "Generate an SDK from OpenAPI",
  /** `code` spans become <code>. */
  lede: "With sdkloom you generate SDKs from an OpenAPI 3.0 or 3.1 JSON document in six steps: `sdkloom init`, `sdkloom import openapi openapi.json`, `sdkloom build`, then test and publish. You get TypeScript, Python, Java, Go, Rust and C# SDKs with no third-party dependencies. Node.js 24 or later runs the command.",
  installCta: "Install sdkloom",
  carriesCta: "What the import carries over",
  /** The link to the example; the example's name stays. */
  exampleCta: "Example: openapi-shop",
  stepsTitle: "Six steps",
  stepLabel: "Step",
  terminalTitle: "terminal",
  steps: [
    { title: "Create a project with the languages you want", text: "`--empty` skips the sample scenario and test. Edit the placeholder package names in sdkloom.config.ts." },
    { title: "Import the OpenAPI document", text: "OpenAPI 3.0 or 3.1 in JSON. It replaces the sample definition `init` wrote, and never one you edited. Warnings list what could not be carried over." },
    { title: "Build the SDKs", text: "One SDK per target in generated/<language>/, each using only its language's standard library." },
    { title: "Test them", text: "The same scenarios run against every SDK on its oldest and newest supported runtime. `--container` runs missing runtimes in Docker." },
    { title: "Check it against the real API", text: "Calls every read operation through the generated TypeScript SDK and reports answers that do not decode and fields the definition does not declare." },
    { title: "Package and publish", text: "A dry run writes each package with an SBOM into dist/." },
  ],
  languagesTitle: "Pick your language",
  languagesLede: "One guide per language: the command to generate it, the generated code, the runtimes it supports and how it is published.",
  /** {name} is the language's name. */
  languageCard: "Generate a {name} SDK from OpenAPI",
  /** {registry} is where the SDK is published, {http} the HTTP client it uses. */
  languageMeta: "{registry} · HTTP with {http}",
  carriesTitle: "What carries over, and what is a warning",
  mapped: [
    { from: "components.schemas", to: "models (model())" },
    { from: "allOf", to: "one merged model" },
    { from: "oneOf / anyOf with a discriminator", to: "a union (union())" },
    { from: "oneOf / anyOf without a discriminator, options of different JSON kinds (a string or an array), in a model field", to: "t.oneOf(…)" },
    { from: "nullable (3.0) or type: [..., \"null\"] (3.1)", to: "t.nullable(…)" },
    { from: "enum", to: "t.enum([...]); unknown values from newer servers are kept" },
    { from: "multipart/form-data bodies", to: "t.multipart()" },
    { from: "text/event-stream responses", to: "events: Model (server-sent events)" },
    { from: "4xx / 5xx responses", to: "named, typed errors" },
    { from: "securitySchemes", to: "the recipe to add (bearer, apiKeyHeader, basic, oauthClientCredentials)" },
  ],
  warnedTitle: "Printed as warnings",
  warned: [
    "Recursive schemas",
    "Cookie parameters",
    "HEAD operations",
    "oneOf/anyOf without a discriminator whose options share a JSON kind",
    "Bodies other than JSON, multipart and bytes (sent as t.bytes())",
  ],
  faqTitle: "Generating from OpenAPI: questions",
  faq: [
    { q: "How do I generate an SDK from an OpenAPI document?", a: "Run `sdkloom init --targets <languages> --empty`, delete the sample sdk/index.ts, run `sdkloom import openapi openapi.json` to write the definition from your OpenAPI 3.0 or 3.1 JSON document, then `sdkloom build`. The SDKs are written to generated/<language>/." },
    { q: "Which languages can I generate from OpenAPI?", a: "TypeScript, Python, Java, Go, Rust and C#, each using only its standard library." },
    { q: "Does sdkloom support OpenAPI YAML or Swagger 2.0?", a: "Not directly: the importer reads OpenAPI 3.0 and 3.1 in JSON. Convert YAML to JSON, and Swagger 2.0 to OpenAPI 3.x, first." },
    { q: "What happens to parts of my spec sdkloom does not support?", a: "They are printed as warnings and left out or simplified: recursive schemas, cookie parameters, HEAD operations, unions without a discriminator whose options share a JSON kind, and bodies other than JSON, multipart and bytes." },
    { q: "Do I regenerate from OpenAPI every time the spec changes?", a: "No. The import is a starting point; afterwards sdk/index.ts is the definition you edit, where you also add middleware, pagination, webhooks and logic that OpenAPI cannot describe. Re-import into a new file to compare when the spec changes." },
  ],
  related: "Related",
  relatedOpenapi: "OpenAPI to SDKs",
  relatedStart: "Get started",
  relatedHowTo: "How to build an SDK",
  relatedAlternative: "OpenAPI Generator alternative",
  relatedCompare: "Compare SDK generators",
};

export type Messages = typeof messages;
