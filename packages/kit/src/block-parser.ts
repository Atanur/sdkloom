// Parses sdkloom kit blocks out of a source file. Block format: docs/07-language-kits.md.

export interface Source {
  readonly index: number;
  readonly url: string;
}

export interface Quote {
  readonly index: number;
  readonly text: string;
}

export interface Block {
  readonly id: string;
  readonly file: string;
  /** 1-based line of the `@block` marker. */
  readonly line: number;
  readonly summary?: string;
  readonly versions?: string;
  readonly strategy?: string;
  readonly retrieved?: string;
  readonly security?: string;
  readonly sinceKit?: string;
  readonly deprecated?: string;
  readonly sources: readonly Source[];
  readonly quotes: readonly Quote[];
  readonly tests: readonly string[];
  readonly requirements: readonly string[];
  readonly code: string;
}

export interface ParseError {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export interface ParseResult {
  readonly blocks: readonly Block[];
  readonly errors: readonly ParseError[];
}

export interface ParseOptions {
  /** Line comment marker of the language, e.g. "#" or "//". */
  readonly commentPrefix: string;
  readonly file: string;
}

const SINGLE_TAGS = {
  summary: "summary",
  versions: "versions",
  strategy: "strategy",
  retrieved: "retrieved",
  security: "security",
  "since-kit": "sinceKit",
  deprecated: "deprecated",
} as const;

type SingleTag = keyof typeof SINGLE_TAGS;
type SingleField = (typeof SINGLE_TAGS)[SingleTag];

// The URL itself is validated by kit-check (KIT012); the parser only splits index and value.
const SOURCE_VALUE = /^\[(\d+)\]\s+(.+)$/;
const QUOTE_VALUE = /^\[(\d+)\]\s+"(.*)"$/;

interface Draft {
  readonly id: string;
  readonly line: number;
  readonly singles: Map<SingleField, string>;
  readonly sources: Source[];
  readonly quotes: Quote[];
  readonly tests: string[];
  readonly requirements: string[];
  readonly code: string[];
  inCode: boolean;
}

interface TagLine {
  readonly tag: string;
  readonly value: string;
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isSingleTag(tag: string): tag is SingleTag {
  return Object.hasOwn(SINGLE_TAGS, tag);
}

function newDraft(id: string, line: number): Draft {
  return { id, line, singles: new Map(), sources: [], quotes: [], tests: [], requirements: [], code: [], inCode: false };
}

function toBlock(draft: Draft, file: string): Block {
  const singles = Object.fromEntries(draft.singles) as Partial<Record<SingleField, string>>;
  return {
    id: draft.id,
    file,
    line: draft.line,
    ...singles,
    sources: [...draft.sources],
    quotes: [...draft.quotes],
    tests: [...draft.tests],
    requirements: [...draft.requirements],
    code: draft.code.join("\n"),
  };
}

/** Applies one metadata tag to the draft; returns an error message or null. */
function applyTag(draft: Draft, { tag, value }: TagLine): string | null {
  if (value === "") return `@${tag} needs a value`;

  if (isSingleTag(tag)) {
    const field = SINGLE_TAGS[tag];
    if (draft.singles.has(field)) return `@${tag} appears more than once in block ${draft.id}`;
    draft.singles.set(field, value);
    return null;
  }

  switch (tag) {
    case "source": {
      const match = SOURCE_VALUE.exec(value);
      if (!match) return `@source must look like: [n] https://…`;
      draft.sources.push({ index: Number(match[1]), url: match[2] ?? "" });
      return null;
    }
    case "quote": {
      const match = QUOTE_VALUE.exec(value);
      if (!match) return `@quote must look like: [n] "verbatim text"`;
      draft.quotes.push({ index: Number(match[1]), text: match[2] ?? "" });
      return null;
    }
    case "tests":
      draft.tests.push(value);
      return null;
    case "requirement":
      draft.requirements.push(value);
      return null;
    default:
      return `unknown tag @${tag}`;
  }
}

export function parseBlocks(text: string, options: ParseOptions): ParseResult {
  const tagPattern = new RegExp(`^\\s*${escapeForRegExp(options.commentPrefix)}\\s*@([a-z][a-z-]*)(?:\\s+(.*))?$`);
  const readTag = (line: string): TagLine | null => {
    const match = tagPattern.exec(line);
    return match ? { tag: match[1] ?? "", value: (match[2] ?? "").trim() } : null;
  };

  const blocks: Block[] = [];
  const errors: ParseError[] = [];
  const fail = (line: number, message: string): void => {
    errors.push({ file: options.file, line, message });
  };
  let draft: Draft | null = null;

  text.split(/\r?\n/).forEach((rawLine, index) => {
    const lineNumber = index + 1;
    const tagLine = readTag(rawLine);

    if (draft === null) {
      if (tagLine?.tag === "block") {
        if (tagLine.value === "") fail(lineNumber, "@block needs a value");
        else draft = newDraft(tagLine.value, lineNumber);
      } else if (tagLine?.tag === "end") {
        fail(lineNumber, "@end without an open block");
      }
      return;
    }

    if (tagLine?.tag === "block") {
      fail(lineNumber, `nested @block inside block ${draft.id}`);
      return;
    }
    if (tagLine?.tag === "end") {
      if (draft.code.length === 0) fail(draft.line, `block ${draft.id} has no code`);
      else blocks.push(toBlock(draft, options.file));
      draft = null;
      return;
    }
    if (!draft.inCode && tagLine !== null) {
      const message = applyTag(draft, tagLine);
      if (message !== null) fail(lineNumber, message);
      return;
    }
    draft.inCode = true;
    draft.code.push(rawLine);
  });

  const unclosed = draft as Draft | null;
  if (unclosed !== null) fail(unclosed.line, `block ${unclosed.id} is not closed with @end`);

  return { blocks, errors };
}
