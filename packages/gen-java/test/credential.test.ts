// A credential config field takes text or a provider function, an operation can skip SDK-wide middleware, and the state
// lease builtins transpile; the generated SDK compiles for Java 11 and runs. An IR without these emits nothing new.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract, get, middleware, sdk, t } from "@sdkloom/core";
import { generateJava } from "../src/index.ts";
import { secretIr } from "../../gen-typescript/test/secret-fixture.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "java");
const RUNTIME_DIR = join(KIT_DIR, "src", "dev", "sdkloom", "runtime");
const root = mkdtempSync(join(tmpdir(), "sdkloom-java-credential-"));
after(() => rmSync(root, { recursive: true, force: true }));

const SENTINEL = "tok_SENTINEL_41aa";

const bearer = middleware("bearer", { auth: true, config: { token: t.credential({ doc: "Access token." }), region: t.optional(t.string()) } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.token}`)),
);
const lease = middleware("lease", {}, async (req, next, ctx) => {
  if (ctx.state.setIfAbsent("lease", "held", { ttlMs: 1000 })) {
    ctx.state.deleteIf("lease", "held");
  }
  return next(req);
});
const definition = sdk("Tokens", {
  servers: { production: "https://tokens.example.com" },
  use: [bearer, lease],
  operations: {
    getSecret: get("/secret", { returns: t.string() }),
    getHealth: get("/health", { returns: t.string(), auth: [] }),
  },
});

function generate(ir = extract(definition).ir, sources = extract(definition).middlewareSources): ReadonlyMap<string, string> {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(RUNTIME_DIR)
    .filter((path) => path.endsWith(".java"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(RUNTIME_DIR, path), "utf8") }));
  return generateJava({
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, release: "11", transport: "JdkTransport" },
    javaPackage: "com.acme.tokens",
    groupId: "com.acme",
    artifactId: "tokens",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources: sources,
  }).files;
}

const CHECK = `
import com.acme.tokens.*;
import com.acme.tokens.runtime.Credential;
import com.acme.tokens.runtime.CredentialException;
import com.acme.tokens.testing.TokensMock;
import java.util.concurrent.atomic.AtomicInteger;

public class Check {
    public static void main(String[] args) {
        AtomicInteger calls = new AtomicInteger();
        TokensClient.Builder builder = TokensClient.builder().token((Credential) () -> "t" + calls.incrementAndGet());
        if (builder.toString().contains("t1")) throw new AssertionError(builder);
        TokensMock mock = TokensMock.create(options -> options.token(${JSON.stringify(SENTINEL)}));
        mock.getSecret().returns("a");
        mock.getHealth().returns("ok");
        TokensClient client = mock.client();
        client.getSecret();
        client.getHealth();
        if (!("Bearer " + ${JSON.stringify(SENTINEL)}).equals(mock.getSecret().calls().get(0).header("authorization"))) throw new AssertionError("no token");
        if (mock.getHealth().calls().get(0).header("authorization") != null) throw new AssertionError("a public endpoint sent the token");

        TokensMock failing = TokensMock.create(options -> options.token((Credential) () -> { throw new Exception("vault down"); }));
        failing.getSecret().returns("a");
        try {
            failing.client().getSecret();
            throw new AssertionError("expected CredentialException");
        } catch (CredentialException error) {
            if (!error.getMessage().contains("bearer.token")) throw new AssertionError(error.getMessage());
        }
        System.out.println("OK");
    }
}
`;

test("credential fields get a text and a provider setter, skip reaches the spec, the lease builtins transpile", () => {
  const files = generate();
  const client = files.get("src/main/java/com/acme/tokens/TokensClient.java") ?? "";

  assert.match(client, /public Builder token\(String value\)/);
  assert.match(client, /public Builder token\(Credential value\)/);
  assert.match(client, /\.skip\("bearer"\)/);
  assert.match(files.get("src/main/java/com/acme/tokens/TranspiledMiddlewares.java") ?? "", /state\(\)\.setIfAbsent\("lease", "held", 1000L\)/);
  assert.match(files.get("src/main/java/com/acme/tokens/TranspiledMiddlewares.java") ?? "", /state\(\)\.deleteIf\("lease", "held"\)/);
  assert.match(files.get("README.md") ?? "", /`String` or `Credential`/);
});

test("an IR without credentials or skip emits none of it", () => {
  const { ir, middlewareSources } = secretIr();
  const client = generate(ir, middlewareSources).get("src/main/java/com/acme/vaults/VaultsClient.java") ?? generate(ir, middlewareSources).get("src/main/java/com/acme/tokens/VaultsClient.java") ?? "";

  assert.doesNotMatch(client, /Credential|\.skip\(/);
});

test("the generated SDK compiles for Java 11 and calls the provider, skips and redacts", () => {
  const files = generate();
  const dir = join(root, "sdk");
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(root, "Check.java"), CHECK);
  const classes = join(root, "classes");
  const sources = (readdirSync(join(dir, "src"), { recursive: true }) as string[]).filter((path) => path.endsWith(".java")).map((path) => join(dir, "src", path));

  const compiled = spawnSync("javac", ["--release", "11", "-Xlint:all", "-Werror", "-encoding", "UTF-8", "-d", classes, ...sources, join(root, "Check.java")], { encoding: "utf8" });
  assert.equal(compiled.status, 0, `${compiled.stdout}${compiled.stderr}`);
  const run = spawnSync("java", ["-cp", classes, "Check"], { encoding: "utf8" });

  assert.equal(`${run.stdout}${run.stderr}`.trim(), "OK");
});
