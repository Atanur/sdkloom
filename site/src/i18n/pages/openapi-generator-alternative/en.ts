// The /openapi-generator-alternative/ page. English is the source of truth: the other languages (tr.ts, zh.ts, ja.ts,
// es.ts, pt-br.ts, de.ts in this folder) must have exactly this shape. Code, commands, identifiers, product names and
// numbers are not translated. Statements about OpenAPI Generator are kept to what is generally true of it: keep every hedge.

export const messages = {
  title: "OpenAPI Generator alternative for multi-language SDKs",
  description: "sdkloom as an OpenAPI Generator alternative: client logic written once, one test suite across six languages, zero-dependency SDKs and per-language breaking changes. Where OpenAPI Generator is the better choice.",
  crumbHome: "Home",
  crumb: "OpenAPI Generator alternative",
  kicker: "Alternative",
  heading: "An OpenAPI Generator alternative for six languages",
  lede: "sdkloom is an open-source alternative to OpenAPI Generator for teams that ship SDKs in TypeScript, Python, Java, Go, Rust and C#. It lets you write client logic once, runs one test suite against every SDK and runtime, generates SDKs with no third-party dependencies and rates breaking changes per language. OpenAPI Generator supports far more languages and is more mature; pick it when you need a language sdkloom lacks.",
  getStarted: "Get started",
  generateFromOpenapi: "Generate an SDK from OpenAPI",
  compareAll: "Compare all approaches",
  sideTitle: "Side by side",
  sideLede: "Kept to what is generally true of each tool. Details change between versions and templates, so check the current documentation of both.",
  /** Table header after the empty first cell: the two product names. */
  columns: ["OpenAPI Generator", "sdkloom"],
  rows: [
    ["Input", "An OpenAPI document (JSON or YAML)", "A TypeScript definition; an OpenAPI 3.0/3.1 JSON document can be imported once to start it"],
    ["Languages", "Many more: dozens of client generators", "Six: TypeScript, Python, Java, Go, Rust, C#"],
    ["Custom client logic (auth, retries, signing, rules)", "Typically per language: template changes or hand edits to generated code", "Written once in a checked TypeScript subset and transpiled to every language"],
    ["Tests", "Typically written per language", "One scenario set and your TypeScript tests run against every SDK on the oldest and newest supported runtime"],
    ["Dependencies of the generated SDK", "Typically an HTTP or JSON library per language", "None: each SDK uses only its language's standard library"],
    ["Breaking-change detection", "Typically on the spec, if at all", "`sdkloom diff` rates every change per language and picks the version bump"],
    ["Older runtimes", "Depends on the generator and template", "Oldest and newest tested; opt-in Python 2.7 and Java 8 packages"],
    ["Maturity", "A long-established project with a large community", "Pre-release ({version})"],
  ],
  differsTitle: "Where sdkloom differs",
  differs: [
    { title: "Custom logic once", text: "Auth flows, request signing, retries and business rules are middleware and logic functions written in TypeScript. A differential test runs each one in all six languages and requires identical results." },
    { title: "Tests across languages", text: "Scenarios and your TypeScript tests run against every generated SDK on its oldest and newest supported runtime, with a result matrix per language and version." },
    { title: "Zero dependencies", text: "Generated SDKs use only the standard library: fetch, urllib, java.net.http, net/http, std::net and HttpClient. Your users inherit no transitive dependencies." },
    { title: "Breaking changes per language", text: "Reordering path parameters breaks Python and Java but not TypeScript. `sdkloom diff` reports each change per language and the release bump each language needs." },
  ],
  betterTitle: "Where OpenAPI Generator is the better choice",
  better: [
    "You need a language or framework sdkloom does not generate. OpenAPI Generator covers far more.",
    "You want server stubs or documentation generated from the same OpenAPI document, not only client SDKs.",
    "Your OpenAPI document is YAML, or uses features sdkloom's import does not carry over yet: recursive schemas, cookie parameters, HEAD operations.",
    "You depend on a mature, widely used project with a large community and many templates.",
  ],
  tryTitle: "Try it on your own OpenAPI document",
  stepLabel: "Step",
  terminalTitle: "terminal",
  outputTitle: "example output",
  steps: [
    { title: "Start from your OpenAPI document", text: "Create a project with the languages you ship, then import the document. The import replaces the sample definition `init` wrote, and never a definition you edited." },
    { title: "Read the warnings", text: "Anything the import cannot carry over exactly is printed: recursive schemas, cookie parameters, HEAD operations and a few unions." },
    { title: "Build and test every language", text: "`build` writes generated/<language>/ and `test` runs the scenarios on each tested runtime version." },
    { title: "Compare with the SDK you ship today", text: "Point `compare` at your current SDK to see which public methods are missing, renamed or new." },
  ],
  faqTitle: "OpenAPI Generator alternative: questions",
  faq: [
    { q: "What is a good alternative to OpenAPI Generator for multi-language SDKs?", a: "sdkloom, if you ship SDKs in several of TypeScript, Python, Java, Go, Rust and C#. You describe the API, its auth and its client logic once in TypeScript (or import an OpenAPI 3.0/3.1 document), and it generates zero-dependency SDKs, runs the same tests against all of them and rates breaking changes per language. If you need other languages, OpenAPI Generator is the better fit." },
    { q: "Can I migrate from OpenAPI Generator to sdkloom?", a: "You can try it without changing anything: `sdkloom import openapi openapi.json` writes a first definition from the same document, and `sdkloom compare <language> <path>` lists the public methods of your existing SDK that the generated one is missing, renames or adds. The migrate-to-sdkloom skill walks through the whole move." },
    { q: "Does sdkloom read YAML OpenAPI documents?", a: "Not yet. The importer reads JSON, so convert YAML to JSON first. Swagger 2.0 needs converting to OpenAPI 3.x as well." },
    { q: "Do I keep the OpenAPI document?", a: "You can, for documentation and for other tools. The import is a starting point: afterwards sdk/index.ts is the definition you edit, and it can describe things OpenAPI cannot, such as middleware, logic functions, pagination helpers, webhook verification and long-running operations." },
    { q: "Is sdkloom production-ready?", a: "It is pre-release. It is tested on its own examples across all six languages and {runtimes} runtime versions, and its known gaps are listed openly, but OpenAPI Generator has far more years in production." },
  ],
  generateIn: "Generate an SDK in",
  /** {name} is a language name (TypeScript, Python, ...). */
  fromOpenapi: "{name} from OpenAPI",
  relatedTitle: "Related",
  relatedStart: "Get started",
  relatedOpenapi: "OpenAPI to SDKs",
  relatedCompare: "Compare SDK generators",
  relatedHosted: "Stainless, Speakeasy and Fern alternative",
};

export type Messages = typeof messages;
