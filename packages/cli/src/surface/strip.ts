// Blanks comments and the contents of string literals so declarations can be found by pattern matching.
// Line breaks and the length of the text are kept. Imported by every extractor.
//
// Heuristic, not a lexer: it knows each language's comment and string forms (including Python triple quotes, Java
// text blocks, C# verbatim strings, Go and TypeScript backtick strings and Rust raw strings) but not nested template
// literals or Rust nested block comments.

export type Syntax = "typescript" | "python" | "java" | "go" | "rust" | "csharp";

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** Index just after the closing `quote` of a string that starts at `start` (after its opening quote), honouring backslash escapes. */
function endOfString(text: string, start: number, quote: string, escapes: boolean): number {
  let i = start;
  while (i < text.length) {
    const c = text[i];
    if (c === "\n" && quote !== "`") return i;
    if (escapes && c === "\\") i += 2;
    else if (c === quote) return i + 1;
    else i += 1;
  }
  return text.length;
}

/** Index of the line break that ends the line containing `start` (or the end of the text). */
function endOfLine(text: string, start: number): number {
  const index = text.indexOf("\n", start);
  return index === -1 ? text.length : index;
}

function endOf(text: string, start: number, terminator: string): number {
  const index = text.indexOf(terminator, start);
  return index === -1 ? text.length : index + terminator.length;
}

export function stripNoise(text: string, syntax: Syntax): string {
  const out: string[] = [];
  let i = 0;
  const emit = (to: number, keepEnds: boolean): void => {
    const piece = text.slice(i, to);
    // A literal keeps its opening quote so `x = ""` still reads as an assignment; everything else in it becomes spaces.
    out.push(keepEnds && piece.length >= 1 ? `${piece[0]}${blank(piece.slice(1))}` : blank(piece));
    i = to;
  };
  while (i < text.length) {
    const c = text[i] ?? "";
    const rest = text.slice(i, i + 3);
    if (syntax === "python" && c === "#") emit(endOfLine(text, i), false);
    else if (syntax !== "python" && rest.startsWith("//")) emit(endOfLine(text, i), false);
    else if (syntax !== "python" && rest.startsWith("/*")) emit(endOf(text, i + 2, "*/"), false);
    else if (rest === '"""' || (syntax === "python" && rest === "'''")) emit(endOf(text, i + 3, rest), true);
    else if (syntax === "csharp" && rest.startsWith('@"')) emit(endOfVerbatim(text, i + 2), true);
    else if (syntax === "rust" && c === "r" && /^r#*"/.test(text.slice(i, i + 40)) && !/\w/.test(text[i - 1] ?? " ")) emit(endOfRaw(text, i), true);
    else if (c === "`" && (syntax === "typescript" || syntax === "go")) emit(endOfString(text, i + 1, "`", syntax === "typescript"), true);
    else if (c === '"') emit(endOfString(text, i + 1, '"', true), true);
    else if (c === "'" && syntax === "rust") {
      const char = /^'(?:\\[^']*|[^'\\])'/.exec(text.slice(i, i + 12));
      if (char === null) {
        out.push(c);
        i += 1;
      } else emit(i + char[0].length, true);
    } else if (c === "'") emit(endOfString(text, i + 1, "'", true), true);
    else {
      out.push(c);
      i += 1;
    }
  }
  return out.join("");
}

function endOfVerbatim(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    if (text[i] === '"') {
      if (text[i + 1] === '"') i += 2;
      else return i + 1;
    } else i += 1;
  }
  return text.length;
}

function endOfRaw(text: string, start: number): number {
  const hashes = /^r(#*)"/.exec(text.slice(start, start + 40))?.[1] ?? "";
  return endOf(text, start + 2 + hashes.length, `"${hashes}`);
}
