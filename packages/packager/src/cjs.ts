// ES modules as CommonJS, for the `require` side of a package's exports. The input is the SDK's JavaScript with types
// already stripped: static `import` and `export` statements only (no `import.meta`, no top-level `await`, no default
// exports), which is all the generators and kits write. Exports are getters, so a binding is live as in ES modules.

import { isTrivia, scan, statements, type Token } from "./scan.ts";

const PRELUDE = [
  '"use strict";',
  'Object.defineProperty(exports, "__esModule", { value: true });',
  "const __define = (target, getters) => { for (const name of Object.keys(getters)) Object.defineProperty(target, name, { enumerable: true, get: getters[name] }); };",
  'const __star = (target, source) => { for (const name of Object.keys(source)) if (name !== "default" && name !== "__esModule" && !Object.prototype.hasOwnProperty.call(target, name)) Object.defineProperty(target, name, { enumerable: true, get: () => source[name] }); };',
].join("\n");

const toCjsSpecifier = (literal: string): string => {
  const quote = literal[0] ?? '"';
  const value = literal.slice(1, -1);
  return /^\.{1,2}\//.test(value) ? `${quote}${value.replace(/\.js$/, ".cjs")}${quote}` : literal;
};

/** `a, b as c` of an import or export list as [imported, local] pairs. */
function names(tokens: readonly Token[]): [string, string][] {
  const list: Token[][] = [[]];
  for (const token of tokens) {
    if (token.text === ",") list.push([]);
    else list[list.length - 1]?.push(token);
  }
  return list
    .filter((item) => item.length > 0)
    .map((item): [string, string] => {
      const words = item.map((token) => token.text);
      const as = words.indexOf("as");
      return as === -1 ? [words[0] ?? "", words[0] ?? ""] : [words[0] ?? "", words[as + 1] ?? ""];
    });
}

const property = (name: string): string => (/^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

/** JavaScript written as an ES module, as CommonJS; relative `.js` specifiers become `.cjs`. */
export function toCommonJs(source: string, file = "module.js"): string {
  const all = scan(source).tokens;
  const getters: string[] = [];
  const edits: { readonly from: number; readonly to: number; readonly text: string }[] = [];
  let reexports = 0;
  const fail = (token: Token | undefined, message: string): never => {
    throw new Error(`${file}: cannot write CommonJS: ${message} (offset ${token?.start ?? 0})`);
  };
  for (const statement of statements(all)) {
    const tokens = statement.tokens.filter((token) => !isTrivia(token));
    const first = tokens[0];
    const last = statement.tokens[statement.tokens.length - 1];
    if (first === undefined || last === undefined) continue;
    const replace = (text: string): number => edits.push({ from: first.start, to: last.end, text });
    if (first.text === "import") {
      const from = tokens.findIndex((token) => token.text === "from" && token.kind === "name");
      const literal = from === -1 ? tokens[1] : tokens[from + 1];
      if (literal?.kind !== "string") fail(first, "an import without a module name");
      const target = `require(${toCjsSpecifier(literal?.text ?? "")})`;
      if (from === -1) replace(`${target};`);
      else if (tokens[1]?.text === "*") replace(`const ${tokens[3]?.text ?? ""} = ${target};`);
      else if (tokens[1]?.text === "{") {
        const pairs = names(tokens.slice(2, tokens.findIndex((token) => token.text === "}")));
        replace(pairs.length === 0 ? `${target};` : `const { ${pairs.map(([imported, local]) => (imported === local ? imported : `${imported}: ${local}`)).join(", ")} } = ${target};`);
      } else fail(first, "default imports are not supported");
      continue;
    }
    if (first.text !== "export") continue;
    const second = tokens[1];
    if (second?.text === "default") fail(second, "export default is not supported");
    if (second?.text === "*") {
      const as = tokens[2]?.text === "as";
      const literal = tokens[as ? 5 : 3];
      const target = `require(${toCjsSpecifier(literal?.text ?? "")})`;
      if (as) {
        const name = tokens[3]?.text ?? "";
        reexports += 1;
        replace(`const __re${reexports} = ${target};`);
        getters.push(`${JSON.stringify(name)}: () => __re${reexports}`);
      } else replace(`__star(exports, ${target});`);
    } else if (second?.text === "{") {
      const close = tokens.findIndex((token) => token.text === "}");
      const pairs = names(tokens.slice(2, close));
      const literal = tokens[close + 2];
      if (tokens[close + 1]?.text === "from") {
        reexports += 1;
        replace(`const __re${reexports} = require(${toCjsSpecifier(literal?.text ?? "")});`);
        pairs.forEach(([imported, exported]) => getters.push(`${JSON.stringify(exported)}: () => __re${reexports}${property(imported)}`));
      } else {
        replace("");
        pairs.forEach(([local, exported]) => getters.push(`${JSON.stringify(exported)}: () => ${local}`));
      }
    } else {
      // export [async] function name / class name / const|let|var name: the declaration stays, the export moves to a getter.
      edits.push({ from: first.start, to: second?.start ?? first.end, text: "" });
      const at = ["async"].includes(second?.text ?? "") ? 3 : 2;
      const star = tokens[at - 1]?.text === "function" && tokens[at]?.text === "*";
      const nameToken = tokens[star ? at + 1 : at];
      if (!["function", "class", "const", "let", "var", "async"].includes(second?.text ?? "") || nameToken?.kind !== "name") fail(first, "an export this transform does not know");
      getters.push(`${JSON.stringify(nameToken?.text ?? "")}: () => ${nameToken?.text ?? ""}`);
    }
  }
  let output = "";
  let position = 0;
  for (const edit of [...edits].sort((a, b) => a.from - b.from)) {
    output += source.slice(position, edit.from) + edit.text;
    position = edit.to;
  }
  output += source.slice(position);
  return `${PRELUDE}\n${getters.length === 0 ? "" : `__define(exports, { ${getters.join(", ")} });\n`}${output}`;
}
