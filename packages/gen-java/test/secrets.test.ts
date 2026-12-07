// A generated Java model and client builder never write a secret in toString, and the kit hides credential headers.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SENTINEL, SENTINEL_LIST, SENTINEL_MAP, secretIr } from "../../gen-typescript/test/secret-fixture.ts";
import { generateJava } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "java");
const RUNTIME_DIR = join(KIT_DIR, "src", "dev", "sdkloom", "runtime");
const root = mkdtempSync(join(tmpdir(), "sdkloom-java-secret-"));
after(() => rmSync(root, { recursive: true, force: true }));

const MIDDLEWARE = [
  "final class Middlewares {",
  "    private Middlewares() {",
  "    }",
  "",
  "    static HttpResponse bearer(HttpRequest request, Next next, Context ctx) {",
  '        return next.call(request.withHeader("authorization", "Bearer " + ctx.config().get("apiKey")));',
  "    }",
  "}",
  "",
].join("\n");

function generate(): ReadonlyMap<string, string> {
  const { ir, middlewareSources } = secretIr();
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(RUNTIME_DIR)
    .filter((path) => path.endsWith(".java"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(RUNTIME_DIR, path), "utf8") }));
  return generateJava({
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, release: "11", transport: "JdkTransport" },
    javaPackage: "com.acme.vaults",
    groupId: "com.acme",
    artifactId: "vaults",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
    middleware: MIDDLEWARE,
  }).files;
}

const CHECK = `
import com.acme.vaults.*;
import com.acme.vaults.runtime.ApiException;
import com.acme.vaults.runtime.HttpRequest;
import com.acme.vaults.runtime.HttpResponse;
import com.acme.vaults.testing.VaultsMock;
import java.util.*;

public class Check {
    static final String SENTINEL = ${JSON.stringify(SENTINEL)};
    static final String[] SECRETS = {SENTINEL, ${JSON.stringify(SENTINEL_LIST)}, ${JSON.stringify(SENTINEL_MAP)}};

    static void hides(String what, Object value) {
        String text = String.valueOf(value);
        for (String secret : SECRETS) {
            if (text.contains(secret)) throw new AssertionError(what + " leaks: " + text);
        }
        if (!text.contains("[REDACTED]")) throw new AssertionError(what + " does not say it redacted: " + text);
    }

    public static void main(String[] args) {
        Vault vault = Vault.builder().label("main").token(SENTINEL).backups(Arrays.asList(SECRETS[1])).extra(Collections.singletonMap("k", SECRETS[2])).build();
        hides("model", vault);
        hides("list of models", Arrays.asList(vault));
        if (!vault.toString().contains("main") || !vault.token().equals(SENTINEL)) throw new AssertionError("the model lost its data: " + vault);
        Vault unset = Vault.builder().label("main").token(SENTINEL).backups(Arrays.asList(SECRETS[1])).build();
        if (unset.toString().contains(SENTINEL) || !unset.toString().contains("[REDACTED]")) throw new AssertionError(unset);

        VaultsClient.Builder builder = VaultsClient.builder().apiKey(SENTINEL).region("eu");
        hides("builder", builder);
        if (!builder.toString().contains("eu")) throw new AssertionError("the builder lost a plain field: " + builder);

        VaultsMock mock = VaultsMock.create(options -> options.apiKey(SENTINEL));
        mock.getVault().returns(vault);
        VaultsClient client = mock.client();
        if (!client.getVault("1").token().equals(SENTINEL)) throw new AssertionError("the data changed");
        HttpRequest call = mock.getVault().calls().get(0);
        if (!("Bearer " + SENTINEL).equals(call.header("authorization"))) throw new AssertionError("the credential was not sent");
        hides("recorded request", call.withHeader("X-API-KEY", SENTINEL));

        mock.getVault().fails(500, Collections.singletonMap("message", "boom"));
        try {
            client.getVault("1");
            throw new AssertionError("expected ApiException");
        } catch (ApiException error) {
            if (String.valueOf(error).contains(SENTINEL) || String.valueOf(error.response()).contains(SENTINEL)) throw new AssertionError(error);
        }

        List<Map.Entry<String, String>> headers = new ArrayList<>();
        for (String name : new String[] {"Authorization", "COOKIE", "Set-Cookie", "Proxy-Authorization", "X-API-KEY"}) {
            headers.add(new AbstractMap.SimpleImmutableEntry<>(name, SENTINEL));
        }
        headers.add(new AbstractMap.SimpleImmutableEntry<>("Accept", "application/json"));
        HttpResponse response = new HttpResponse(401, headers, SENTINEL.getBytes());
        hides("response", response);
        if (!response.toString().contains("application/json")) throw new AssertionError("a plain header was hidden: " + response);
        hides("request", new HttpRequest("GET", "https://a.test/x", headers, SENTINEL.getBytes()));
        System.out.println("OK");
    }
}
`;

function listJava(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).filter((path) => path.endsWith(".java")).map((path) => join(dir, path));
}

test("a model with secrets writes a toString that redacts them; the generated SDK compiles for Java 11 and hides them", () => {
  const files = generate();
  assert.match(files.get("src/main/java/com/acme/vaults/Vault.java") ?? "", /return "Vault" \+ Json\.write\(Json\.redacted\(toJson\(\), "token", "backups", "extra"\)\);/);

  const sdk = join(root, "sdk");
  for (const [path, text] of files) {
    mkdirSync(dirname(join(sdk, path)), { recursive: true });
    writeFileSync(join(sdk, path), text);
  }
  writeFileSync(join(root, "Check.java"), CHECK);
  const classes = join(root, "classes");

  const compiled = spawnSync("javac", ["--release", "11", "-Xlint:all", "-Werror", "-encoding", "UTF-8", "-d", classes, ...listJava(join(sdk, "src")), join(root, "Check.java")], { encoding: "utf8" });
  assert.equal(compiled.status, 0, `${compiled.stdout}${compiled.stderr}`);
  const run = spawnSync("java", ["-cp", classes, "Check"], { encoding: "utf8" });

  assert.equal(`${run.stdout}${run.stderr}`.trim(), "OK");
});
