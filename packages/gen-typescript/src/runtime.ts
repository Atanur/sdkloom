// Copies kit files into the SDK, turning block metadata into documentation.

import { createCodeWriter, sha256, type LockBlockInput } from "@sdkloom/codegen";
import { parseBlocks, type Block } from "@sdkloom/kit";
import { docComment } from "./naming.ts";

export interface KitFile {
  /** Path inside the kit's src directory, e.g. "http.ts". */
  readonly path: string;
  readonly text: string;
}

export interface Kit {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  readonly files: readonly KitFile[];
}

const TAG_LINE = /^\s*\/\/\s*@([a-z][a-z-]*)\b/;
const QUOTE_INDENT = "     ";
const SHORT_HASH = 12;

function blockDoc(block: Block, kit: Kit): string[] {
  const sources = block.sources.flatMap((source) => [
    `  [${source.index}] ${source.url}`,
    ...block.quotes.filter((quote) => quote.index === source.index).map((quote) => `${QUOTE_INDENT}"${quote.text}"`),
  ]);
  return [
    block.summary ?? "",
    "",
    `Supported versions: Node.js ${block.versions ?? kit.supports}`,
    ...(block.security === undefined ? [] : [`Security: ${block.security}`]),
    "",
    "Sources:",
    ...sources,
    `  Retrieved: ${block.retrieved ?? "unknown"}`,
    "",
    `Provenance: block ${block.id} · kit ${kit.name} ${kit.version} · sha256:${sha256(block.code).slice(0, SHORT_HASH)}`,
  ];
}

export interface VendoredFile {
  readonly text: string;
  readonly blocks: readonly Block[];
}

export function vendorKitFile(file: KitFile, kit: Kit, header: string): VendoredFile {
  const parsed = parseBlocks(file.text, { commentPrefix: "//", file: file.path });
  if (parsed.errors.length > 0) {
    throw new Error(`kit file ${file.path} is invalid: ${parsed.errors.map((error) => `line ${error.line}: ${error.message}`).join("; ")}`);
  }

  const writer = createCodeWriter();
  writer.line(header).line();
  let blockIndex = 0;
  let inMetadata = false;
  for (const line of file.text.split(/\r?\n/)) {
    const tag = TAG_LINE.exec(line)?.[1];
    if (tag === "block") {
      const block = parsed.blocks[blockIndex];
      blockIndex += 1;
      inMetadata = true;
      if (block !== undefined) docComment(writer, blockDoc(block, kit));
      continue;
    }
    if (tag === "end" || (inMetadata && tag !== undefined)) continue;
    inMetadata = false;
    writer.line(line);
  }
  return { text: writer.toString(), blocks: parsed.blocks };
}

export function toLockBlock(block: Block): LockBlockInput {
  return {
    id: block.id,
    versions: block.versions ?? "*",
    code: block.code,
    ...(block.strategy === undefined ? {} : { strategy: block.strategy }),
  };
}
