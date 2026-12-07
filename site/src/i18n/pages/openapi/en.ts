// The /openapi/ page. English is the source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts, pt-br.ts,
// de.ts in this folder) must have exactly this shape. Code, commands, identifiers and numbers are not translated.

export const messages = {
  title: "OpenAPI to SDKs in TypeScript, Python, Java, Go, Rust and C#",
  description: "Import an OpenAPI 3.0 or 3.1 document and generate SDKs with no third-party dependencies in six languages, with client logic written once and the same tests run against every SDK.",
  crumbHome: "Home",
  crumb: "OpenAPI",
  kicker: "OpenAPI",
  heading: "From an OpenAPI document to six SDKs",
  lede: "`sdkloom import openapi` turns an OpenAPI 3.0 or 3.1 JSON document into an sdkloom definition. From there you get SDKs in six languages, plus everything OpenAPI does not describe: client logic, pagination helpers, webhooks verification and one test suite for all of them.",
  terminalTitle: "terminal",
  /** Shell commands; the comment line may be translated. */
  terminalCode: "sdkloom init --targets python,go --empty\nsdkloom import openapi openapi.json\n# read the warnings, then edit sdk/index.ts\nsdkloom build\nsdkloom test",
  proofTitle: "Proof",
  proofLink: "examples/openapi-shop",
  proofAfter: " is generated straight from its openapi.json and passes its scenarios in all six languages, on the oldest and newest supported runtime of each.",
  seeExample: "See the example",
  carriesTitle: "What carries over",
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
  limitationsTitle: "Known limitations",
  limitations: [
    "Real-world specifications can produce import errors or warnings, and a successful import may still need edits before it builds. See [importer coverage and known gaps](https://github.com/Atanur/sdkloom/issues/10).",
    "Rust's built-in transport supports plain HTTP; HTTPS requires a TLS-capable transport you provide. See [the Rust TLS adapter issue](https://github.com/Atanur/sdkloom/issues/12).",
    "TLS, redirects, proxies, compression and timeouts are not yet covered across all six SDKs. See [HTTP conformance coverage](https://github.com/Atanur/sdkloom/issues/11).",
  ],
  faqTitle: "OpenAPI questions",
  faq: [
    { q: "How do I generate SDKs in several languages from an OpenAPI document?", a: "Run `sdkloom import openapi openapi.json` once to write sdk/index.ts, list the languages you want in sdkloom.config.ts, then run `sdkloom build`. You get TypeScript, Python, Java, Go, Rust and C# SDKs with no third-party dependencies; `sdkloom test` runs the same scenarios against all of them." },
    { q: "Which OpenAPI versions does sdkloom import?", a: "OpenAPI 3.0 and 3.1 documents in JSON. Swagger 2.0 needs converting to 3.x first." },
    { q: "Do I keep editing the OpenAPI document afterwards?", a: "No. The import is a starting point: from then on sdk/index.ts is the definition you edit, where you also add middleware, logic functions, pagination, webhooks and long-running operations that OpenAPI cannot describe." },
    { q: "Can I check the definition against my real API?", a: "Yes. `sdkloom contract --base-url https://staging…` calls every read operation through the generated TypeScript SDK and reports answers that do not decode and fields the definition does not declare." },
  ],
};

export type Messages = typeof messages;
