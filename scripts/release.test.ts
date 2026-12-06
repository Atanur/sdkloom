import { test } from "node:test";
import assert from "node:assert/strict";
import { changelogSection, isNewer, nextVersion, onlyBumpFiles, onlyWebsite, prependChangelog, releaseCommitVersion, withVersion } from "./release.ts";

test("the next version follows the bump, and an explicit one must be newer", () => {
  assert.equal(nextVersion("0.1.0", "patch"), "0.1.1");
  assert.equal(nextVersion("0.1.3", "minor"), "0.2.0");
  assert.equal(nextVersion("0.9.1", "major"), "1.0.0");
  assert.equal(nextVersion("0.1.0", "0.3.0"), "0.3.0");
  assert.throws(() => nextVersion("0.2.0", "0.1.9"), /not newer/);
  assert.throws(() => nextVersion("0.2.0", "0.2.0"), /not newer/);
  assert.throws(() => nextVersion("0.2.0", "soon"), /not a version/);
});

test("the changelog groups conventional commits and leaves release commits out", () => {
  const section = changelogSection("0.2.0", "2026-12-07", [
    "feat: parse sdkloom init --targets (#8)",
    "fix(cli): a Go module path ending in /v3 builds",
    "docs: install with npx",
    "chore: release v0.1.0",
    "a subject without a type",
  ]);
  assert.equal(
    section,
    [
      "## 0.2.0 (2026-12-07)",
      "",
      "### Features",
      "",
      "- parse sdkloom init --targets (#8)",
      "",
      "### Fixes",
      "",
      "- a Go module path ending in /v3 builds",
      "",
      "### Other",
      "",
      "- install with npx",
      "- a subject without a type",
      "",
    ].join("\n"),
  );
  assert.equal(changelogSection("0.2.1", "2026-12-08", ["chore: release v0.2.0"]), "## 0.2.1 (2026-12-08)\n\nNo changes.\n");
});

test("a new section goes right under the heading", () => {
  assert.equal(prependChangelog("", "## 0.1.0 (d)\n\nx\n"), "# Changelog\n\n## 0.1.0 (d)\n\nx\n");
  assert.equal(prependChangelog("# Changelog\n\n## 0.1.0 (d)\n\nx\n", "## 0.2.0 (e)\n\ny\n"), "# Changelog\n\n## 0.2.0 (e)\n\ny\n\n## 0.1.0 (d)\n\nx\n");
});

test("the version constant is rewritten in place", () => {
  assert.equal(withVersion('// x\nexport const SDKLOOM_VERSION = "0.1.0";\n', "0.2.0"), '// x\nexport const SDKLOOM_VERSION = "0.2.0";\n');
  assert.throws(() => withVersion("nothing here", "0.2.0"), /not found/);
});

test("the changelog is for users of sdkloom: website commits are left out", () => {
  const section = changelogSection("0.2.0", "2026-12-07", [
    "feat(site): one /sitemap.xml with each page's last-changed day",
    "fix(site): braces in the case study were read as an expression",
    "docs(site): measured numbers after the new scenarios",
    "feat: t.oneOf for fields of one of several JSON kinds",
  ]);
  assert.equal(section, "## 0.2.0 (2026-12-07)\n\n### Features\n\n- t.oneOf for fields of one of several JSON kinds\n");
});

test("a commit that only changes the website is not a change to sdkloom", () => {
  assert.equal(onlyWebsite(["site/src/pages/index.astro", "site/public/og.png"]), true);
  assert.equal(onlyWebsite(["site/src/pages/index.astro", "README.md"]), false);
  assert.equal(onlyWebsite(["packages/cli/src/run.ts"]), false);
  assert.equal(onlyWebsite([]), false);
});

test("a run that stopped after the bump is recognised: the changed files are exactly the bump's", () => {
  const bump = ["packages/cli/src/kits.ts", ".claude-plugin/plugin.json", "CHANGELOG.md", "examples/payments/sdkloom.lock.json", "examples/petstore/sdkloom.lock.json"];
  assert.equal(onlyBumpFiles(bump), true);
  assert.equal(onlyBumpFiles([...bump, "README.md"]), false);
  assert.equal(onlyBumpFiles(["examples/payments/sdk/index.ts"]), false);
  assert.equal(onlyBumpFiles([]), false);
});

test("a run that stopped before the tag is recognised from the release commit", () => {
  assert.equal(releaseCommitVersion("chore: release v0.2.0"), "0.2.0");
  assert.equal(releaseCommitVersion("chore: release v0.2.0 again"), undefined);
  assert.equal(releaseCommitVersion("fix: release notes"), undefined);
});

test("versions are compared by number, not by text", () => {
  assert.equal(isNewer("0.2.0", "0.1.0"), true);
  assert.equal(isNewer("0.10.0", "0.9.0"), true);
  assert.equal(isNewer("1.0.0", "0.99.99"), true);
  assert.equal(isNewer("0.2.0", "0.2.0"), false);
  assert.equal(isNewer("0.1.9", "0.2.0"), false);
});
