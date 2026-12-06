// Naming rules of `sdkloom compare`: one comparable form for getPayment, get_payment, GetPayment and GetPaymentAsync,
// and a similarity score for possible renames. Imported by compare.ts.

/** Splits an identifier into lower-case words: camelCase, PascalCase, snake_case, SCREAMING_CASE and acronyms. */
export function words(identifier: string): string[] {
  return identifier
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
}

/** The comparable form of a name; a trailing "Async" (C#, Rust, Java naming) is dropped unless it is the whole name. */
export function normalizeName(identifier: string): string {
  const parts = words(identifier);
  if (parts.length > 1 && parts[parts.length - 1] === "async") parts.pop();
  return parts.join("");
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** 0..1: the better of character similarity and shared-word similarity of two names (any naming convention). */
export function similarity(a: string, b: string): number {
  const left = normalizeName(a);
  const right = normalizeName(b);
  const longest = Math.max(left.length, right.length);
  const characters = longest === 0 ? 0 : 1 - editDistance(left, right) / longest;
  const leftWords = new Set(words(a));
  const rightWords = new Set(words(b));
  const shared = [...leftWords].filter((word) => rightWords.has(word)).length;
  const sharedWords = leftWords.size + rightWords.size === 0 ? 0 : (2 * shared) / (leftWords.size + rightWords.size);
  return Math.max(characters, sharedWords);
}
