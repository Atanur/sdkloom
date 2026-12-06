// The /migrate/ page. English is the source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts, pt-br.ts,
// de.ts in this folder) must have exactly this shape. Code, commands, identifiers and numbers are not translated.

export const messages = {
  title: "Migrate an existing SDK to sdkloom",
  description: "A step-by-step skill for AI coding agents (and people) that moves an SDK you already ship into sdkloom: same package and method names, proven by scenarios, with every user-facing difference written down.",
  crumbHome: "Home",
  crumb: "Migrate",
  kicker: "Migrate",
  heading: "Bring the SDK you already ship",
  lede: "The migrate-to-sdkloom skill is a plain Markdown guide your coding agent can follow: Claude Code, Codex, Cursor or any agent that reads files. It works as a checklist for people too.",
  giveTitle: "Give it to your agent",
  giveDesc: "Point the agent at the skill, or install it as a Claude Code skill.",
  promptTitle: "prompt",
  installTitle: "Claude Code: install the skill",
  stepsTitle: "Seven steps",
  /** `{n}` is the step number. */
  stepLabel: "Step {n}",
  steps: [
    { title: "Inventory", text: "Every public method, model, auth flow, retry and helper of the existing SDKs, in one table." },
    { title: "Define", text: "sdkloom import openapi if you have a spec; otherwise the feature map turns each SDK feature into a line of definition. Same package names, same method names." },
    { title: "Move behaviour", text: "Recipes for auth and retries, middleware for the rest, logic() for business rules. Native custom/ files only when nothing else fits." },
    { title: "Prove it", text: "Scenarios from real calls (sdkloom record), your tests ported once, sdkloom contract against staging." },
    { title: "Compare", text: "The old public API next to the new one, per language. Each difference removed or written down for users." },
    { title: "Release", text: "Tag the old version, then sdkloom diff, version, verify and publish --dry-run." },
    { title: "Report gaps", text: "Anything sdkloom could not express becomes a drafted issue or a pull request." },
  ],
  readSkill: "Read the skill",
  featureMap: "Feature map",
  reportingGaps: "Reporting gaps",
  gapsTitle: "When sdkloom is missing something",
  gapsLede: "Every migration finds something. The skill classifies the gap (bug, subset limit, importer gap, missing feature), reduces it to the smallest definition that shows it, checks it is not reported yet, and drafts an issue with the SDK gap template. You decide whether to post it; a fix lands when its scenario passes in all six languages.",
  issueTemplates: "Issue templates",
};

export type Messages = typeof messages;
