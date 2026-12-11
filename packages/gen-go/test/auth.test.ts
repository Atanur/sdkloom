// Per-operation skip, credential options and the atomic state calls in generated Go SDKs.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract, get, middleware, sdk, t } from "@sdkloom/core";
import { generateGo } from "../src/index.ts";
import { secretIr } from "../../gen-typescript/test/secret-fixture.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "go");
const root = mkdtempSync(join(tmpdir(), "sdkloom-go-auth-"));
after(() => rmSync(root, { recursive: true, force: true }));

const lease = middleware("lease", { config: { token: t.credential({ doc: "Bearer token." }), scope: t.optional(t.credential()) }, auth: true }, async (req, next, ctx) => {
  if (ctx.state.setIfAbsent("lease", "held", { ttlMs: 5000 })) ctx.state.deleteIf("lease", "held");
  return next(req.withHeader("authorization", `Bearer ${ctx.config.token}`));
});

const definition = sdk("Leases", {
  servers: { production: "https://leases.example.com" },
  use: [lease],
  operations: {
    getPrivate: get("/private", { returns: t.string() }),
    getPublic: get("/public", { returns: t.string(), skip: [lease] }),
  },
});

function files(ir: ReturnType<typeof secretIr>["ir"], middlewareSources: ReturnType<typeof secretIr>["middlewareSources"]): ReadonlyMap<string, string> {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const kit = readdirSync(join(KIT_DIR, "src", "sdkruntime"))
    .filter((path) => path.endsWith(".go"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkruntime", path), "utf8") }));
  return generateGo({ ir, kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files: kit }, module: "example.com/acme/leases", packageName: "leases", version: "1.0.0", sdkloomVersion: "0.1.0", source: "sdk/index.ts", middlewareSources }).files;
}

test("an operation's skip is emitted only when present, a credential option is a Credential and state calls transpile", () => {
  const { ir, middlewareSources } = extract(definition);
  const generated = files(ir, middlewareSources);
  const client = generated.get("client.go") ?? "";

  assert.match(client, /Skip: \[\]string\{"lease"\},/);
  assert.equal((client.match(/Skip:/g) ?? []).length, 1);
  assert.match(client, /Token sdkruntime\.Credential/);
  assert.match(client, /Scope sdkruntime\.Opt\[sdkruntime\.Credential\]/);
  assert.match(generated.get("middleware.go") ?? "", /ctx\.State\.SetIfAbsent\("lease", "held", int64\(5000\)\)/);
  assert.match(generated.get("middleware.go") ?? "", /ctx\.State\.DeleteIf\("lease", "held"\)/);
  assert.match(generated.get("runtime.go") ?? "", /StaticCredential\(text string\) sdkruntime\.Credential/);
  assert.match(generated.get("README.md") ?? "", /`Credential`/);

  const plain = files(secretIr().ir, secretIr().middlewareSources);
  assert.doesNotMatch(plain.get("client.go") ?? "", /Skip:|Credential/);
  assert.doesNotMatch(plain.get("runtime.go") ?? "", /Credential/);
});

const PROGRAM = `package main

import (
	"context"
	"errors"
	"fmt"

	"example.com/acme/leases"
	"example.com/acme/leases/leasesmock"
)

func main() {
	ctx := context.Background()
	calls := 0
	client, mock := leasesmock.New(leases.Options{Token: func(context.Context) (string, error) {
		calls++
		return fmt.Sprint("t", calls), nil
	}})
	mock.GetPrivate.Returns("a")
	mock.GetPublic.Returns("b")
	if _, err := client.GetPrivate(ctx); err != nil {
		panic(err)
	}
	if _, err := client.GetPrivate(ctx); err != nil {
		panic(err)
	}
	if _, err := client.GetPublic(ctx); err != nil {
		panic(err)
	}
	if got := *mock.GetPrivate.Calls()[1].Header("authorization"); got != "Bearer t2" {
		panic(got)
	}
	if mock.GetPublic.Calls()[0].Header("authorization") != nil || calls != 2 {
		panic("the public operation ran the authentication middleware")
	}
	failing, _ := leasesmock.New(leases.Options{Token: leases.Credential(func(context.Context) (string, error) { return "", errors.New("down") })})
	var failure *leases.CredentialError
	if _, err := failing.GetPrivate(ctx); !errors.As(err, &failure) || failure.Middleware != "lease" || failure.Field != "token" {
		panic(fmt.Sprint("credential error ", err))
	}
	fmt.Println("ok")
}
`;

test("the generated SDK calls the credential before each request, skips it for a public operation and names a failing credential", () => {
  const { ir, middlewareSources } = extract(definition);
  const dir = join(root, "run");
  for (const [base, tree] of [[join(dir, "sdk"), files(ir, middlewareSources)], [join(dir, "app"), new Map([["go.mod", "module example.com/acme/leases/app\n\ngo 1.18\n\nrequire example.com/acme/leases v0.0.0\n\nreplace example.com/acme/leases => ../sdk\n"], ["main.go", PROGRAM]])]] as const) {
    for (const [path, text] of tree) {
      mkdirSync(dirname(join(base, path)), { recursive: true });
      writeFileSync(join(base, path), text);
    }
  }
  const env = { ...process.env, GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod", GOPROXY: "off", GOWORK: "off" };
  const vet = spawnSync("go", ["vet", "./..."], { cwd: join(dir, "sdk"), encoding: "utf8", env });
  assert.equal(vet.status, 0, `${vet.stdout}${vet.stderr}`);
  const run = spawnSync("go", ["run", "."], { cwd: join(dir, "app"), encoding: "utf8", env });
  assert.equal(`${run.stdout}${run.stderr}`.trim(), "ok");
});
