// sdkloom.config.ts

export interface TypeScriptTarget {
  /** npm package name, e.g. "@acme/payments". */
  readonly package: string;
  /** Output directory relative to the config file. Defaults to "generated/typescript". */
  readonly outDir?: string;
}

export interface PythonTarget {
  /** Distribution name on PyPI, e.g. "acme-payments". */
  readonly package: string;
  /** Import name. Defaults to the package name in snake_case, e.g. "acme_payments". */
  readonly module?: string;
  /** Output directory relative to the config file. Defaults to "generated/python". */
  readonly outDir?: string;
  /** Extra packages for Python versions below the default range, keyed by the kit's variant name (`sdkloom variants python`). */
  readonly variants?: Readonly<Record<string, PythonVariant>>;
  /**
   * Also generate an async client (`Async<Name>Client`, `async def` methods, `async for` iteration) in the default
   * package. Standard library only: asyncio runs the blocking client on worker threads. Off by default. Variants for
   * Python 2.7 have no async client; the option does not carry over to variants.
   */
  readonly async?: boolean;
}

/** A variant has the same API and version as the default package (except the async client), under its own name. */
export interface PythonVariant {
  /** Not available: a variant below Python 3.8 cannot have an async client; setting it to true is an error. */
  readonly async?: false;
  /** Distribution name. Defaults to "<package>-<variant>". */
  readonly package?: string;
  /** Defaults to "<outDir>-<variant>". */
  readonly outDir?: string;
}

export interface JavaTarget {
  /** Java package of the SDK, e.g. "com.acme.payments". */
  readonly package: string;
  /** Maven groupId. Defaults to the package without its last segment, e.g. "com.acme". */
  readonly groupId?: string;
  /** Maven artifactId. Defaults to the last segment of the package, e.g. "payments". */
  readonly artifactId?: string;
  /** Output directory relative to the config file. Defaults to "generated/java". */
  readonly outDir?: string;
  /** Extra artifacts for Java versions below the default range, keyed by the kit's variant name (`sdkloom variants java`), e.g. { jdk8: {} }. */
  readonly variants?: Readonly<Record<string, JavaVariant>>;
}

/** A variant has the same API, package and version as the default artifact, under its own artifactId. */
export interface JavaVariant {
  /** Defaults to "<artifactId>-<variant>". */
  readonly artifactId?: string;
  /** Defaults to "<outDir>-<variant>". */
  readonly outDir?: string;
}

export interface CSharpTarget {
  /** NuGet package id, e.g. "Acme.Payments"; also the assembly name. */
  readonly package: string;
  /** Root namespace. Defaults to the package id in PascalCase parts, e.g. "Acme.Payments". */
  readonly namespace?: string;
  /** Output directory relative to the config file. Defaults to "generated/csharp". */
  readonly outDir?: string;
}

export interface RustTarget {
  /** Crate name on crates.io, e.g. "acme-payments"; Rust code uses it with - as _ (acme_payments). */
  readonly crate: string;
  /** Output directory relative to the config file. Defaults to "generated/rust". */
  readonly outDir?: string;
  /**
   * Also generate `AsyncClient`: futures any executor can await. Standard library only, so each call runs the blocking
   * client on a thread of its own (std has no executor or async I/O). Off by default.
   */
  readonly async?: boolean;
}

export interface GoTarget {
  /** Module path, e.g. "github.com/acme/payments". The version is the git tag v<version> of the repository it lives in. */
  readonly module: string;
  /** Package name. Defaults to the last element of the module path, e.g. "payments". */
  readonly package?: string;
  /** Output directory relative to the config file. Defaults to "generated/go". */
  readonly outDir?: string;
}

export interface Targets {
  readonly typescript?: TypeScriptTarget;
  /** Middleware needs native implementations in custom/python/middleware.py until it is transpiled. */
  readonly python?: PythonTarget;
  /** Middleware needs native implementations in custom/java/Middlewares.java until it is transpiled. */
  readonly java?: JavaTarget;
  readonly go?: GoTarget;
  readonly rust?: RustTarget;
  readonly csharp?: CSharpTarget;
}

/** What registries show about every generated package. Maven Central requires all of these. */
export interface PublishMetadata {
  /** SPDX license id, e.g. "Apache-2.0". */
  readonly license?: string;
  /** Project page. */
  readonly homepage?: string;
  /** Source repository URL. */
  readonly repository?: string;
  readonly authors?: readonly string[];
}

/** Extra documentation written into every generated package. */
export interface DocsOptions {
  /**
   * Also write AGENTS.md (an API summary and rules for coding agents) and llms.txt next to each package's README. Off by
   * default; both files are generated from the definition, recorded in sdkloom.lock.json and checked by build --check.
   */
  readonly agents?: boolean;
}

export interface SdkloomConfig {
  readonly name: string;
  /** Version written into every generated package. */
  readonly version: string;
  /** Module whose default export is the sdk() definition. */
  readonly source: string;
  readonly targets: Targets;
  /** Directory of the author's tests. Defaults to "tests". */
  readonly tests?: string;
  /** Directory of JSON scenarios run against every target. Defaults to "scenarios". */
  readonly scenarios?: string;
  readonly publish?: PublishMetadata;
  /** Release-gate policy file, relative to the config file. Defaults to "sdkloom.gate.json" when that file exists. */
  readonly gate?: string;
  readonly docs?: DocsOptions;
}

export function defineConfig(config: SdkloomConfig): SdkloomConfig {
  return config;
}
