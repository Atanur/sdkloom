// The /compare/ page. English is the source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts, pt-br.ts,
// de.ts in this folder) must have exactly this shape. Product names, code and identifiers are not translated.
// The table makes general statements about kinds of tools; keep every hedge ("typically", "varies") when translating.

export const messages = {
  title: "Compare SDK generators: sdkloom, OpenAPI Generator, Kiota and hosted services",
  description: "How sdkloom compares with hand-written SDKs, open-source OpenAPI generators and commercial SDK services: client logic, tests across languages, dependencies, breaking changes and cost.",
  crumbHome: "Home",
  crumb: "Compare",
  kicker: "Compare",
  heading: "Choosing an SDK generator",
  lede: "Every approach turns an API description into SDKs. They differ in what happens around the calls: custom logic, tests, dependencies and versioning. Where sdkloom is not the right fit, this page says so.",
  /** Kept to what is generally true of each kind of tool; details change, so the page says "typically". The last column is sdkloom. */
  columns: ["Hand-written SDKs", "OpenAPI Generator, Kiota and other open-source spec generators", "Commercial SDK services", "sdkloom"],
  rows: [
    ["Input", "None; code per language", "An OpenAPI document", "An OpenAPI document (some also their own format)", "A TypeScript definition; OpenAPI 3.x can be imported"],
    ["Languages", "Whatever you staff", "Many (dozens for OpenAPI Generator)", "Several, per plan", "Six: TypeScript, Python, Java, Go, Rust, C#"],
    ["Client logic (auth, retries, signing, rules)", "Written per language", "Typically per language, in templates or hand edits", "Typically configuration plus per-language custom code", "Written once in TypeScript, transpiled, checked for identical results"],
    ["Tests", "One suite per language", "Typically per language", "Varies", "One scenario set run against every SDK and runtime version"],
    ["SDK runtime dependencies", "Your choice", "Typically an HTTP or JSON library, or a runtime package", "Varies", "Standard library only"],
    ["Breaking-change check", "Review by eye", "Typically on the spec, if at all", "Varies", "Per language; picks the version"],
    ["Async clients", "Per language, usually a second library", "Varies by template", "Varies", "Opt-in for Python (asyncio) and Rust (any executor), standard library only: calls run on threads"],
    ["Old runtimes", "If someone remembers", "Varies by template", "Varies", "Oldest and newest tested; opt-in Python 2.7 and Java 8 packages"],
    ["Where it runs, cost", "Your team", "Locally; free", "Hosted service; paid", "Locally; free (Apache-2.0)"],
  ],
  fitTitle: "Pick sdkloom when…",
  goodTitle: "Good fit",
  good: [
    "You ship (or plan) SDKs in two or more of the six languages.",
    "Your SDKs carry real logic: auth flows, request signing, retries, fees, validation.",
    "Your users run old runtimes, and you cannot break them.",
    "You want plain source code with no runtime dependencies and no hosted service.",
  ],
  elsewhereTitle: "Look elsewhere",
  elsewhere: [
    "You need a language outside TypeScript, Python, Java, Go, Rust and C#.",
    "Your API relies on WebSockets, cookies or recursive models today.",
    "You want a hosted platform with managed docs and publishing.",
  ],
  faqTitle: "Questions",
  faq: [
    { q: "When should I use sdkloom instead of OpenAPI Generator?", a: "When you ship SDKs in several of TypeScript, Python, Java, Go, Rust and C# and want custom client logic written once, SDKs without third-party dependencies, one test suite run against every SDK and runtime, and breaking changes rated per language. If you need a language sdkloom does not generate, OpenAPI Generator covers far more languages." },
    { q: "Is sdkloom an alternative to Stainless, Speakeasy or Fern?", a: "It solves the same problem, generating and maintaining multi-language SDKs, as an open-source command-line tool that runs on your machine with no account or hosted service. Hosted platforms offer things sdkloom does not, such as managed publishing pipelines and documentation hosting." },
    { q: "What does sdkloom not do yet?", a: "No HEAD operations, cookie parameters, recursive models, unions of objects without a discriminator, non-blocking I/O in the opt-in async Python and Rust clients (they run blocking calls on threads), or WebSockets." },
  ],
};

export type Messages = typeof messages;
