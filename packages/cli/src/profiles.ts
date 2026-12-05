// A kit's version lines from kits/<lang>/versions.json: the default package and the variants below its range.
// Each line names the versions it is tested on, the strategies the generator uses and the kit files it leaves out.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkVersionPolicy, type VersionLine, type VersionNote, type VersionPolicy } from "@sdkloom/kit";

export interface KitProfile {
  /** "default", or the variant name, e.g. "jdk8". */
  readonly name: string;
  readonly range: string;
  readonly test: readonly string[];
  readonly strategies: Readonly<Record<string, string>>;
  /** Runtime files left out of this line, relative to the kit's runtime directory. */
  readonly exclude: readonly string[];
}

export const DEFAULT_PROFILE = "default";

function profile(name: string, line: VersionLine): KitProfile {
  return { name, range: line.range, test: line.test, strategies: line.strategies ?? {}, exclude: line.exclude ?? [] };
}

/** The default line and the variants of the kit in kitDir; a kit without versions.json has a default line only. */
export interface KitProfiles {
  readonly base: KitProfile;
  readonly variants: ReadonlyMap<string, KitProfile>;
  /** Version → what `sdkloom doctor` says about it, e.g. its end of life. */
  readonly notes: ReadonlyMap<string, VersionNote>;
}

export function kitProfiles(kitDir: string, supports: string): KitProfiles {
  const path = join(kitDir, "versions.json");
  if (!existsSync(path)) return { base: { name: DEFAULT_PROFILE, range: supports, test: [], strategies: {}, exclude: [] }, variants: new Map(), notes: new Map() };
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  const issues = checkVersionPolicy(value);
  if (issues.length > 0) throw new Error(`${path} is invalid: ${issues.join("; ")}`);
  const policy = value as VersionPolicy;
  return {
    base: profile(DEFAULT_PROFILE, policy.default),
    variants: new Map(Object.entries(policy.variants ?? {}).map(([name, line]) => [name, profile(name, line)])),
    notes: new Map(Object.entries(policy.notes ?? {})),
  };
}

/** Whether a kit file (or its test, "<Name>Test.java" / "test_<name>.py") belongs to the profile; paths may be absolute. */
export function included(profile: KitProfile, path: string): boolean {
  const posix = path.split("\\").join("/");
  const base = posix.slice(posix.lastIndexOf("/") + 1);
  return !profile.exclude.some((excluded) => {
    const name = excluded.slice(excluded.lastIndexOf("/") + 1);
    const stem = name.replace(/\.[^.]+$/, "");
    return posix === excluded || posix.endsWith(`/${excluded}`) || base === `${stem}Test.java` || base === `test_${stem}.py`;
  });
}
