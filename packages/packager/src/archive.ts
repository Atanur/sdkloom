// Deterministic archives without dependencies: ustar tar (gzip via node:zlib) for npm, zip (deflate) for wheels and jars.
// Entries are sorted and every timestamp is fixed, so the same files always give the same bytes.

import { crc32, deflateRawSync, gzipSync } from "node:zlib";

const BLOCK = 512;
/** 1985-10-26T08:15:00Z, the fixed time npm itself writes into tarballs. */
const TAR_MTIME = 499162500;
const encoder = new TextEncoder();
/** Offset of the OS field in the gzip header (RFC 1952), and its value for "unspecified"; the header CRC does not cover it. */
const GZIP_OS_BYTE = 9;
const GZIP_OS_UNKNOWN = 0x00;

/**
 * Refuses an entry that would leave the directory an archive is extracted into: an absolute path, a `..` or `.`
 * segment, a backslash (a separator on Windows) or an empty name.
 */
export function safeArchivePath(path: string): string {
  const segments = path.split("/");
  const unsafe = path === "" || path.startsWith("/") || path.includes("\\") || path.includes("\0") || segments.some((segment) => segment === "" || segment === "." || segment === "..");
  if (unsafe) throw new Error(`unsafe archive path: ${JSON.stringify(path)}`);
  return path;
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, "0");
}

function writeString(target: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = encoder.encode(value);
  if (bytes.length > length) throw new Error(`"${value}" does not fit in a ${length}-byte tar field`);
  target.set(bytes, offset);
}

/** Splits a path into ustar's prefix (155 bytes) and name (100 bytes). */
function splitPath(path: string): { readonly prefix: string; readonly name: string } {
  if (encoder.encode(path).length <= 100) return { prefix: "", name: path };
  for (let index = path.indexOf("/"); index !== -1; index = path.indexOf("/", index + 1)) {
    const prefix = path.slice(0, index);
    const name = path.slice(index + 1);
    if (encoder.encode(prefix).length <= 155 && encoder.encode(name).length <= 100) return { prefix, name };
  }
  throw new Error(`path is too long for a tar archive: ${path}`);
}

function tarHeader(path: string, size: number): Uint8Array {
  const header = new Uint8Array(BLOCK);
  const { prefix, name } = splitPath(path);
  writeString(header, 0, 100, name);
  writeString(header, 100, 8, octal(0o644, 8));
  writeString(header, 108, 8, octal(0, 8));
  writeString(header, 116, 8, octal(0, 8));
  writeString(header, 124, 12, octal(size, 12));
  writeString(header, 136, 12, octal(TAR_MTIME, 12));
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  writeString(header, 257, 6, "ustar");
  writeString(header, 263, 2, "00");
  writeString(header, 345, 155, prefix);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  writeString(header, 148, 8, `${octal(checksum, 7)}\0`);
  return header;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function sorted(files: ReadonlyMap<string, Uint8Array>): [string, Uint8Array][] {
  return [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** A gzip-compressed ustar archive. */
export function tarGz(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [path, content] of sorted(files)) {
    parts.push(tarHeader(safeArchivePath(path), content.length), content, new Uint8Array((BLOCK - (content.length % BLOCK)) % BLOCK));
  }
  parts.push(new Uint8Array(BLOCK * 2));
  const bytes = gzipSync(concat(parts), { level: 9 });
  // Byte 9 of a gzip header names the operating system that wrote it (zlib writes 3 on Unix, 11 on Windows).
  // Zeroing it makes the same files give the same bytes on macOS, Linux and Windows.
  bytes[GZIP_OS_BYTE] = GZIP_OS_UNKNOWN;
  return bytes;
}

function u16(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff]);
}

function u32(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

/** 1980-01-01 00:00, the earliest DOS date, as zip time and date fields. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const UTF8_FLAG = 0x0800;

/** A deflate zip archive (the format of wheels and jars). */
export function zip(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [path, content] of sorted(files)) {
    const name = encoder.encode(safeArchivePath(path));
    const compressed = deflateRawSync(content, { level: 9 });
    const crc = crc32(content) >>> 0;
    const common = [u16(UTF8_FLAG), u16(8), u16(DOS_TIME), u16(DOS_DATE), u32(crc), u32(compressed.length), u32(content.length), u16(name.length), u16(0)];
    const local = concat([u32(0x04034b50), u16(20), ...common, name, compressed]);
    central.push(concat([u32(0x02014b50), u16(20), u16(20), ...common, u16(0), u16(0), u16(0), u32(0o100644 << 16), u32(offset), name]));
    locals.push(local);
    offset += local.length;
  }
  const directory = concat(central);
  const end = concat([u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length), u32(directory.length), u32(offset), u16(0)]);
  return concat([...locals, directory, end]);
}
