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
}

export interface Targets {
  readonly typescript?: TypeScriptTarget;
  /** Middleware needs native implementations in custom/python/middleware.py until it is transpiled. */
  readonly python?: PythonTarget;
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
}

export function defineConfig(config: SdkloomConfig): SdkloomConfig {
  return config;
}
