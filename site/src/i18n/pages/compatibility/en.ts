// The /compatibility/ page. English is the source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts, pt-br.ts,
// de.ts in this folder) must have exactly this shape. Code, commands, identifiers, numbers and product names are not translated.
// Versions, ranges, tested versions, matrix columns and counts come from data/measured.json and are filled into the
// {placeholders}; `notAvailableYet` is a hand translation of measured.notAvailableYet (the component fails the build when
// the number of items differs). The end-of-life notes come from the language kits' versions.json and stay English.

export const messages = {
  title: "Compatibility: supported runtime versions of generated SDKs",
  description: "Which TypeScript, Python, Java, Go, Rust and C# versions sdkloom's generated SDKs support and are tested on, HTTP stacks, opt-in Python 2.7 and Java 8 packages, async clients, end-of-life policy and known gaps.",
  crumbHome: "Home",
  crumb: "Compatibility",
  kicker: "Compatibility",
  heading: "Supported runtimes, per language",
  /** {typescript}, {python}, {java}, {go} and {rust} are the minimum versions from the data, e.g. "3.8+". */
  lede: "The sdkloom command needs Node.js 24 or later. The SDKs it generates need only their own language: TypeScript on Node.js {typescript}, Python {python}, Java {java}, Go {go}, Rust {rust} and .NET 8+. Every SDK is tested on the oldest and newest version it supports; a version that is no longer tested is not advertised as supported.",
  tableColumns: ["Language", "Supported", "Tested on (oldest, newest)", "HTTP stack", "Opt-in variants", "Async"],
  /** {subject} is the runtime name (Node.js, Python, ...), {oldest} and {newest} versions from the data. */
  testedCell: "{subject} {oldest} and {newest}",
  noVariants: "None",
  /** One variant: {name} in code, {range} and {tested} from the data. Variants are joined with variantSeparator. */
  variant: "`{name}`: {range}, tested on {tested}",
  variantSeparator: "; ",
  asyncPython: "Opt-in (`async: true`): `Async<Name>Client`, asyncio",
  asyncRust: "Opt-in (`async: true`): `AsyncClient`, futures for any executor",
  noAsync: "No separate async client",
  /** {date}, {checks} and {runtimes} come from the data; {matrix} and {languagePage} are links (texts below). */
  measured: "Measured on {date} with the payments example: {checks} scenario checks passed on {runtimes} runtime versions and through the opt-in async clients. See the {matrix} and each {languagePage}.",
  matrixLink: "full matrix",
  languagePageLink: "language page",
  matrixTitle: "Test matrix columns",
  matrixLede: "The runtime versions behind the numbers above, as the saved `sdkloom test --container` run lists them. The opt-in async clients (`+async`) run the same versions.",
  eolTitle: "End-of-life policy",
  eolLede: "sdkloom does not drop a version because the vendor stopped supporting it: your users may still run it. `sdkloom doctor` warns instead, and older versions can be shipped as separate opt-in packages. What the kits record, with sources:",
  gapsTitle: "Not supported yet",
  gapsLede: "From the migration feature map. Anything on this list is reported as a gap rather than silently approximated.",
  /** The hand translation of measured.notAvailableYet, in the same order; the build fails when the count differs. */
  notAvailableYet: [
    "HEAD and OPTIONS operations, cookie parameters.",
    "Recursive models (a model containing itself).",
    "Unions without a discriminator field whose variants share a JSON kind (two objects told apart by their fields): `t.oneOf` only tells string, number, bool, list and object apart.",
    "Request bodies other than JSON, bytes, streams and multipart (form-urlencoded and XML go through `t.bytes()`).",
    "Extra methods on generated models.",
    "Non-blocking I/O in the Python and Rust async clients (they run the blocking client on threads; a library that needs one connection per task rather than one thread per call needs its own transport).",
    "WebSockets.",
  ],
  /** {version} comes from the data; {security}, {readme} and {repository} are links (texts below). */
  preRelease: "sdkloom is pre-release ({version}); only the latest version receives fixes, as the {security} says. More detail is in the {readme} and the {repository}.",
  securityLink: "security policy",
  readmeLink: "README",
  repositoryLink: "repository",
  faqTitle: "Compatibility questions",
  /** {ranges} in the first answer is built from the data, e.g. "Node.js ≥ 18; Python ≥ 3.8; …". */
  faq: [
    { q: "Which runtime versions do the generated SDKs support?", a: "{ranges}. sdkloom tests each SDK on the oldest and newest version of that range; opt-in packages cover Python 2.7 and Java 8." },
    { q: "Does the sdkloom command itself need a particular Node.js version?", a: "Yes: Node.js 24 or later runs the `sdkloom` command. The SDKs it generates need only their own language runtime, not Node.js (the TypeScript SDK runs on Node.js 18 and later and on other web-standard runtimes)." },
    { q: "Does sdkloom drop support for versions that reach end of life?", a: "Not silently. A version that reaches end of life stays supported while it is tested, or becomes a separate opt-in package; once a runtime can no longer be tested, it leaves the supported range at a major release. `sdkloom doctor` shows, for every package, the runtimes found on the machine and what is known about each version (end of life, TLS requirements), with sources; it only informs." },
    { q: "How do I support Python 2.7 or Java 8?", a: "Opt in per target: `variants: { py27: {} }` on the Python target publishes a separate `-py27` package with the same API and version; `variants: { jdk8: {} }` on the Java target publishes a JDK 8 package that uses HttpURLConnection instead of java.net.http. `sdkloom variants <language>` lists what each kit offers." },
    { q: "Where do the versions on this page come from?", a: "From the repository: the supported ranges and tested versions from each language kit's versions.json, and the columns of the test matrix from a saved run of `sdkloom test --container`. The page is rebuilt from them, not edited by hand." },
  ],
  relatedTitle: "Related",
  related: ["Get started", "Languages", "Compare SDK generators", "Changelog"],
};

export type Messages = typeof messages;
