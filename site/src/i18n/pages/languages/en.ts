// The /languages/ page. English is the source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts, pt-br.ts,
// de.ts in this folder) must have exactly this shape. Code, commands, identifiers and numbers are not translated.
// `items` repeats the registry and runtimes of src/lib/site.ts LANGUAGES: the component fails the English build when they differ.

export const messages = {
  title: "SDK generator for TypeScript, Python, Java, Go, Rust and C#",
  description: "Generate idiomatic, zero-dependency SDKs for your HTTP API in TypeScript, Python, Java, Go, Rust and C# from one TypeScript definition or an OpenAPI document.",
  crumbHome: "Home",
  crumb: "Languages",
  kicker: "Languages",
  heading: "Six languages from one definition",
  /** {scenarios} is the number of scenarios every SDK passes. */
  lede: "Every SDK is generated from the same definition, uses only its language's standard library, and passes the same {scenarios} scenarios on its oldest and newest supported runtime.",
  /** {name} is the language's name. */
  cardTitle: "{name} SDK generator",
  /** {lines} is the number of generated lines, {registry} where the package is published. */
  cardLines: "{lines} lines generated for the payments example · {registry}",
  items: {
    typescript: { registry: "npm", runtimes: "Node.js 18 and later (tested on 18 and 24). Only web-standard APIs, so the same package runs on Deno, Bun, browsers and edge workers." },
    python: { registry: "PyPI (wheel)", runtimes: "Python 3.8 and later (tested on 3.8 and 3.15), plus an opt-in package for Python 2.7 with the same API." },
    java: { registry: "Maven Central", runtimes: "Java 11 and later with java.net.http (tested on 11 and 21), plus an opt-in Java 8 package that uses HttpURLConnection." },
    go: { registry: "Go modules (tag the release)", runtimes: "Go 1.18 and later (tested on 1.18 and 1.26)." },
    rust: { registry: "crates.io", runtimes: "Rust 1.70 and later (tested on 1.70 and 1.99). The crate speaks plain HTTP over std::net; for https, run `sdkloom adapter rust ureq` (or `reqwest`) to write a TLS Transport into your project, or give it one built on the TLS library you already use; the adapter is a dependency of your application, not of the SDK." },
    csharp: { registry: "NuGet", runtimes: "One netstandard2.1 library for .NET 8+ (tested with the .NET 8 and 10 SDKs)." },
  },
};

export type Messages = typeof messages;
