// Reads the matrix `sdkloom test` prints: which column shows what for a case. Columns depend on the runtimes installed.

/** Column label → cell ("✓", "✗", "n/a", "–") for the row of one case. */
export function cells(lines: readonly string[], id: string): Map<string, string> {
  const index = lines.findIndex((line) => line.split(/\s+/)[0] === id);
  if (index === -1) return new Map();
  let header = index - 1;
  while (header >= 0 && !(lines[header] ?? "").startsWith(" ")) header -= 1;
  const labels = (lines[header] ?? "").trim().split(/\s+/);
  const values = (lines[index] ?? "").trim().split(/\s+/).slice(1);
  return new Map(labels.map((label, column) => [label, values[column] ?? ""]));
}

/** The case passed on every column of the language whose runtime is installed, and ran on at least one. */
export function passedIn(lines: readonly string[], id: string, language: string): boolean {
  const mine = [...cells(lines, id)].filter(([label]) => label === language || label.startsWith(`${language}@`)).map(([, cell]) => cell);
  return mine.includes("✓") && mine.every((cell) => cell === "✓" || cell === "–");
}

export function failedIn(lines: readonly string[], id: string, language: string): boolean {
  const mine = [...cells(lines, id)].filter(([label]) => label === language || label.startsWith(`${language}@`)).map(([, cell]) => cell);
  return mine.includes("✗") && mine.every((cell) => cell === "✗" || cell === "–");
}
