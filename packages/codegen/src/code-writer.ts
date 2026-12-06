// A small, deterministic code writer: LF line endings, no trailing whitespace,
// at most one blank line in a row, and exactly one trailing newline.

export interface CodeWriter {
  /** Writes one line at the current indentation. Call without text for a blank line. */
  line(text?: string): CodeWriter;
  /** Writes the lines produced by `body` one indentation level deeper. */
  indent(body: (writer: CodeWriter) => void): CodeWriter;
  toString(): string;
}

export interface CodeWriterOptions {
  /** One indentation unit. Defaults to two spaces. */
  readonly indent?: string;
}

const DEFAULT_INDENT = "  ";
/** Every character a supported language treats as a line terminator: C# also ends comments at NEL, U+2028 and U+2029. */
export const LINE_BREAK = /[\r\n\u0085\u2028\u2029]/;

/** Splits text at every line terminator, so a doc string from an API description never reaches `line` unsplit. */
export function splitLines(text: string): string[] {
  return text.split(/\r\n|[\r\n\u0085\u2028\u2029]/);
}

/** Writes text one line at a time at the current indentation. */
export function writeText(writer: CodeWriter, text: string): void {
  splitLines(text).forEach((line) => writer.line(line));
}

function render(lines: readonly string[]): string {
  const kept = lines.filter((line, index) => line !== "" || (index > 0 && lines[index - 1] !== ""));
  const start = kept.findIndex((line) => line !== "");
  if (start === -1) return "";
  const end = kept.findLastIndex((line) => line !== "");
  return `${kept.slice(start, end + 1).join("\n")}\n`;
}

export function createCodeWriter(options: CodeWriterOptions = {}): CodeWriter {
  const unit = options.indent ?? DEFAULT_INDENT;
  const lines: string[] = [];

  const writerAt = (depth: number): CodeWriter => {
    const writer: CodeWriter = {
      line(text = "") {
        if (LINE_BREAK.test(text)) {
          throw new Error(`code writer lines must not contain line breaks: ${JSON.stringify(text)}`);
        }
        const trimmed = text.trimEnd();
        lines.push(trimmed === "" ? "" : `${unit.repeat(depth)}${trimmed}`);
        return writer;
      },
      indent(body) {
        body(writerAt(depth + 1));
        return writer;
      },
      toString() {
        return render(lines);
      },
    };
    return writer;
  };

  return writerAt(0);
}
