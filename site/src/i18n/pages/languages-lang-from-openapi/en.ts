// The /languages/<lang>/from-openapi/ pages ("Generate a <language> SDK from OpenAPI"), one per language. English is the
// source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts, pt-br.ts, de.ts in this folder) must have exactly
// this shape. {name}, {slug}, {key}, {http}, {registry}, {runtimes} and {n} are filled by the page; `code` spans become
// <code>. Code, commands, identifiers and numbers are not translated. `languages` holds the prose of each language
// (keyed by slug) that sdkloom's language list (lib/site.ts) also has in English.

export const messages = {
  title: "Generate a {name} SDK from OpenAPI",
  description: "Generate a zero-dependency {name} SDK from an OpenAPI 3.0 or 3.1 document with sdkloom: commands, generated code, supported versions and publishing to {registry}.",
  crumbHome: "Home",
  crumbLanguages: "Languages",
  crumb: "From OpenAPI",
  breadcrumbLabel: "Breadcrumb",
  heading: "Generate a {name} SDK from OpenAPI",
  lede: "Import your OpenAPI 3.0 or 3.1 JSON document with `sdkloom import openapi`, add `{slug}` as a target and run `sdkloom build`: you get an idiomatic {name} SDK that uses only the standard library ({http}). {runtimes}",
  httpBadge: "HTTP: {http}",
  zeroDependencies: "0 dependencies",
  carriesButton: "What the import carries over",
  generatorButton: "{name} SDK generator",
  stepsTitle: "From openapi.json to a {name} SDK",
  stepLabel: "Step {n}",
  terminalTitle: "terminal",
  steps: [
    { title: "Create a project with the {name} target", text: "`--empty` skips the sample scenario and test. Then edit the placeholder package name in sdkloom.config.ts." },
    { title: "Import your OpenAPI document", text: "OpenAPI 3.0 or 3.1 in JSON. It replaces the sample definition `init` wrote (never one you edited). Read the warnings it prints." },
    { title: "Build the {name} SDK", text: "The SDK is written to generated/{key}/ and uses only the {name} standard library; HTTP goes through {http}." },
    { title: "Test and package", text: "Scenarios run on every tested {name} version. The dry run builds the {registry} package with an SBOM." },
  ],
  outputKicker: "Real output",
  outputLede: "The getPayment method of the payments example, as sdkloom wrote it. Models, errors and pagination from your OpenAPI document come out in the same style.",
  outputTitle: "What the {name} SDK looks like",
  idiomsTitle: "Idiomatic {name}",
  faqTitle: "{name} SDK from OpenAPI: questions",
  faq: [
    { q: "How do I generate a {name} SDK from OpenAPI?", a: "Run `sdkloom init --targets {slug} --empty`, delete the sample sdk/index.ts, run `sdkloom import openapi openapi.json`, then `sdkloom build`. The {name} SDK is written to generated/{key}/." },
    { q: "Which {name} versions does the generated SDK support?", a: "{runtimes}" },
    { q: "Does the {name} SDK from OpenAPI have dependencies?", a: "No. It uses only the {name} standard library; HTTP goes through {http}." },
    { q: "Can I customize the {name} SDK that the import creates?", a: "Yes, in the definition, not in generated code: add middleware for auth, retries and signing, pagination, webhooks and logic functions to sdk/index.ts. They are written once in TypeScript and transpiled to {name}. Which parts of OpenAPI the import does not carry over is listed on the OpenAPI page." },
    { q: "How do I publish the {name} SDK?", a: "`sdkloom publish --dry-run` builds the package for {registry} with a CycloneDX SBOM; `sdkloom publish --yes` uploads it." },
  ],
  relatedTitle: "Related",
  /** In order: generate-sdk-from-openapi, openapi, start, compare, openapi-generator-alternative. */
  relatedLabels: [
    "Generate an SDK from OpenAPI",
    "OpenAPI to SDKs",
    "Get started",
    "Compare SDK generators",
    "OpenAPI Generator alternative",
  ],
  otherLanguagesTitle: "Other languages",
  otherLanguage: "{name} from OpenAPI",
  languages: {
    typescript: {
      registry: "npm",
      runtimes: "Node.js 18 and later (tested on 18 and 24). Only web-standard APIs, so the same package runs on Deno, Bun, browsers and edge workers.",
      idioms: [
        "One argument object per call: client.getPayment({ id }).",
        "async/await; listPaymentsAll() is an async iterator for for await.",
        "Cancellation with AbortSignal, per-call timeout, headers and base URL.",
        "Typed errors such as PaymentNotFoundError with status, body and retryable.",
        "mockClient(), examples and a fake clock for your tests.",
      ],
    },
    python: {
      registry: "PyPI (wheel)",
      runtimes: "Python 3.8 and later (tested on 3.8 and 3.15), plus an opt-in package for Python 2.7 with the same API.",
      idioms: [
        "snake_case methods: client.get_payment(id).",
        "Path parameters and the body are positional; everything else is keyword-only.",
        "Pagination helpers are generators; streamed events are iterators.",
        "Opt in with async: true for AsyncPaymentsClient: await client.get_payment(id), async for pagination and events (blocking calls run on asyncio's executor).",
        "Exceptions such as PaymentNotFoundError; type hints throughout.",
        "mock_client(), examples and a fake clock for your tests.",
      ],
    },
    java: {
      registry: "Maven Central",
      runtimes: "Java 11 and later with java.net.http (tested on 11 and 21), plus an opt-in Java 8 package that uses HttpURLConnection.",
      idioms: [
        "client.getPayment(id); optional parameters through GetPaymentParams.builder().",
        "Optional<T> accessors for optional fields; immutable models with builders.",
        "Pagination helpers return Iterable; server-sent events an EventStream.",
        "Exceptions such as PaymentNotFoundException.",
        "A typed mock, examples and a fake clock for your tests.",
      ],
    },
    go: {
      registry: "Go modules (tag the release)",
      runtimes: "Go 1.18 and later (tested on 1.18 and 1.26).",
      idioms: [
        "client.GetPayment(ctx, id) returns (Payment, error); context.Context first.",
        "Typed errors you can match with errors.As.",
        "Pagination with a Pager; streams with Next, Event and Err.",
        "Functional call options for timeouts and headers.",
        "A mock package, examples and a fake clock for your tests.",
      ],
    },
    rust: {
      registry: "crates.io",
      runtimes: "Rust 1.70 and later (tested on 1.70 and 1.99). The crate speaks plain HTTP over std::net; for https, run `sdkloom adapter rust ureq` (or `reqwest`) to write a TLS Transport into your project, or give it one built on the TLS library you already use; the adapter is a dependency of your application, not of the SDK.",
      idioms: [
        "client.get_payment(\"pay_1\") returns Result<Payment, Error>.",
        "Borrowed &str parameters, owned models.",
        "Pagination helpers return an Iterator of Result.",
        "Opt in with async: true for AsyncClient: futures any executor can await (each call runs on a std::thread; std has no async I/O).",
        "Errors carry status, body and the declared error name.",
        "A mock client, examples and a fake clock for your tests.",
      ],
    },
    csharp: {
      registry: "NuGet",
      runtimes: "One netstandard2.1 library for .NET 8+ (tested with the .NET 8 and 10 SDKs).",
      idioms: [
        "await client.GetPaymentAsync(id, cancellationToken).",
        "Every call is async and takes a CancellationToken.",
        "Pagination helpers return IAsyncEnumerable<T>.",
        "Exceptions such as PaymentNotFoundException.",
        "A mock client, examples and a fake clock for your tests.",
      ],
    },
  },
};

export type Messages = typeof messages;
