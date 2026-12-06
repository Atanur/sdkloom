// Uploads to npm, PyPI, Maven Central, crates.io and NuGet with fetch, using each registry's documented HTTP API. Registry URLs can be
// overridden (SDKLOOM_NPM_REGISTRY, SDKLOOM_PYPI_URL, SDKLOOM_MAVEN_CENTRAL_URL,
// SDKLOOM_CRATES_URL, SDKLOOM_NUGET_URL) for private registries and tests.

import { createHash, randomUUID } from "node:crypto";
import type { Artifact } from "@sdkloom/packager";

export interface Upload {
  readonly language: "typescript" | "python" | "java" | "go" | "rust" | "csharp";
  readonly registry: string;
  readonly tokenVariable: string;
  readonly send: (token: string) => Promise<string>;
  /** Set when the registry is not uploaded to: what the author does instead (Go: push a tag). */
  readonly manual?: string;
}

const DEFAULTS = {
  npm: "https://registry.npmjs.org",
  pypi: "https://upload.pypi.org/legacy/",
  central: "https://central.sonatype.com",
  crates: "https://crates.io",
  nuget: "https://www.nuget.org/api/v2/package",
};

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

/**
 * A registry URL from an environment variable or a default. Publishing sends a token, so HTTPS is required; a local
 * test server may use HTTP only when SDKLOOM_ALLOW_INSECURE_REGISTRY=1 says so explicitly.
 */
export function registryUrl(value: string, what: string, fallback: string): string {
  let url: URL;
  try {
    url = new URL(value === "" ? fallback : value);
  } catch {
    throw new Error(`${what} is not a valid URL: ${value}`);
  }
  if (url.protocol === "http:" && isLoopback(url.hostname) && process.env["SDKLOOM_ALLOW_INSECURE_REGISTRY"] === "1") return url.toString().replace(/\/+$/, "");
  if (url.protocol !== "https:") throw new Error(`${what} must use HTTPS (SDKLOOM_ALLOW_INSECURE_REGISTRY=1 allows localhost HTTP for tests)`);
  return url.toString().replace(/\/+$/, "");
}

/** A fresh multipart boundary; a fixed one would let file contents collide with the framing. */
function boundary(): string {
  return `----sdkloom-${randomUUID().replaceAll("-", "")}`;
}

/** A Content-Disposition quoted-string value: backslash and quote escaped, CR/LF refused. */
function quoted(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new Error(`invalid multipart field value: ${JSON.stringify(value)}`);
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach((byte) => (binary += String.fromCharCode(byte)));
  return btoa(binary);
}

async function check(response: { readonly status: number; arrayBuffer(): Promise<ArrayBuffer> }, what: string): Promise<string> {
  const body = new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));
  if (response.status < 200 || response.status > 299) throw new Error(`${what} failed with HTTP ${response.status}: ${body.slice(0, 500)}`);
  return body;
}

/** multipart/form-data with text fields and one file. */
function multipart(fields: readonly (readonly [string, string])[], file: { readonly field: string; readonly name: string; readonly bytes: Uint8Array }, boundary: string): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [name, value] of fields) parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${quoted(name)}"\r\n\r\n${value}\r\n`));
  parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${quoted(file.field)}"; filename="${quoted(file.name)}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.bytes, encoder.encode(`\r\n--${boundary}--\r\n`));
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  parts.forEach((part) => {
    result.set(part, offset);
    offset += part.length;
  });
  return result;
}

export function npmUpload(artifact: Artifact, manifest: { readonly name: string; readonly version: string; readonly [key: string]: unknown }): Upload {
  const registry = registryUrl(process.env["SDKLOOM_NPM_REGISTRY"] ?? "", "SDKLOOM_NPM_REGISTRY", DEFAULTS.npm);
  const escaped = manifest.name.replace("/", "%2f");
  return {
    language: "typescript",
    registry,
    tokenVariable: "NPM_TOKEN",
    send: async (token) => {
      const document = {
        _id: manifest.name,
        name: manifest.name,
        "dist-tags": { latest: manifest.version },
        versions: {
          [manifest.version]: {
            ...manifest,
            _id: `${manifest.name}@${manifest.version}`,
            dist: {
              shasum: createHash("sha1").update(artifact.bytes).digest("hex"),
              integrity: `sha512-${createHash("sha512").update(artifact.bytes).digest("base64")}`,
              tarball: `${registry}/${manifest.name}/-/${artifact.fileName}`,
            },
          },
        },
        access: "public",
        _attachments: { [artifact.fileName]: { content_type: "application/octet-stream", data: base64(artifact.bytes), length: artifact.bytes.length } },
      };
      const response = await fetch(`${registry}/${escaped}`, {
        method: "PUT",
        redirect: "error",
        headers: [["authorization", `Bearer ${token}`], ["content-type", "application/json"]],
        body: new TextEncoder().encode(JSON.stringify(document)),
      });
      await check(response, `npm publish of ${manifest.name}@${manifest.version}`);
      return `${registry}/${manifest.name}`;
    },
  };
}

export function pypiUpload(artifact: Artifact, name: string, version: string, pythonTag: "py2" | "py3" = "py3"): Upload {
  const url = registryUrl(process.env["SDKLOOM_PYPI_URL"] ?? "", "SDKLOOM_PYPI_URL", DEFAULTS.pypi);
  return {
    language: "python",
    registry: url,
    tokenVariable: "PYPI_TOKEN",
    send: async (token) => {
      const fields: [string, string][] = [
        [":action", "file_upload"],
        ["protocol_version", "1"],
        ["metadata_version", "2.1"],
        ["name", name],
        ["version", version],
        ["filetype", "bdist_wheel"],
        ["pyversion", pythonTag],
        ["sha256_digest", createHash("sha256").update(artifact.bytes).digest("hex")],
      ];
      const formBoundary = boundary();
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: [["authorization", `Basic ${btoa(`__token__:${token}`)}`], ["content-type", `multipart/form-data; boundary=${formBoundary}`]],
        body: multipart(fields, { field: "content", name: artifact.fileName, bytes: artifact.bytes }, formBoundary),
      });
      await check(response, `PyPI upload of ${artifact.fileName}`);
      return `https://pypi.org/project/${name}/${version}/`;
    },
  };
}

export function centralUpload(artifact: Artifact, coordinates: string): Upload {
  const url = registryUrl(process.env["SDKLOOM_MAVEN_CENTRAL_URL"] ?? "", "SDKLOOM_MAVEN_CENTRAL_URL", DEFAULTS.central);
  return {
    language: "java",
    registry: url,
    tokenVariable: "MAVEN_CENTRAL_TOKEN",
    send: async (token) => {
      const formBoundary = boundary();
      const response = await fetch(`${url}/api/v1/publisher/upload?publishingType=USER_MANAGED&name=${encodeURIComponent(coordinates)}`, {
        method: "POST",
        redirect: "error",
        headers: [["authorization", `Bearer ${token}`], ["content-type", `multipart/form-data; boundary=${formBoundary}`]],
        body: multipart([], { field: "bundle", name: artifact.fileName, bytes: artifact.bytes }, formBoundary),
      });
      const deployment = await check(response, `Maven Central upload of ${coordinates}`);
      return `deployment ${deployment.trim()} (publish it at ${url}/publishing/deployments)`;
    },
  };
}

/** What crates.io reads from the publish request instead of the .crate's Cargo.toml. */
export interface CrateMetadata {
  readonly name: string;
  readonly vers: string;
  readonly description?: string;
  readonly license?: string;
  readonly homepage?: string;
  readonly repository?: string;
  readonly authors?: readonly string[];
  readonly readme?: string;
  readonly rust_version?: string;
}

function u32le(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

/** The body of PUT /api/v1/crates/new: JSON length, JSON, .crate length, .crate (all lengths u32 little-endian). */
export function cratePublishBody(metadata: CrateMetadata, crate: Uint8Array): Uint8Array {
  const json = new TextEncoder().encode(
    JSON.stringify({
      deps: [],
      features: {},
      authors: [],
      keywords: [],
      categories: [],
      badges: {},
      links: null,
      readme_file: "README.md",
      ...metadata,
    }),
  );
  const parts = [u32le(json.length), json, u32le(crate.length), crate];
  const body = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  parts.forEach((part) => {
    body.set(part, offset);
    offset += part.length;
  });
  return body;
}

export function cratesUpload(artifact: Artifact, metadata: CrateMetadata): Upload {
  const url = registryUrl(process.env["SDKLOOM_CRATES_URL"] ?? "", "SDKLOOM_CRATES_URL", DEFAULTS.crates);
  return {
    language: "rust",
    registry: url,
    tokenVariable: "CARGO_REGISTRY_TOKEN",
    send: async (token) => {
      const response = await fetch(`${url}/api/v1/crates/new`, {
        method: "PUT",
        redirect: "error",
        headers: [["authorization", token], ["content-type", "application/octet-stream"]],
        body: cratePublishBody(metadata, artifact.bytes),
      });
      await check(response, `crates.io publish of ${metadata.name} ${metadata.vers}`);
      return url === DEFAULTS.crates ? `https://crates.io/crates/${metadata.name}/${metadata.vers}` : `${metadata.name} ${metadata.vers} on ${url}`;
    },
  };
}

/** NuGet's push API: PUT the .nupkg as multipart/form-data with the API key in X-NuGet-ApiKey. */
export function nugetUpload(artifact: Artifact, id: string, version: string): Upload {
  const url = registryUrl(process.env["SDKLOOM_NUGET_URL"] ?? "", "SDKLOOM_NUGET_URL", DEFAULTS.nuget);
  return {
    language: "csharp",
    registry: url,
    tokenVariable: "NUGET_API_KEY",
    send: async (token) => {
      const formBoundary = boundary();
      const response = await fetch(url, {
        method: "PUT",
        redirect: "error",
        headers: [["X-NuGet-ApiKey", token], ["content-type", `multipart/form-data; boundary=${formBoundary}`]],
        body: multipart([], { field: "package", name: artifact.fileName, bytes: artifact.bytes }, formBoundary),
      });
      await check(response, `NuGet push of ${id} ${version}`);
      return url === DEFAULTS.nuget ? `https://www.nuget.org/packages/${id}/${version}` : `${id} ${version} on ${url}`;
    },
  };
}
