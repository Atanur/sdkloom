// A generated Go model and Options never print a secret with any fmt verb, and the kit hides credential headers.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SENTINEL, SENTINEL_LIST, SENTINEL_MAP, secretIr } from "../../gen-typescript/test/secret-fixture.ts";
import { generateGo } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "go");
const root = mkdtempSync(join(tmpdir(), "sdkloom-go-secret-"));
after(() => rmSync(root, { recursive: true, force: true }));

function generate(): ReadonlyMap<string, string> {
  const { ir, middlewareSources } = secretIr();
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "sdkruntime"))
    .filter((path) => path.endsWith(".go"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkruntime", path), "utf8") }));
  return generateGo({
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    module: "example.com/acme/vaults",
    packageName: "vaults",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
  }).files;
}

const PROGRAM = `package main

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"example.com/acme/vaults"
	"example.com/acme/vaults/vaultsmock"
	"example.com/acme/vaults/internal/sdkruntime"
)

const sentinel = ${JSON.stringify(SENTINEL)}

func hides(what string, value any) {
	for _, verb := range []string{"%v", "%+v", "%#v", "%s"} {
		text := fmt.Sprintf(verb, value)
		for _, secret := range []string{sentinel, ${JSON.stringify(SENTINEL_LIST)}, ${JSON.stringify(SENTINEL_MAP)}} {
			if strings.Contains(text, secret) {
				panic(what + " " + verb + " leaks: " + text)
			}
		}
		if !strings.Contains(text, "[REDACTED]") {
			panic(what + " " + verb + " does not say it redacted: " + text)
		}
	}
}

func main() {
	ctx := context.Background()
	vault := vaults.Vault{Label: "main", Token: sentinel, Backups: []string{${JSON.stringify(SENTINEL_LIST)}}, Extra: sdkruntime.Some(map[string]string{"k": ${JSON.stringify(SENTINEL_MAP)}})}
	hides("model", vault)
	hides("model pointer", &vault)
	hides("slice of models", []vaults.Vault{vault})
	if !strings.Contains(vault.String(), "main") || vault.Token != sentinel {
		panic("the model lost its data: " + vault.String())
	}

	options := vaults.Options{APIKey: sentinel, Region: sdkruntime.Some("eu")}
	hides("options", options)
	if !strings.Contains(options.String(), "eu") {
		panic("options lost a plain field: " + options.String())
	}

	client, mock := vaultsmock.New(options)
	mock.GetVault.Returns(vault)
	got, err := client.GetVault(ctx, "1")
	if err != nil || got.Token != sentinel {
		panic(fmt.Sprint("get ", err))
	}
	call := mock.GetVault.Calls()[0]
	if *call.Header("authorization") != "Bearer "+sentinel {
		panic("the credential was not sent")
	}
	hides("request", call.WithHeader("X-API-KEY", sentinel))
	hides("headers", call.Headers)

	mock.GetVault.Fails(500, map[string]any{"message": "boom"})
	_, err = client.GetVault(ctx, "1")
	var api *sdkruntime.APIError
	if !errors.As(err, &api) {
		panic("not an APIError")
	}
	response := sdkruntime.Response{Status: 401, Headers: []sdkruntime.Header{{Name: "Set-Cookie", Value: "sid=" + sentinel}, {Name: "Accept", Value: "a"}}}
	hides("response", response)
	for _, verb := range []string{"%v", "%+v", "%#v", "%s"} {
		for _, failure := range []error{err, sdkruntime.NewAPIError("ApiError", 401, nil, response)} {
			if strings.Contains(fmt.Sprintf(verb, failure), sentinel) {
				panic("error leaks with " + verb + ": " + fmt.Sprintf(verb, failure))
			}
		}
	}
	if !strings.Contains(fmt.Sprintf("%#v", *sdkruntime.NewAPIError("ApiError", 401, nil, response)), "[REDACTED]") {
		panic("the error's response is not redacted")
	}
	ctxValue := sdkruntime.NewContext(ctx, map[string]any{"apiKey": sentinel}, sdkruntime.OperationInfo{Name: "getVault"}, nil, nil, sdkruntime.SdkInfo{}, nil, nil)
	hides("middleware context", ctxValue)
	fmt.Println("ok")
}
`;

test("the generated model and Options redact secrets with every fmt verb, the kit redacts credential headers", () => {
  const files = generate();
  assert.match(files.get("models.go") ?? "", /func \(m Vault\) String\(\) string \{\n\treturn sdkruntime\.FormatModel\("Vault", sdkruntime\.ShownField\("Label", m\.Label\), sdkruntime\.SecretField\("Token"\), sdkruntime\.SecretField\("Backups"\), sdkruntime\.OptSecretField\("Extra", m\.Extra\.Set\)/);
  assert.match(files.get("client.go") ?? "", /func \(m Options\) GoString\(\) string/);

  const dir = join(root, "latest");
  for (const [base, tree] of [[join(dir, "sdk"), files], [join(dir, "app"), new Map([["go.mod", "module example.com/acme/vaults/secretsapp\n\ngo 1.18\n\nrequire example.com/acme/vaults v0.0.0\n\nreplace example.com/acme/vaults => ../sdk\n"], ["main.go", PROGRAM]])]] as const) {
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
