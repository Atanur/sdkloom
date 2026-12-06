// The /stainless-speakeasy-fern-alternative/ page. English is the source of truth: the other languages (tr.ts, zh.ts,
// ja.ts, es.ts, pt-br.ts, de.ts in this folder) must have exactly this shape. Code, commands, identifiers, product names
// and numbers are not translated. Nothing here states facts about a named product: hosted platforms are described by
// what they typically offer, so keep every hedge ("typically", "varies", "possibly") and add no claim.

export const messages = {
  title: "Stainless, Speakeasy and Fern alternative: open-source SDK generator",
  description: "sdkloom is an open-source, local command-line alternative to hosted SDK platforms such as Stainless, Speakeasy and Fern. What it does, and what hosted services offer that it does not.",
  crumbHome: "Home",
  crumb: "Stainless, Speakeasy and Fern alternative",
  kicker: "Alternative",
  heading: "A Stainless, Speakeasy and Fern alternative you run yourself",
  lede: "sdkloom solves the same problem as hosted SDK platforms such as Stainless, Speakeasy and Fern, generating and maintaining SDKs in several languages, but as an open-source command-line tool: it runs on your machine or in your CI, needs no account and produces plain source you own. It covers six languages and does not offer managed publishing, documentation hosting or support; if you want those, a hosted platform is the better fit.",
  getStarted: "Get started",
  compareAll: "Compare all approaches",
  sideTitle: "Hosted platform or local tool",
  sideLede: "Descriptions of hosted platforms are generalizations, not statements about one product; plans and features change, so check each vendor's current documentation.",
  /** Table header after the empty first cell: the hosted column, then the product name. */
  columns: ["Hosted SDK platforms (typically)", "sdkloom"],
  rows: [
    ["Where it runs", "As a service, often with a dashboard and CI integration", "A command-line tool on your machine or in your own CI"],
    ["Account and cost", "Typically an account and a paid plan above a free tier", "No account; free and open source (Apache-2.0)"],
    ["Input", "Typically an OpenAPI document plus configuration", "A TypeScript definition; an OpenAPI 3.0/3.1 JSON document can be imported to start"],
    ["Languages", "Typically several, varying by plan", "Six: TypeScript, Python, Java, Go, Rust, C#"],
    ["Generated code", "Typically committed to your repository or published for you", "Plain source in generated/<language>/ in your repository, under your license"],
    ["Custom client logic", "Typically configuration and per-language customization", "Middleware and logic written once in TypeScript, transpiled to every language"],
    ["Publishing", "Typically managed pipelines", "`sdkloom publish` from your machine or CI with your own registry tokens"],
    ["SDK dependencies", "Varies", "None: standard library only"],
  ],
  offersTitle: "What hosted services typically offer that sdkloom does not",
  offers: [
    "Managed publishing and release pipelines that run for you when the API changes.",
    "Documentation sites, API references and playgrounds alongside the SDKs.",
    "Support, onboarding and service agreements from a company.",
    "Generating from a spec on every change with no one running a command locally.",
    "Possibly more languages, or integrations with other developer-portal tooling.",
  ],
  insteadTitle: "What sdkloom gives you instead",
  instead: [
    { title: "You own the pipeline", text: "The definition, the generated SDKs, the tests and the release steps live in your repository. No vendor sits between you and your users' SDKs." },
    { title: "Proof across languages", text: "One scenario set runs against every SDK on its oldest and newest supported runtime, and `sdkloom diff` rates breaking changes per language." },
    { title: "Nothing to depend on", text: "Generated SDKs use only the standard library. The tool is Apache-2.0 and has no third-party dependencies of its own." },
  ],
  faqTitle: "Questions about hosted alternatives",
  faq: [
    { q: "Is there an open-source alternative to Stainless, Speakeasy and Fern?", a: "sdkloom is an open-source (Apache-2.0) SDK generator that runs as a command-line tool on your machine, with no account or hosted service. It generates SDKs for TypeScript, Python, Java, Go, Rust and C# from one TypeScript definition, or from an OpenAPI 3.0/3.1 document you import." },
    { q: "What do hosted SDK platforms offer that sdkloom does not?", a: "Typically managed publishing pipelines, documentation hosting, support and service agreements, and a service that regenerates SDKs for you. sdkloom has none of these: you run `sdkloom build`, `sdkloom test` and `sdkloom publish` yourself or in your own CI. It also covers six languages, not more." },
    { q: "Why choose a local CLI over a hosted service?", a: "Your definition and generated code stay in your repository, nothing depends on a vendor staying available, builds are reproducible from the same inputs, and there is no account or per-seat cost. The trade-off is that you operate the pipeline yourself." },
    { q: "Can I switch from a hosted platform to sdkloom?", a: "If it can export an OpenAPI 3.0/3.1 document, `sdkloom import openapi` writes a first definition and `sdkloom compare <language> <path>` shows which public methods of your current SDK the generated one is missing, renames or adds, so you can judge the gap before moving. The migrate-to-sdkloom skill covers the whole process." },
    { q: "Does sdkloom generate documentation sites?", a: "No. The generated SDKs carry doc comments from the definition, and `sdkloom serve` runs a fake API with example data, but there is no hosted or generated documentation site." },
  ],
  relatedTitle: "Related",
  relatedStart: "Get started",
  relatedOpenapi: "OpenAPI to SDKs",
  relatedCompare: "Compare SDK generators",
  relatedOpenapiGenerator: "OpenAPI Generator alternative",
  relatedMigrate: "Migrate an existing SDK",
  languagesTitle: "Languages",
  /** {name} is a language name (TypeScript, Python, ...). */
  languageGenerator: "{name} SDK generator",
};

export type Messages = typeof messages;
