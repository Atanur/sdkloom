// .sdkloomignore: files of the author's own that a build keeps. A pattern list in the gitignore style, kept small:
//   # comment        blank lines and lines starting with # are skipped
//   *, ?           match inside one path segment; ** matches across segments
//   name           without a slash it matches that name at any depth, and everything below a directory of that name
//   dir/name, /x   with a slash (or a leading one) it is anchored at the root of the file's directory
//   dir/           matches what is below the directory dir
//   !pattern       takes a path out again; the last matching line wins

export const IGNORE_FILE = ".sdkloomignore";

export interface IgnoreRule {
  readonly negate: boolean;
  readonly regex: RegExp;
}

const SPECIAL = /[.+^${}()|[\]\\]/g;

function globToSource(glob: string): string {
  let source = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index] as string;
    if (char === "*" && glob[index + 1] === "*") {
      if (glob[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(SPECIAL, "\\$&");
  }
  return source;
}

function compileLine(raw: string): IgnoreRule | undefined {
  let line = raw.trim();
  if (line === "" || line.startsWith("#")) return undefined;
  const negate = line.startsWith("!");
  if (negate) line = line.slice(1);
  const directory = line.endsWith("/");
  if (directory) line = line.slice(0, -1);
  const anchored = line.startsWith("/") || line.includes("/");
  if (line.startsWith("/")) line = line.slice(1);
  if (line === "") return undefined;
  const body = globToSource(line);
  const head = anchored ? "^" : "^(?:.*/)?";
  const tail = directory ? "/.*$" : "(?:/.*)?$";
  return { negate, regex: new RegExp(`${head}${body}${tail}`) };
}

/** The rules of a .sdkloomignore text; CRLF and LF line ends are the same. */
export function parseIgnore(text: string): readonly IgnoreRule[] {
  return text
    .split(/\r?\n/)
    .map(compileLine)
    .filter((rule): rule is IgnoreRule => rule !== undefined);
}

/** Whether `path` (relative, "/"-separated) is kept: the last rule that matches it decides. */
export function isIgnored(rules: readonly IgnoreRule[], path: string): boolean {
  let ignored = false;
  for (const rule of rules) if (rule.regex.test(path)) ignored = !rule.negate;
  return ignored;
}
