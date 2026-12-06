// Releases sdkloom from this machine, by hand: `npm run release -- <patch|minor|major|x.y.z> [--dry-run] [--skip-verify]`.
//
//   prepare   main, clean, up to date; logged in to npm and gh; the next version and its changelog from the commits
//   bump      SDKLOOM_VERSION, .claude-plugin/plugin.json, CHANGELOG.md; rebuild the examples (their locks name it)
//   verify    npm run verify, every language on every supported runtime
//   tag       commit "chore: release vX.Y.Z" and tag vX.Y.Z
//   publish   pack, then npm publish @sdkloom/core and sdkloom (npm asks you to confirm in the browser)
//   push      main and the tag; a GitHub release with the changelog
//   site      deploy sdkloom.atanur.dev and tell IndexNow
//
// Running the same command again after a failure continues where it stopped: after the bump (the working tree holds
// exactly the bump's files), after the release commit (no tag yet) or after the tag; every publishing step checks what
// is already done. --dry-run changes nothing: it shows the version and changelog, runs the quick checks and packs the
// tarballs, or says which step it would continue from.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const VERSION_FILE = join(ROOT, "packages", "cli", "src", "kits.ts");
const PLUGIN_FILE = join(ROOT, ".claude-plugin", "plugin.json");
const CHANGELOG = join(ROOT, "CHANGELOG.md");
const EXAMPLES = ["examples/petstore", "examples/payments", "examples/openapi-shop"];
const SITE_HOST = "sdkloom.atanur.dev";
const SITE = `https://${SITE_HOST}`;

export type Bump = "patch" | "minor" | "major";

/** 0.1.0 + minor → 0.2.0; an explicit version must be newer than the current one. */
export function nextVersion(current: string, request: string): string {
  const parse = (version: string): [number, number, number] => {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (match === null) throw new Error(`not a version: ${version}`);
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const [major, minor, patch] = parse(current);
  if (request === "major") return `${major + 1}.0.0`;
  if (request === "minor") return `${major}.${minor + 1}.0`;
  if (request === "patch") return `${major}.${minor}.${patch + 1}`;
  const [a, b, c] = parse(request);
  if (a < major || (a === major && (b < minor || (b === minor && c <= patch)))) throw new Error(`${request} is not newer than ${current}`);
  return request;
}

/** Whether `a` is a newer version than `b` (both x.y.z). */
export function isNewer(a: string, b: string): boolean {
  const parse = (version: string): number[] => {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (match === null) throw new Error(`not a version: ${version}`);
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const [x = 0, y = 0, z = 0] = parse(a);
  const [p = 0, q = 0, r = 0] = parse(b);
  return x !== p ? x > p : y !== q ? y > q : z > r;
}

/** The files a version bump changes: the version, the plugin manifest, the changelog and the examples' locks. */
export function onlyBumpFiles(files: readonly string[]): boolean {
  const allowed = new Set(["packages/cli/src/kits.ts", ".claude-plugin/plugin.json", "CHANGELOG.md"]);
  return files.length > 0 && files.every((file) => allowed.has(file) || /^examples\/[^/]+\/sdkloom\.lock\.json$/.test(file));
}

/** "chore: release v0.2.0" → "0.2.0": the release commit a failed run left without its tag. */
export function releaseCommitVersion(subject: string): string | undefined {
  return /^chore: release v(\d+\.\d+\.\d+)$/.exec(subject)?.[1];
}

const SECTIONS: readonly (readonly [string, string])[] = [
  ["feat", "Features"],
  ["fix", "Fixes"],
  ["perf", "Performance"],
];

/**
 * A CHANGELOG section from conventional commit subjects. The changelog is for people who use sdkloom: release commits
 * and the website's own commits (scope "site") are left out; other types go under "Other".
 */
export function changelogSection(version: string, date: string, subjects: readonly string[]): string {
  const groups = new Map<string, string[]>();
  for (const subject of subjects) {
    if (/^chore: release v/.test(subject) || /^\w+\(site\)!?:/.test(subject)) continue;
    const match = /^(\w+)(?:\([^)]*\))?!?:\s*(.+)$/.exec(subject);
    const type = match?.[1] ?? "";
    const title = SECTIONS.find(([key]) => key === type)?.[1] ?? "Other";
    const list = groups.get(title) ?? [];
    list.push(match?.[2] ?? subject);
    groups.set(title, list);
  }
  const order = [...SECTIONS.map(([, title]) => title), "Other"];
  const body = order.filter((title) => groups.has(title)).map((title) => `### ${title}\n\n${(groups.get(title) ?? []).map((line) => `- ${line}`).join("\n")}`);
  return `## ${version} (${date})\n\n${body.length > 0 ? body.join("\n\n") : "No changes."}\n`;
}

/** The changelog with a new section after its heading. */
export function prependChangelog(existing: string, section: string): string {
  const heading = "# Changelog\n";
  const rest = existing.startsWith(heading) ? existing.slice(heading.length).replace(/^\n+/, "") : existing;
  return `${heading}\n${section}${rest === "" ? "" : `\n${rest}`}`;
}

/** The SDKLOOM_VERSION line, rewritten. */
export function withVersion(source: string, version: string): string {
  const updated = source.replace(/export const SDKLOOM_VERSION = "[^"]+";/, `export const SDKLOOM_VERSION = "${version}";`);
  if (updated === source && !source.includes(`SDKLOOM_VERSION = "${version}"`)) throw new Error("SDKLOOM_VERSION not found");
  return updated;
}

// ---- running things

function sh(command: string, args: readonly string[], options: { cwd?: string; quiet?: boolean } = {}): { ok: boolean; out: string } {
  const cwd = options.cwd ?? ROOT;
  if (options.quiet === true) {
    const result = spawnSync(command, args, { cwd, encoding: "utf8" });
    return { ok: result.status === 0, out: result.stdout.trim() };
  }
  return { ok: spawnSync(command, args, { cwd, stdio: "inherit" }).status === 0, out: "" };
}

function must(label: string, command: string, args: readonly string[], cwd?: string): void {
  console.log(`\n▶ ${label}`);
  if (!sh(command, args, cwd === undefined ? {} : { cwd }).ok) throw new Error(`${label} failed`);
}

function git(...args: string[]): string {
  return sh("git", args, { quiet: true }).out;
}

function currentVersion(): string {
  const match = /SDKLOOM_VERSION = "([^"]+)"/.exec(readFileSync(VERSION_FILE, "utf8"));
  if (match?.[1] === undefined) throw new Error("SDKLOOM_VERSION not found");
  return match[1];
}

function onNpm(name: string, version: string): boolean {
  return sh("npm", ["view", `${name}@${version}`, "version"], { quiet: true }).out === version;
}

function waitForNpm(name: string, version: string): void {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (onNpm(name, version)) return;
    spawnSync("sleep", ["10"], { stdio: "inherit" });
  }
  throw new Error(`${name}@${version} did not appear on npm within 5 minutes; run the release again to continue`);
}

function preflight(): void {
  console.log("▶ preflight");
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== "main") throw new Error("release from main");
  if (git("status", "--porcelain", "--untracked-files=no") !== "") throw new Error("commit or stash your changes first");
  sh("git", ["fetch", "--quiet", "origin", "main", "--tags"], { quiet: true });
  if (git("rev-parse", "HEAD") !== git("rev-parse", "origin/main")) throw new Error("main is not the same as origin/main: pull or push first");
  if (!sh("npm", ["whoami"], { quiet: true }).ok) throw new Error("log in to npm first: npm login");
  if (!sh("gh", ["auth", "status"], { quiet: true }).ok) throw new Error("log in to GitHub first: gh auth login");
}

/** Whether every file a commit changed is in the website (site/): that is not a change to sdkloom. */
export function onlyWebsite(files: readonly string[]): boolean {
  return files.length > 0 && files.every((file) => file.startsWith("site/"));
}

function subjectsSinceLastTag(): readonly string[] {
  const last = git("describe", "--tags", "--abbrev=0", "--match", "v*");
  const range = last === "" ? "HEAD" : `${last}..HEAD`;
  // One block per commit: its subject, then the files it changed.
  const log = git("log", range, "--no-merges", "--name-only", "--pretty=format:%x00%s");
  return log
    .split("\0")
    .filter((block) => block !== "")
    .flatMap((block) => {
      const [subject = "", ...files] = block.split("\n").filter((line) => line !== "");
      return onlyWebsite(files) ? [] : [subject];
    });
}

function indexNowKey(): string | undefined {
  return readdirSync(join(ROOT, "site", "public")).find((file) => /^[0-9a-f]{32}\.txt$/.test(file))?.replace(/\.txt$/, "");
}

function bump(version: string, section: string): void {
  console.log(`\n▶ bump to ${version}`);
  writeFileSync(VERSION_FILE, withVersion(readFileSync(VERSION_FILE, "utf8"), version));
  const plugin = JSON.parse(readFileSync(PLUGIN_FILE, "utf8")) as Record<string, unknown>;
  writeFileSync(PLUGIN_FILE, `${JSON.stringify({ ...plugin, version }, null, 2)}\n`);
  writeFileSync(CHANGELOG, prependChangelog(existsSync(CHANGELOG) ? readFileSync(CHANGELOG, "utf8") : "", section));
  for (const dir of EXAMPLES) must(`${dir}: build (the lock names the sdkloom version)`, process.execPath, ["../../packages/cli/src/main.ts", "build"], join(ROOT, dir));
}

function publishAndShip(version: string, notes: string): void {
  const tag = `v${version}`;
  must("pack the npm packages", process.execPath, ["scripts/pack-npm.ts"]);
  for (const [name, file] of [["@sdkloom/core", `sdkloom-core-${version}.tgz`], ["sdkloom", `sdkloom-${version}.tgz`]] as const) {
    if (onNpm(name, version)) {
      console.log(`\n✓ ${name}@${version} is already on npm`);
      continue;
    }
    must(`publish ${name}@${version} (confirm in the browser)`, "npm", ["publish", `./dist-npm/${file}`, "--access", "public", "--auth-type=web"]);
    waitForNpm(name, version);
  }
  must("push main and the tag", "git", ["push", "origin", "main", tag]);
  if (sh("gh", ["release", "view", tag], { quiet: true }).ok) {
    console.log(`\n✓ the GitHub release ${tag} exists`);
  } else {
    const file = join(mkdtempSync(join(tmpdir(), "sdkloom-release-")), "notes.md");
    writeFileSync(file, `${notes}\nInstall: \`npx sdkloom@${version}\` or \`npm install --save-dev sdkloom@${version} @sdkloom/core@${version}\`.\n`);
    must("GitHub release", "gh", ["release", "create", tag, "--title", tag, "--notes-file", file, "--verify-tag"]);
  }
  must("deploy the website", "npm", ["run", "deploy"], join(ROOT, "site"));
  const key = indexNowKey();
  if (key !== undefined) {
    const body = JSON.stringify({ host: SITE_HOST, key, keyLocation: `${SITE}/${key}.txt`, urlList: [`${SITE}/`, `${SITE}/start/`, `${SITE}/llms.txt`] });
    sh("curl", ["-s", "-o", "/dev/null", "-X", "POST", "https://api.indexnow.org/indexnow", "-H", "content-type: application/json; charset=utf-8", "-d", body], { quiet: true });
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const skipVerify = args.includes("--skip-verify");
  const request = args.find((arg) => !arg.startsWith("--"));
  const current = currentVersion();

  // Running again after a failure, wherever the last run stopped. The steps are in order: bump, verify, commit, tag,
  // then publishing; each resume picks up at the first step that is not done.
  const notesOf = (version: string): string => (readFileSync(CHANGELOG, "utf8").split(/\n(?=## )/).find((part) => part.startsWith(`## ${version} `)) ?? "").trim();
  // Changed tracked files (staged or not), by name; `git status` prefixes each with a code that the helper's trim breaks.
  const status = git("diff", "--name-only", "HEAD").split("\n").filter((line) => line !== "");
  const lastTag = git("describe", "--tags", "--abbrev=0", "--match", "v*").replace(/^v/, "");
  const tagged = (version: string): boolean => git("tag", "--list", `v${version}`) !== "";

  // The tag is on HEAD: only publishing remains.
  if (git("tag", "--points-at", "HEAD").split("\n").includes(`v${current}`)) {
    console.log(`continuing the release of ${current}`);
    if (dryRun) return console.log(`\n✔ dry run: would publish, push, release and deploy ${current}`);
    publishAndShip(current, notesOf(current));
    console.log(`\n✔ sdkloom ${current} is released`);
    return;
  }
  // The release commit exists but the tag does not (the run stopped between them).
  const committed = releaseCommitVersion(git("log", "-1", "--pretty=%s"));
  if (committed !== undefined && status.length === 0 && !tagged(committed)) {
    console.log(`continuing the release of ${committed}: tagging the release commit`);
    if (dryRun) return console.log(`\n✔ dry run: would tag v${committed}, then publish, push, release and deploy`);
    must("tag", "git", ["tag", "-a", `v${committed}`, "-m", `sdkloom ${committed}`]);
    publishAndShip(committed, notesOf(committed));
    console.log(`\n✔ sdkloom ${committed} is released`);
    return;
  }
  // The version is bumped but not committed (verify failed or was interrupted): the working tree holds exactly the bump.
  if (lastTag !== "" && status.length > 0 && onlyBumpFiles(status) && isNewer(current, lastTag)) {
    console.log(`continuing the release of ${current}: the version is already bumped`);
    if (dryRun) return console.log(`\n✔ dry run: would verify, commit, tag v${current}, then publish, push, release and deploy`);
    if (skipVerify) console.log("\n! skipping npm run verify (--skip-verify)");
    else must("npm run verify (every language, every runtime)", "npm", ["run", "verify"]);
    must("commit the release", "git", ["commit", "-am", `chore: release v${current}`]);
    must("tag", "git", ["tag", "-a", `v${current}`, "-m", `sdkloom ${current}`]);
    publishAndShip(current, notesOf(current));
    console.log(`\n✔ sdkloom ${current} is released: https://www.npmjs.com/package/sdkloom/v/${current}`);
    return;
  }
  if (request === undefined) throw new Error("usage: npm run release -- <patch|minor|major|x.y.z> [--dry-run] [--skip-verify]");

  preflight();
  const version = nextVersion(current, request);
  const section = changelogSection(version, new Date().toISOString().slice(0, 10), subjectsSinceLastTag());
  console.log(`\nsdkloom ${current} → ${version}\n\n${section}`);

  if (dryRun) {
    must("quick checks", "npm", ["run", "--silent", "check:pr"]);
    must("pack the npm packages (current version)", process.execPath, ["scripts/pack-npm.ts", "--out", mkdtempSync(join(tmpdir(), "sdkloom-dry-"))]);
    console.log("\n✔ dry run: nothing was changed, committed, published or deployed");
    return;
  }

  bump(version, section);
  if (skipVerify) console.log("\n! skipping npm run verify (--skip-verify)");
  else must("npm run verify (every language, every runtime)", "npm", ["run", "verify"]);
  must("commit the release", "git", ["commit", "-am", `chore: release v${version}`]);
  must("tag", "git", ["tag", "-a", `v${version}`, "-m", `sdkloom ${version}`]);
  publishAndShip(version, section.trim());
  console.log(`\n✔ sdkloom ${version} is released: https://www.npmjs.com/package/sdkloom/v/${version}`);
}

if (import.meta.main) {
  try {
    main();
  } catch (error: unknown) {
    console.error(`\n✖ ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
