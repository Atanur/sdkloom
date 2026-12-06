// Build-time guard: the English prose in this folder and in ../languages/en.ts repeats what src/lib/site.ts LANGUAGES
// holds (other pages read LANGUAGES). Both must say the same, so the two cannot drift. Not a locale file: pages.ts skips it.

import { LANGUAGES } from "@/lib/site";
import { messages as langMessages } from "./en";
import { messages as indexMessages } from "../languages/en";

export function assertEnglishMatchesSite(): void {
  for (const language of LANGUAGES) {
    const key = language.key as keyof typeof langMessages.languages;
    const mine = langMessages.languages[key];
    const index = indexMessages.items[key];
    const differences = [
      mine.registry !== language.registry && "registry",
      mine.runtimes !== language.runtimes && "runtimes",
      mine.http !== language.http && "http",
      mine.tests !== language.tests && "tests",
      JSON.stringify(mine.idioms) !== JSON.stringify(language.idioms) && "idioms",
      index.registry !== language.registry && "index registry",
      index.runtimes !== language.runtimes && "index runtimes",
    ].filter((item): item is string => item !== false);
    if (differences.length > 0) throw new Error(`languages: the English messages differ from site.ts LANGUAGES for ${language.key}: ${differences.join(", ")}`);
  }
}
