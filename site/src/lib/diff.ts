// Words the `sdkloom diff` example in a language, from the parsed rule, path and level data in measured.json.
// A message is translated only when the English template for its rule gives back exactly the English message the CLI
// printed (so shapes with extras, such as "before existing fields", cannot be mistranslated); otherwise the English
// message is shown and marked lang="en". Rule codes, names and versions are never translated.

import { DEFAULT_LOCALE, type Locale, fmt, getMessages } from "../i18n";
import { en } from "../i18n/en";
import { measured } from "./site";

type Rules = typeof en.home.how.diff.rules;

/** A piece of text and whether it is English that was left untranslated on a page in another language. */
export interface Words {
  readonly text: string;
  readonly english: boolean;
}

interface Change {
  readonly rule: string;
  readonly path: string;
  readonly message: string;
}

/** Per rule: the template that says it, and which one is meant when the field or parameter is optional. */
const TEMPLATES: Readonly<Record<string, { readonly plain: keyof Rules; readonly optional?: keyof Rules }>> = {
  "FIELD-ADDED": { plain: "fieldAdded", optional: "fieldAddedOptional" },
  "FIELD-REMOVED": { plain: "fieldRemoved" },
  "FIELD-REQUIRED": { plain: "fieldRequired" },
  "FIELD-OPTIONAL": { plain: "fieldOptional" },
  "FIELD-NULLABLE": { plain: "fieldNullable" },
  "FIELD-NOT-NULLABLE": { plain: "fieldNotNullable" },
  "PARAM-ADDED": { plain: "paramAdded", optional: "paramAddedOptional" },
  "PARAM-REMOVED": { plain: "paramRemoved" },
  "PARAM-REQUIRED": { plain: "paramRequired" },
  "PARAM-OPTIONAL": { plain: "paramOptional" },
};

export function describeChange(change: Change, locale: Locale): Words {
  const english: Words = { text: change.message, english: locale !== DEFAULT_LOCALE };
  if (locale === DEFAULT_LOCALE) return english;
  const template = TEMPLATES[change.rule];
  if (template === undefined) return english;
  const key = change.message.endsWith("(optional)") && template.optional !== undefined ? template.optional : template.plain;
  const values = { name: change.path.split(".").at(-1) ?? change.path, path: change.path };
  if (fmt(en.home.how.diff.rules[key], values) !== change.message) return english;
  return { text: fmt(getMessages(locale).home.how.diff.rules[key], values), english: false };
}

/** "needs a major release (typescript minor, …): 0.1.0 → 0.2.0", in a language. */
export function describeVerdict(locale: Locale): Words {
  const english: Words = { text: measured.diff.verdict, english: locale !== DEFAULT_LOCALE };
  if (locale === DEFAULT_LOCALE) return english;
  const { bump, from, to } = measured.diff.release;
  const perLanguage = measured.diff.verdict.match(/\(([^)]*)\)/)?.[1];
  if (perLanguage === undefined || !(bump in en.home.how.diff.verdict)) return english;
  const verdicts = (messages: typeof en, words: Record<string, string>): string =>
    fmt(messages.home.how.diff.verdict[bump as keyof typeof en.home.how.diff.verdict], {
      levels: perLanguage.split(", ").map((part) => { const [language = "", level = ""] = part.split(" "); return `${language} ${words[level] ?? level}`; }).join(", "),
      from,
      to,
    });
  const reference = en;
  if (verdicts(reference, reference.home.how.levels) !== measured.diff.verdict) return english;
  const target = getMessages(locale);
  return { text: verdicts(target, target.home.how.levels), english: false };
}
