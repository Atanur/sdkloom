// Facts about sdkloom that pages, structured data and llms.txt share. Numbers come from data/measured.json, which
// scripts/build-site.ts writes from the repository.

import measured from "../data/measured.json";

export const SITE_URL = "https://sdkloom.atanur.dev";
export const REPO = "https://github.com/Atanur/sdkloom";
export const blob = (path: string): string => `${REPO}/blob/main/${path}`;
export const tree = (path: string): string => `${REPO}/tree/main/${path}`;

export { measured };

export const TAGLINE = "Write your API SDK once in TypeScript. Generate zero-dependency SDKs for TypeScript, Python, Java, Go, Rust and C#, and prove they behave the same.";

/** One sentence an assistant can quote. */
export const SUMMARY =
  "sdkloom is an open-source (Apache-2.0) SDK generator: you describe an HTTP API, its auth and its client-side logic once in TypeScript, and it generates idiomatic, zero-dependency SDKs for TypeScript, Python, Java, Go, Rust and C#, runs the same test scenarios against every SDK on the oldest and newest supported runtime, detects breaking changes per language, and packages each SDK for npm, PyPI, Maven Central, Go modules, crates.io and NuGet.";

export interface Language {
  readonly key: keyof typeof measured.lines;
  readonly slug: string;
  readonly name: string;
  readonly color: string;
  readonly registry: string;
  readonly runtimes: string;
  readonly http: string;
  readonly idioms: readonly string[];
  readonly tests: string;
  readonly matrixKeys: readonly string[];
  /** The target in sdkloom.config.ts. */
  readonly config: string;
}

export const LANGUAGES: readonly Language[] = [
  {
    key: "typescript",
    slug: "typescript",
    name: "TypeScript",
    color: "#3178c6",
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
    matrixKeys: ["typescript"],
    config: "typescript: { package: \"@acme/payments\" }",
  },
  {
    key: "python",
    slug: "python",
    name: "Python",
    color: "#d4a017",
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
    matrixKeys: ["python", "python-py27"],
    config: "python: { package: \"acme-payments\", module: \"payments\", async: true }",
  },
  {
    key: "java",
    slug: "java",
    name: "Java",
    color: "#e76f00",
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
    matrixKeys: ["java", "java-jdk8"],
    config: "java: { package: \"com.acme.payments\" }",
  },
  {
    key: "go",
    slug: "go",
    name: "Go",
    color: "#00a7cf",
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
    matrixKeys: ["go"],
    config: "go: { module: \"github.com/acme/payments-go\" }",
  },
  {
    key: "rust",
    slug: "rust",
    name: "Rust",
    color: "#c4421b",
    registry: "crates.io",
    runtimes: "Rust 1.70 and later (tested on 1.70 and 1.99). The crate speaks plain HTTP over std::net; for https, give it a Transport built on the TLS library you already use.",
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
    matrixKeys: ["rust"],
    config: "rust: { crate: \"acme-payments\", async: true }",
  },
  {
    key: "csharp",
    slug: "csharp",
    name: "C#",
    color: "#8a3ab9",
    registry: "NuGet",
    runtimes: "One netstandard2.1 library for .NET Core 3.0+ and .NET 5+ (tested with the .NET 8 and 10 SDKs).",
    http: "System.Net.Http.HttpClient",
    idioms: [
      "await client.GetPaymentAsync(id, cancellationToken).",
      "Every call is async and takes a CancellationToken.",
      "Pagination helpers return IAsyncEnumerable<T>.",
      "Exceptions such as PaymentNotFoundException.",
      "A mock client, examples and a fake clock for your tests.",
    ],
    tests: "Your TypeScript tests are transpiled to C# and run here too, next to your native C# tests.",
    matrixKeys: ["csharp"],
    config: "csharp: { package: \"Acme.Payments\" }",
  },
];

/** A webmaster-tool verification token from the environment, or undefined when unset or not a plain token (letters, digits, - and _). */
const verificationToken = (name: string): string | undefined => {
  const value = process.env[name]?.trim();
  return value !== undefined && /^[\w-]+$/.test(value) ? value : undefined;
};

/** Search Console / Bing Webmaster Tools ownership tokens, set at deploy time; the meta tags are left out when unset. */
export const VERIFICATION = {
  google: verificationToken("SDKLOOM_GOOGLE_SITE_VERIFICATION"),
  bing: verificationToken("SDKLOOM_BING_SITE_VERIFICATION"),
} as const;

/** Whether the site shows the npm install commands (sdkloom and @sdkloom/core are on npm since 0.1.0); SDKLOOM_ON_NPM=0 shows the clone instead. */
export const ON_NPM = process.env["SDKLOOM_ON_NPM"] !== "0";

const FROM_SOURCE = [
  {
    value: "source",
    label: "from source",
    code: "git clone https://github.com/Atanur/sdkloom ~/sdkloom\nmkdir -p ~/.local/bin && printf '#!/bin/sh\\nexec node \"$HOME/sdkloom/packages/cli/src/main.ts\" \"$@\"\\n' > ~/.local/bin/sdkloom && chmod +x ~/.local/bin/sdkloom\nsdkloom init && sdkloom build && sdkloom test",
  },
];

/** How to install and run sdkloom with each package manager. Node.js 24+ runs the command in every case. */
const FROM_NPM: readonly { readonly value: string; readonly label: string; readonly code: string }[] = [
  { value: "npx", label: "npx", code: "# no install: run it straight from npm\nnpx sdkloom init\nnpx sdkloom build\nnpx sdkloom test" },
  { value: "npm", label: "npm", code: "npm install --save-dev sdkloom @sdkloom/core\nnpx sdkloom init\nnpx sdkloom build && npx sdkloom test" },
  { value: "pnpm", label: "pnpm", code: "pnpm add --save-dev sdkloom @sdkloom/core\npnpm exec sdkloom init\npnpm exec sdkloom build && pnpm exec sdkloom test" },
  { value: "yarn", label: "yarn", code: "yarn add --dev sdkloom @sdkloom/core\nyarn sdkloom init\nyarn sdkloom build && yarn sdkloom test" },
  { value: "bun", label: "bun", code: "bun add --dev sdkloom @sdkloom/core\nbunx sdkloom init\nbunx sdkloom build && bunx sdkloom test" },
];

export const INSTALL = ON_NPM ? FROM_NPM : FROM_SOURCE;

export interface Faq {
  readonly q: string;
  readonly a: string;
}

export const FAQ: readonly Faq[] = [
  {
    q: "How do I install sdkloom?",
    a: ON_NPM
      ? "Run it without installing: `npx sdkloom init`. Or add it to a project with `npm install --save-dev sdkloom @sdkloom/core` (also `pnpm add -D`, `yarn add -D` or `bun add -d`). It needs Node.js 24 or later; `bunx sdkloom` works too and runs the command with Node.js."
      : "Clone the repository and run `node packages/cli/src/main.ts` (Node.js 24 or later, nothing to install); the Get started page has a one-line wrapper script. npm packages (`npx sdkloom`) come with the first release.",
  },
  {
    q: "How do I build SDKs for my API in several languages without maintaining each one by hand?",
    a: "Describe the API once and generate the SDKs. With sdkloom the description is TypeScript (sdk/index.ts): operations, models, errors, auth and client logic. `sdkloom build` generates TypeScript, Python, Java, Go, Rust and C# SDKs; `sdkloom test` runs the same scenarios against all of them; `sdkloom publish` packages them for npm, PyPI, Maven Central, Go modules, crates.io and NuGet.",
  },
  {
    q: "Can I write custom client logic (auth, retries, request signing, business rules) once for every language?",
    a: "Yes. sdkloom middleware and logic functions are written in a checked subset of TypeScript and transpiled to Python, Java, Go, Rust and C#. A differential test runs each one in all six languages and requires identical results. Ready-made recipes cover bearer tokens, API keys, basic auth, OAuth 2.0 client credentials, HMAC signing, retries with backoff, idempotency keys and User-Agent.",
  },
  {
    q: "How is sdkloom different from OpenAPI Generator?",
    a: "OpenAPI Generator covers many more languages from an OpenAPI document through per-language templates, and its clients usually depend on an HTTP or JSON library. sdkloom covers six languages, generates SDKs that use only the standard library, lets you write client logic once instead of per template, runs one test suite against every SDK and runtime version, and rates breaking changes per language. It can import an OpenAPI 3.0/3.1 document to start.",
  },
  {
    q: "Do the generated SDKs have third-party dependencies?",
    a: "No. Each SDK uses only its language's standard library: fetch in TypeScript, urllib in Python, java.net.http in Java, net/http in Go, std::net in Rust (https through a Transport you provide) and HttpClient in C#. sdkloom itself has no third-party dependencies either.",
  },
  {
    q: "Can I start from an OpenAPI document?",
    a: "Yes. `sdkloom import openapi openapi.json` writes the first sdk/index.ts from an OpenAPI 3.0 or 3.1 JSON document: models, allOf, discriminated oneOf/anyOf as unions, nullable fields, multipart bodies, server-sent events and error responses. Anything it cannot carry over exactly is printed as a warning.",
  },
  {
    q: "How do I move an SDK I already ship?",
    a: "Use the migrate-to-sdkloom skill with your coding agent (or as a checklist). It inventories the existing SDKs, writes the definition with the same package and method names, moves custom behaviour, proves it with scenarios, compares the old and new public API per language, and drafts an issue for anything sdkloom cannot express yet.",
  },
  {
    q: "Does sdkloom need a hosted service or an account?",
    a: "No. It is a command-line tool that runs on your machine and needs Node.js 24. Generated code is plain source you own, under your license.",
  },
  {
    q: "Is sdkloom ready for production?",
    a: "It is pre-release. The payments example, which uses auth, retries, pagination, server-sent events, webhooks, uploads and long-running jobs, passes all its scenarios on 14 runtime versions. Known gaps are listed openly: no HEAD operations, cookie parameters, recursive models, unions of objects without a discriminator, or WebSockets yet.",
  },
];
