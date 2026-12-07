// The /languages/<language>/ pages (typescript, python, java, go, rust, csharp): one folder for all six. English is the
// source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts, pt-br.ts, de.ts in this folder) must have exactly
// this shape. Code, commands, identifiers, library names and numbers are not translated.
// `languages` repeats the prose of src/lib/site.ts LANGUAGES: the component fails the English build when they differ.
// Placeholders: {name} the language, {key} its folder in generated/, {registry}, {http}, {runtimes}, {config} the target line.

export const messages = {
  title: "{name} SDK generator",
  description: "Generate an idiomatic, zero-dependency {name} SDK for your HTTP API from a TypeScript definition or an OpenAPI document. {runtimes}",
  crumbHome: "Home",
  crumb: "Languages",
  breadcrumbLabel: "Breadcrumb",
  heading: "{name} SDK generator",
  /** {others} is the other five languages joined with the list separator. */
  intro: "sdkloom generates an idiomatic {name} SDK for your HTTP API from one TypeScript definition, alongside SDKs for {others}. The {name} SDK uses only the standard library and is tested with the same scenarios as the others.",
  listSeparator: ", ",
  httpBadge: "HTTP: {http}",
  zeroDependencies: "0 dependencies",
  howItWorks: "How sdkloom works",
  fromOpenapi: "From OpenAPI",
  github: "GitHub",
  codeKicker: "Real output",
  codeTitle: "Generated {name} code",
  codeLede: "The getPayment method from the payments example, exactly as sdkloom wrote it. Docs come from the definition; errors are typed.",
  givesTitle: "What the {name} SDK gives your users",
  idiomaticTitle: "Idiomatic {name}",
  runtimesTitle: "Runtimes and tests",
  compatibilityLink: "All supported versions, variants and known gaps",
  /** {count} is "{passed} of {total}" (passedOf), shown in bold; {columns} the tested runtimes. */
  passedLine: "In the payments example: {count} scenario checks passed on {columns}.",
  passedOf: "{passed} of {total}",
  addTitle: "Add the target",
  addLede: "One line in sdkloom.config.ts. The same definition keeps generating the other languages you list.",
  /** Shell commands; the comments may be translated. */
  terminalCode: "sdkloom build          # generated/{key}/\nsdkloom test           # scenarios on every tested {name} version\nsdkloom publish --dry-run   # {registry} package + SBOM in dist/",
  faqTitle: "{name} SDK questions",
  otherLanguages: "Other languages",
  otherLink: "{name} SDK generator",
  faq: [
    { q: "How do I generate a {name} SDK for my API?", a: "Describe the API in sdk/index.ts with @sdkloom/core (or run `sdkloom import openapi openapi.json` to start from an OpenAPI 3.0/3.1 document), add `{config}` to the targets in sdkloom.config.ts, and run `sdkloom build`. The {name} SDK is written to generated/{key}/ and `sdkloom test` checks it against your scenarios." },
    { q: "Does the generated {name} SDK have dependencies?", a: "No. It uses only the {name} standard library; HTTP goes through {http}." },
    { q: "Which {name} versions does the SDK support?", a: "{runtimes}" },
    { q: "Can I add custom logic to the {name} SDK?", a: "Yes, without editing generated code. Middleware (auth, retries, signing) and logic functions are written once in TypeScript and transpiled to {name}; for behaviour that only one language can express, a native file in custom/{key}/ replaces the transpiled middleware." },
    { q: "How is the {name} SDK published?", a: "`sdkloom publish --dry-run` builds the package for {registry} with a CycloneDX SBOM; `sdkloom publish --yes` uploads it." },
  ],
  languages: {
    typescript: {
      registry: "npm",
      runtimes: "Node.js 18 and later (tested on 18 and 24). Only web-standard APIs, so the same package runs on Deno, Bun, browsers and edge workers.",
      http: "fetch",
      idioms: [
        "One argument object per call: client.getPayment({ id }).",
        "async/await; listPaymentsAll() is an async iterator for for await.",
        "Cancellation with AbortSignal, per-call timeout, headers and base URL.",
        "Typed errors such as PaymentNotFoundError with status, body and retryable.",
        "mockClient(), examples and a fake clock for your tests.",
      ],
      tests: "Your tests run as written.",
    },
    python: {
      registry: "PyPI (wheel)",
      runtimes: "Python 3.8 and later (tested on 3.8 and 3.15), plus an opt-in package for Python 2.7 with the same API.",
      http: "urllib.request",
      idioms: [
        "snake_case methods: client.get_payment(id).",
        "Path parameters and the body are positional; everything else is keyword-only.",
        "Pagination helpers are generators; streamed events are iterators.",
        "Opt in with async: true for AsyncPaymentsClient: await client.get_payment(id), async for pagination and events (blocking calls run on asyncio's executor).",
        "Exceptions such as PaymentNotFoundError; type hints throughout.",
        "mock_client(), examples and a fake clock for your tests.",
      ],
      tests: "Your TypeScript tests are transpiled to unittest and run here too.",
    },
    java: {
      registry: "Maven Central",
      runtimes: "Java 11 and later with java.net.http (tested on 11 and 21), plus an opt-in Java 8 package that uses HttpURLConnection.",
      http: "java.net.http.HttpClient",
      idioms: [
        "client.getPayment(id); optional parameters through GetPaymentParams.builder().",
        "Optional<T> accessors for optional fields; immutable models with builders.",
        "Pagination helpers return Iterable; server-sent events an EventStream.",
        "Exceptions such as PaymentNotFoundException.",
        "A typed mock, examples and a fake clock for your tests.",
      ],
      tests: "Your TypeScript tests are transpiled to Java and run here too.",
    },
    go: {
      registry: "Go modules (tag the release)",
      runtimes: "Go 1.18 and later (tested on 1.18 and 1.26).",
      http: "net/http",
      idioms: [
        "client.GetPayment(ctx, id) returns (Payment, error); context.Context first.",
        "Typed errors you can match with errors.As.",
        "Pagination with a Pager; streams with Next, Event and Err.",
        "Functional call options for timeouts and headers.",
        "A mock package, examples and a fake clock for your tests.",
      ],
      tests: "Your TypeScript tests are transpiled to Go (go test) and run here too, next to your native Go tests.",
    },
    rust: {
      registry: "crates.io",
      runtimes: "Rust 1.70 and later (tested on 1.70 and 1.99). The crate speaks plain HTTP over std::net; for https, run `sdkloom adapter rust ureq` (or `reqwest`) to write a TLS Transport into your project, or give it one built on the TLS library you already use; the adapter is a dependency of your application, not of the SDK.",
      http: "std::net (pluggable Transport)",
      idioms: [
        "client.get_payment(\"pay_1\") returns Result<Payment, Error>.",
        "Borrowed &str parameters, owned models.",
        "Pagination helpers return an Iterator of Result.",
        "Opt in with async: true for AsyncClient: futures any executor can await (each call runs on a std::thread; std has no async I/O).",
        "Errors carry status, body and the declared error name.",
        "A mock client, examples and a fake clock for your tests.",
      ],
      tests: "Your TypeScript tests are transpiled to Rust (cargo test) and run here too, next to your native Rust tests.",
    },
    csharp: {
      registry: "NuGet",
      runtimes: "One netstandard2.1 library for .NET 8+ (tested with the .NET 8 and 10 SDKs).",
      http: "System.Net.Http.HttpClient",
      idioms: [
        "await client.GetPaymentAsync(id, cancellationToken).",
        "Every call is async and takes a CancellationToken.",
        "Pagination helpers return IAsyncEnumerable<T>.",
        "Exceptions such as PaymentNotFoundException.",
        "A mock client, examples and a fake clock for your tests.",
      ],
      tests: "Your TypeScript tests are transpiled to C# and run here too, next to your native C# tests.",
    },
  },
};

export type Messages = typeof messages;
