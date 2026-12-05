// sdkloom TypeScript kit: multipart/form-data request bodies.

import { randomUUID } from "./helpers.ts";

// @block       http.multipart
// @summary     A multipart/form-data body (RFC 7578) built from text fields and files, immutable; encoded with a random boundary, one part per field with a Content-Disposition naming it (and the file name for files), quotes and line breaks in names percent-encoded.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc7578#section-4.2
// @quote       [1] "Each part MUST contain a Content-Disposition header field"
// @source      [2] https://www.rfc-editor.org/rfc/rfc7578#section-4.1
// @quote       [2] "As with other multipart types, the parts are delimited with a boundary delimiter"
// @retrieved   2026-12-06
// @tests       tests/multipart.test.ts
// @requirement SDKL-HTTP-005

export interface MultipartPart {
  readonly name: string;
  readonly value: string | Uint8Array;
  readonly filename?: string;
  readonly contentType?: string;
}

/** Text fields and files, in order: new MultipartForm().field("title", "Q4").file("report", "q4.pdf", "application/pdf", bytes). */
export class MultipartForm {
  readonly parts: readonly MultipartPart[];

  constructor(parts: readonly MultipartPart[] = []) {
    this.parts = parts;
  }

  /** A copy with a text field added. */
  field(name: string, value: string): MultipartForm {
    return new MultipartForm([...this.parts, { name, value }]);
  }

  /** A copy with a file added. */
  file(name: string, filename: string, contentType: string, data: Uint8Array): MultipartForm {
    return new MultipartForm([...this.parts, { name, value: data, filename, contentType }]);
  }
}

/** A name or file name inside quotes: " CR and LF percent-encoded, as browsers send them. */
function quoted(text: string): string {
  return `"${text.replace(/"/g, "%22").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}"`;
}

/** The body bytes and the Content-Type header with its boundary. */
export function encodeMultipart(form: MultipartForm, boundary = `sdkloom-${randomUUID()}`): { readonly content: Uint8Array; readonly type: string } {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const part of form.parts) {
    const disposition = `Content-Disposition: form-data; name=${quoted(part.name)}${part.filename === undefined ? "" : `; filename=${quoted(part.filename)}`}`;
    const type = part.filename === undefined ? "" : `\r\nContent-Type: ${part.contentType ?? "application/octet-stream"}`;
    chunks.push(encoder.encode(`--${boundary}\r\n${disposition}${type}\r\n\r\n`));
    chunks.push(typeof part.value === "string" ? encoder.encode(part.value) : part.value);
    chunks.push(encoder.encode("\r\n"));
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));
  const content = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  chunks.reduce((offset, chunk) => {
    content.set(chunk, offset);
    return offset + chunk.length;
  }, 0);
  return { content, type: `multipart/form-data; boundary=${boundary}` };
}
// @end
