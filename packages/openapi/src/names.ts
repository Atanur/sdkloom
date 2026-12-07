// Names for imported definitions: identifiers from free text, quoted keys, string literals.

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Words of a name, split at non-alphanumerics and at lower-to-upper case changes. */
function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "");
}

/** "swagger petstore" → "SwaggerPetstore"; a leading digit gets an underscore. */
export function pascal(text: string): string {
  const joined = words(text)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
  const name = joined === "" ? "Unnamed" : joined;
  return /^[0-9]/.test(name) ? `_${name}` : name;
}

/** "get-pet-by-id" → "getPetById". */
export function camel(text: string): string {
  const name = pascal(text);
  return name.startsWith("_") ? name : name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * The name a parameter has in code: a plain name stays as it is, a snake_case, kebab-case or otherwise punctuated one
 * becomes camelCase (`per_page` → "perPage", `x-request-id` → "xRequestId"); the original stays its wire name.
 */
export function parameterName(wire: string): string {
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(wire) || words(wire).length === 0) return wire;
  const name = camel(wire);
  return IDENTIFIER.test(name) ? name : wire;
}

/** A JavaScript string literal. */
export function str(text: string): string {
  return JSON.stringify(text);
}

/** An object key: bare when it is an identifier, quoted otherwise; __proto__ is computed so it stays a field. */
export function key(name: string): string {
  if (name === "__proto__") return `[${str(name)}]`;
  return IDENTIFIER.test(name) ? name : str(name);
}

/** Text from the document made safe for a // comment: line breaks (including U+2028/U+2029) become spaces. */
export function commentText(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, " ");
}

/** A name not in `taken`, made unique with a number; the result is added to `taken`. */
export function unique(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let index = 2; taken.has(candidate); index += 1) candidate = `${name}${index}`;
  taken.add(candidate);
  return candidate;
}
