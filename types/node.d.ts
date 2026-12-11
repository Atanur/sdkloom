// Minimal type declarations for the Node.js built-ins this repository uses.
// sdkloom has zero third-party dependencies, so @types/node is intentionally not installed.
// Extend this file when a new built-in API is needed.

interface JSON {
  /** A JSON text that JSON.stringify writes as it is (Node.js 21+): a number with all its digits. */
  rawJSON(text: string): object;
}

declare module "node:test" {
  type TestFn = () => void | Promise<void>;
  export interface TestContext {
    skip(message?: string): void;
  }
  type TestWithContextFn = (context: TestContext) => void | Promise<void>;
  export function test(name: string, fn: TestFn): Promise<void>;
  export function test(name: string, options: { readonly timeout?: number; readonly skip?: boolean | string }, fn: TestWithContextFn): Promise<void>;
  export function after(fn: TestFn): void;
  export function before(fn: TestFn): void;
  export function afterEach(fn: TestFn): void;
}

declare module "node:assert/strict" {
  interface Assert {
    (value: unknown, message?: string): asserts value;
    ok(value: unknown, message?: string): asserts value;
    equal(actual: unknown, expected: unknown, message?: string): void;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    match(value: string, pattern: RegExp, message?: string): void;
    doesNotMatch(value: string, pattern: RegExp, message?: string): void;
    throws(fn: () => unknown, expected?: RegExp | ((error: unknown) => boolean), message?: string): void;
    doesNotThrow(fn: () => unknown, message?: string): void;
    rejects(value: Promise<unknown> | (() => Promise<unknown>), expected?: RegExp | ((error: unknown) => boolean), message?: string): Promise<void>;
  }
  const assert: Assert;
  export default assert;
}

declare module "node:child_process" {
  export interface SpawnSyncResult {
    readonly status: number | null;
    readonly error?: Error;
  }
  export interface SpawnSyncTextResult extends SpawnSyncResult {
    readonly stdout: string;
    readonly stderr: string;
  }
  export interface Readable {
    on(event: "data", listener: (chunk: Uint8Array) => void): void;
  }
  export interface ChildProcess {
    readonly stdout: Readable;
    readonly stderr: Readable;
    readonly stdin: { end(data?: string): void };
    on(event: "close", listener: (code: number | null) => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    kill(): boolean;
  }
  export function spawn(command: string, args: readonly string[], options?: { readonly cwd?: string; readonly env?: Readonly<Record<string, string | undefined>> }): ChildProcess;
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: { readonly stdio: "inherit"; readonly cwd?: string; readonly env?: Readonly<Record<string, string | undefined>> },
  ): SpawnSyncResult;
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: { readonly encoding: "utf8"; readonly cwd?: string; readonly env?: Readonly<Record<string, string | undefined>>; readonly input?: string; readonly timeout?: number },
  ): SpawnSyncTextResult;
}

declare module "node:crypto" {
  interface Hash {
    update(data: string, encoding: "utf8"): Hash;
    update(data: Uint8Array): Hash;
    digest(encoding: "hex" | "base64" | "base64url"): string;
  }
  export function createHash(algorithm: "sha256" | "sha1" | "md5" | "sha512"): Hash;
  export function createHmac(algorithm: "sha256" | "sha1" | "sha512", key: string | Uint8Array): Hash;
  export function randomUUID(): string;
}

declare module "node:zlib" {
  export function gzipSync(data: Uint8Array, options?: { readonly level?: number }): Uint8Array;
  export function gunzipSync(data: Uint8Array): Uint8Array;
  export function deflateRawSync(data: Uint8Array, options?: { readonly level?: number }): Uint8Array;
  export function crc32(data: Uint8Array | string, value?: number): number;
}

declare module "node:fs" {
  export interface Stats {
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export function existsSync(path: string): boolean;
  export interface FSWatcher {
    close(): void;
  }
  export function watch(path: string, options: { readonly recursive?: boolean }, listener: (event: string, filename: string | null) => void): FSWatcher;
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function readFileSync(fd: number, encoding: "utf8"): string;
  export function readFileSync(path: string): Uint8Array;
  export function copyFileSync(source: string, destination: string): void;
  export function realpathSync(path: string): string;
  export function chmodSync(path: string, mode: number): void;
  export function renameSync(oldPath: string, newPath: string): void;
  export function symlinkSync(target: string, path: string): void;
  export interface Dirent {
    readonly name: string;
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export function readdirSync(path: string, options: { readonly withFileTypes: true }): Dirent[];
  export function readdirSync(path: string, options?: { readonly recursive: true }): string[];
  export function statSync(path: string): Stats;
  export function writeFileSync(path: string, content: string | Uint8Array, options?: { readonly flag?: string }): void;
  export function mkdirSync(path: string, options: { readonly recursive: true }): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(path: string, options?: { readonly recursive: true; readonly force: true }): void;
}

declare module "node:os" {
  export function tmpdir(): string;
  export function homedir(): string;
}

declare module "node:path" {
  export const sep: string;
  export function join(...segments: string[]): string;
  export function resolve(...segments: string[]): string;
  export function relative(from: string, to: string): string;
  export function dirname(path: string): string;
  export function basename(path: string, suffix?: string): string;
  export function isAbsolute(path: string): boolean;
  export function extname(path: string): string;
  /** The same functions with "/" separators on every platform. */
  export const posix: {
    join(...segments: string[]): string;
    relative(from: string, to: string): string;
    dirname(path: string): string;
  };
}

declare module "node:util" {
  export function inspect(value: unknown, options?: { readonly depth?: number | null }): string;
  export interface ParseArgsOptionConfig {
    readonly type: "string" | "boolean";
    /** The option may repeat; its value is then an array. */
    readonly multiple?: boolean;
    /** A one-letter alias, used as -v. */
    readonly short?: string;
  }
  export interface ParsedArgs {
    readonly values: Readonly<Record<string, string | boolean | readonly string[] | undefined>>;
    readonly positionals: readonly string[];
  }
  export function parseArgs(config: {
    readonly args: readonly string[];
    readonly options: Readonly<Record<string, ParseArgsOptionConfig>>;
    readonly allowPositionals: true;
    readonly strict: true;
  }): ParsedArgs;
}

declare module "node:module" {
  /** Replaces TypeScript type syntax with whitespace, keeping every position. */
  export function stripTypeScriptTypes(code: string, options?: { readonly mode?: "strip" }): string;
  export interface ResolveContext {
    readonly conditions: readonly string[];
    readonly importAttributes: Readonly<Record<string, string>>;
    readonly parentURL: string | undefined;
  }
  export interface ResolveResult {
    readonly url: string;
    readonly format?: string | null;
    readonly shortCircuit?: boolean;
  }
  /** Synchronous module hooks for this thread (Node.js 22.15+, 23.5+). */
  export function registerHooks(hooks: {
    readonly resolve?: (specifier: string, context: ResolveContext, nextResolve: (specifier: string, context?: Partial<ResolveContext>) => ResolveResult) => ResolveResult;
  }): { deregister(): void };
}

declare module "node:http" {
  export interface IncomingMessage {
    readonly method?: string;
    readonly url?: string;
    readonly headers: Readonly<Record<string, string | string[] | undefined>>;
    on(event: "data", listener: (chunk: Uint8Array) => void): this;
    on(event: "end", listener: () => void): this;
    readonly socket: { destroy(): void };
  }
  export interface ServerResponse {
    writeHead(status: number, headers?: Readonly<Record<string, string>>): this;
    write(chunk: string | Uint8Array): boolean;
    end(body?: string | Uint8Array): void;
    once(event: "drain", listener: () => void): this;
  }
  export interface Server {
    listen(port: number, host: string, callback: () => void): this;
    address(): { readonly port: number } | string | null;
    close(callback: () => void): void;
    closeAllConnections(): void;
  }
  export function createServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Server;
}

// Web platform globals available in Node 18+ and browsers (used by the TypeScript kit).
interface FetchInit {
  readonly method?: string;
  readonly headers?: [string, string][];
  readonly body?: Uint8Array | ReadableStream;
  /** Required with a ReadableStream body: the request is sent while the response may already arrive. */
  readonly duplex?: "half";
  readonly signal?: AbortSignal;
  readonly redirect?: "error" | "follow" | "manual";
}
interface ReadableStreamDefaultController {
  enqueue(chunk: Uint8Array): void;
  close(): void;
  error(reason?: unknown): void;
}
interface UnderlyingSource {
  pull?(controller: ReadableStreamDefaultController): void | Promise<void>;
  cancel?(reason?: unknown): void | Promise<void>;
}
interface ReadableStreamReadResult {
  readonly done: boolean;
  readonly value: Uint8Array;
}
interface ReadableStreamDefaultReader {
  read(): Promise<ReadableStreamReadResult>;
  releaseLock(): void;
}
interface ReadableStream {
  getReader(): ReadableStreamDefaultReader;
  cancel(reason?: unknown): Promise<void>;
}
declare var ReadableStream: {
  prototype: ReadableStream;
  new (source: UnderlyingSource): ReadableStream;
};
interface FetchResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly body: ReadableStream | null;
  readonly headers: Iterable<[string, string]>;
  arrayBuffer(): Promise<ArrayBuffer>;
}
declare function fetch(url: string, init?: FetchInit): Promise<FetchResponse>;
declare class AbortSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
}
declare class AbortController {
  readonly signal: AbortSignal;
  abort(): void;
}
declare function setTimeout(callback: () => void, ms?: number): unknown;
declare function clearTimeout(handle: unknown): void;
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
declare class TextDecoder {
  decode(input?: Uint8Array, options?: { readonly stream?: boolean }): string;
}
declare class URLSearchParams implements Iterable<[string, string]> {
  constructor(init?: string);
  [Symbol.iterator](): Iterator<[string, string]>;
  append(name: string, value: string): void;
  toString(): string;
}

declare module "node:url" {
  export function pathToFileURL(path: string): { readonly href: string };
}

interface ImportMeta {
  readonly dirname: string;
  readonly filename: string;
  /** True when this module is the entry point of the process (Node.js 24.2+). */
  readonly main: boolean;
  readonly url: string;
}

declare function structuredClone<T>(value: T): T;
/** Base64 of a string whose characters each fit in one byte. */
declare function btoa(data: string): string;
declare function atob(data: string): string;
declare class Headers {
  constructor(init?: Readonly<Record<string, string>>);
  get(name: string): string | null;
}

declare const process: {
  exitCode: number | undefined;
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly execPath: string;
  /** Standard input as a stream of chunks (a Readable is async iterable). */
  readonly stdin: AsyncIterable<Uint8Array | string>;
  readonly versions: { readonly node: string };
  readonly getuid?: () => number;
  readonly getgid?: () => number;
  emitWarning: (...args: unknown[]) => void;
  cwd(): string;
  once(event: "SIGINT", listener: () => void): void;
};

declare const console: {
  log(...values: unknown[]): void;
  error(...values: unknown[]): void;
  warn(...values: unknown[]): void;
};

declare class URL {
  constructor(input: string, base?: string);
  static canParse(input: string): boolean;
  readonly href: string;
  readonly protocol: string;
  readonly hostname: string;
  readonly port: string;
  readonly pathname: string;
  readonly origin: string;
  readonly search: string;
}
