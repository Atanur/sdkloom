// Uploads to npm, PyPI and Maven Central with fetch, using each registry's documented HTTP API. Registry URLs can be
// overridden (SDKLOOM_NPM_REGISTRY, SDKLOOM_PYPI_URL, SDKLOOM_MAVEN_CENTRAL_URL) for private registries and tests.

import { createHash } from "node:crypto";
import type { Artifact } from "@sdkloom/packager";

export interface Upload {
  readonly language: "typescript" | "python" | "java" | "go";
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
};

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
  for (const [name, value] of fields) parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  parts.push(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.bytes, encoder.encode(`\r\n--${boundary}--\r\n`));
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  parts.forEach((part) => {
    result.set(part, offset);
    offset += part.length;
  });
  return result;
}

const BOUNDARY = "----sdkloom-upload-boundary";

export function npmUpload(artifact: Artifact, manifest: { readonly name: string; readonly version: string; readonly [key: string]: unknown }): Upload {
  const registry = (process.env["SDKLOOM_NPM_REGISTRY"] ?? DEFAULTS.npm).replace(/\/$/, "");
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
        headers: [["authorization", `Bearer ${token}`], ["content-type", "application/json"]],
        body: new TextEncoder().encode(JSON.stringify(document)),
      });
      await check(response, `npm publish of ${manifest.name}@${manifest.version}`);
      return `${registry}/${manifest.name}`;
    },
  };
}

export function pypiUpload(artifact: Artifact, name: string, version: string, pythonTag: "py2" | "py3" = "py3"): Upload {
  const url = process.env["SDKLOOM_PYPI_URL"] ?? DEFAULTS.pypi;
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
      const response = await fetch(url, {
        method: "POST",
        headers: [["authorization", `Basic ${btoa(`__token__:${token}`)}`], ["content-type", `multipart/form-data; boundary=${BOUNDARY}`]],
        body: multipart(fields, { field: "content", name: artifact.fileName, bytes: artifact.bytes }, BOUNDARY),
      });
      await check(response, `PyPI upload of ${artifact.fileName}`);
      return `https://pypi.org/project/${name}/${version}/`;
    },
  };
}

export function centralUpload(artifact: Artifact, coordinates: string): Upload {
  const url = (process.env["SDKLOOM_MAVEN_CENTRAL_URL"] ?? DEFAULTS.central).replace(/\/$/, "");
  return {
    language: "java",
    registry: url,
    tokenVariable: "MAVEN_CENTRAL_TOKEN",
    send: async (token) => {
      const response = await fetch(`${url}/api/v1/publisher/upload?publishingType=USER_MANAGED&name=${encodeURIComponent(coordinates)}`, {
        method: "POST",
        headers: [["authorization", `Bearer ${token}`], ["content-type", `multipart/form-data; boundary=${BOUNDARY}`]],
        body: multipart([], { field: "bundle", name: artifact.fileName, bytes: artifact.bytes }, BOUNDARY),
      });
      const deployment = await check(response, `Maven Central upload of ${coordinates}`);
      return `deployment ${deployment.trim()} (publish it at ${url}/publishing/deployments)`;
    },
  };
}
