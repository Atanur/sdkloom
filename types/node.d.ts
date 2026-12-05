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
    throws(fn: () => unknown, expected?: RegExp | ((error: unknown) => boolean), message?: string): void;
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

declare module "node:fs" {
  export interface Stats {
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function readdirSync(path: string, options: { readonly recursive: true }): string[];
  export function statSync(path: string): Stats;
  export function writeFileSync(path: string, content: string): void;
  export function mkdirSync(path: string, options: { readonly recursive: true }): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options: { readonly recursive: true; readonly force: true }): void;
}

declare module "node:os" {
  export function tmpdir(): string;
}

declare module "node:path" {
  export const sep: string;
  export function join(...segments: string[]): string;
  export function resolve(...segments: string[]): string;
  export function relative(from: string, to: string): string;
  export function dirname(path: string): string;
  export function basename(path: string, suffix?: string): string;
  export function extname(path: string): string;
}

declare module "node:util" {
  export interface ParseArgsOptionConfig {
    readonly type: "string" | "boolean";
  }
  export interface ParsedArgs {
    readonly values: Readonly<Record<string, string | boolean | undefined>>;
    readonly positionals: readonly string[];
  }
  export function parseArgs(config: {
    readonly args: readonly string[];
    readonly options: Readonly<Record<string, ParseArgsOptionConfig>>;
    readonly allowPositionals: true;
    readonly strict: true;
  }): ParsedArgs;
}

declare function structuredClone<T>(value: T): T;

declare const process: {
  exitCode: number | undefined;
  readonly argv: readonly string[];
  cwd(): string;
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
