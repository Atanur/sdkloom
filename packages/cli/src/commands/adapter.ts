// sdkloom adapter <language> [name] — writes a small transport crate into the project for a language whose standard
// library cannot do what the SDK needs. Rust: https, which std::net has no TLS for. The crate is the author's own source.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { libraryName } from "@sdkloom/gen-rust";
import { toPosix, type Io } from "../io.ts";
import { loadConfig, ProjectError } from "../project.ts";

const ADAPTERS_DIR = join(import.meta.dirname, "..", "..", "adapters");
/** Where the generated Rust crate is written when the target names no outDir (see languages/rust.ts). */
const DEFAULT_RUST_OUT = "generated/rust";
const EXIT_USAGE = 2;

interface RustAdapter {
  readonly summary: string;
  /** The Cargo.toml line that adds the HTTP library. */
  readonly dependency: string;
  /** The type the crate exports, and how to build it, for the next steps. */
  readonly transport: string;
  readonly construct: string;
  /** The oldest Rust the HTTP library supports, which is the adapter's, not the SDK's. */
  readonly rustVersion: string;
}

const RUST_ADAPTERS: Readonly<Record<string, RustAdapter>> = {
  ureq: {
    summary: "ureq 3 with rustls: small, blocking, no async runtime",
    dependency: 'ureq = "3"',
    transport: "UreqTransport",
    construct: "UreqTransport::new()",
    rustVersion: "1.85",
  },
  reqwest: {
    summary: "reqwest 0.13 (blocking client) with rustls: for projects that already use reqwest",
    dependency: 'reqwest = { version = "0.13", features = ["blocking"] }',
    transport: "ReqwestTransport",
    construct: "ReqwestTransport::new()?",
    rustVersion: "1.85",
  },
};

const LANGUAGES = ["rust"];

function listRust(out: (line: string) => void): void {
  out("Rust adapters (add one with: sdkloom adapter rust <name>):");
  const width = Math.max(...Object.keys(RUST_ADAPTERS).map((name) => name.length)) + 2;
  Object.entries(RUST_ADAPTERS).forEach(([name, adapter]) => out(`  ${name.padEnd(width)}${adapter.summary}`));
  out("The generated crate speaks plain HTTP over std::net; an adapter gives it https through a TLS-capable HTTP library.");
}

function cargoManifest(crate: string, adapterCrate: string, adapter: RustAdapter, sdkPath: string): string {
  return [
    "[package]",
    `name = "${adapterCrate}"`,
    'version = "0.1.0"',
    'edition = "2021"',
    `rust-version = "${adapter.rustVersion}"`,
    `description = "A TLS transport for ${crate}."`,
    "publish = false",
    "",
    "[dependencies]",
    `${crate} = { path = ${JSON.stringify(sdkPath)} }`,
    adapter.dependency,
    "",
    "# Remove this line to make the crate a member of your own Cargo workspace.",
    "[workspace]",
    "",
  ].join("\n");
}

/** The template with the crate's library names filled in. */
function source(name: string, library: string, adapterLibrary: string): string {
  return readFileSync(join(ADAPTERS_DIR, "rust", `${name}.rs`), "utf8").replaceAll("{{adapter_lib}}", adapterLibrary).replaceAll("{{lib}}", library);
}

async function addRust(name: string | undefined, io: Io): Promise<number> {
  if (name === undefined) {
    listRust(io.out);
    return 0;
  }
  const adapter = RUST_ADAPTERS[name];
  if (adapter === undefined) {
    io.err(`unknown Rust adapter ${name}; available: ${Object.keys(RUST_ADAPTERS).join(", ")}`);
    return 1;
  }
  let target;
  try {
    target = (await loadConfig(io.cwd, io.config)).targets.rust;
  } catch (error: unknown) {
    if (!(error instanceof ProjectError)) throw error;
    io.err(error.message);
    return 1;
  }
  if (target === undefined) {
    io.err("sdkloom.config.ts has no rust target; add rust: { crate: \"your-crate\" } to targets first");
    return 1;
  }

  const adapterCrate = `${target.crate}-${name}`;
  const dir = join("adapters", `rust-${name}`);
  const display = toPosix(dir);
  if (existsSync(join(io.cwd, dir))) {
    io.err(`${display} already exists; not overwriting it`);
    return 1;
  }
  const sdkPath = toPosix(relative(join(io.cwd, dir), join(io.cwd, target.outDir ?? DEFAULT_RUST_OUT)));
  mkdirSync(join(io.cwd, dir, "src"), { recursive: true });
  writeFileSync(join(io.cwd, dir, "Cargo.toml"), cargoManifest(target.crate, adapterCrate, adapter, sdkPath));
  writeFileSync(join(io.cwd, dir, "src", "lib.rs"), source(name, libraryName(target.crate), libraryName(adapterCrate)));

  io.out(`added ${display}/ (Cargo.toml, src/lib.rs): ${adapter.transport}, a Transport for ${target.crate} that speaks https.`);
  io.out("In your Rust application, add it and hand it to the client:");
  io.out(`  cargo add --path ${display}`);
  io.out(`  use ${libraryName(adapterCrate)}::${adapter.transport};`);
  io.out(`  let client = Client::new(Options { transport: Some(Arc::new(${adapter.construct})), ..Options::default() })?;`);
  io.out(`The adapter needs Rust ${adapter.rustVersion} or later and pulls in ${name}; ${target.crate} itself stays dependency-free and builds with Rust 1.70.`);
  io.out(`The sources are yours to change; run \`sdkloom build\` first, because the adapter depends on ${toPosix(target.outDir ?? DEFAULT_RUST_OUT)}.`);
  return 0;
}

export async function adapterCommand(language: string | undefined, name: string | undefined, io: Io): Promise<number> {
  if (language === undefined || !LANGUAGES.includes(language)) {
    io.err(`${language === undefined ? "name a language" : `no adapters for ${language}`}; available: ${LANGUAGES.join(", ")}`);
    io.err("usage: sdkloom adapter rust [ureq|reqwest]");
    return EXIT_USAGE;
  }
  return addRust(name, io);
}
