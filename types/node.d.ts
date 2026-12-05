// Minimal type declarations for the Node.js built-ins this repository uses.
// sdkloom has zero third-party dependencies, so @types/node is intentionally not installed.
// Extend this file when a new built-in API is needed.

declare module "node:test" {
  type TestFn = () => void | Promise<void>;
  export function test(name: string, fn: TestFn): Promise<void>;
}

declare module "node:assert/strict" {
  interface Assert {
    (value: unknown, message?: string): asserts value;
    ok(value: unknown, message?: string): asserts value;
    equal(actual: unknown, expected: unknown, message?: string): void;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    match(value: string, pattern: RegExp, message?: string): void;
    throws(fn: () => unknown, expected?: RegExp, message?: string): void;
  }
  const assert: Assert;
  export default assert;
}

declare module "node:child_process" {
  export interface SpawnSyncResult {
    readonly status: number | null;
  }
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: { readonly stdio: "inherit" },
  ): SpawnSyncResult;
}

declare module "node:crypto" {
  interface Hash {
    update(data: string, encoding: "utf8"): Hash;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: "sha256"): Hash;
}

declare function structuredClone<T>(value: T): T;

declare const process: {
  exitCode: number | undefined;
};

declare const console: {
  log(...values: unknown[]): void;
  error(...values: unknown[]): void;
};

declare class URL {
  constructor(input: string);
  static canParse(input: string): boolean;
  readonly protocol: string;
  readonly hostname: string;
  readonly pathname: string;
}
