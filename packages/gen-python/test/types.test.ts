import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { typesIr } from "../../gen-typescript/test/types-fixture.ts";
import { generatePython, type PythonInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "python");
const root = mkdtempSync(join(tmpdir(), "sdkloom-py-types-"));
after(() => rmSync(root, { recursive: true, force: true }));

function input(syntax: "py3" | "py27" = "py3"): PythonInput {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "sdkloom_runtime"))
    .filter((path) => path.endsWith(".py"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkloom_runtime", path), "utf8") }));
  return {
    ir: typesIr(),
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, syntax },
    packageName: "types",
    module: "types",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources: new Map(),
  };
}

function write(dir: string, syntax: "py3" | "py27" = "py3") {
  const files = generatePython(input(syntax)).files;
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return files;
}

const sdk = join(root, "sdk");
const files = write(sdk);
const models = files.get("types/models.py") ?? "";
const testing = files.get("types/testing.py") ?? "";
const client = files.get("types/client.py") ?? "";

test("the types fixture generates code that compiles and imports", () => {
  const compile = spawnSync("python3", ["-I", "-m", "compileall", "-q", join(sdk, "types")], { encoding: "utf8" });
  assert.equal(`${compile.stdout}${compile.stderr}`.trim(), "");
  // "types" is also a stdlib module name: import the package by path instead.
  const result = spawnSync("python3", ["-I", "-c", `import importlib.util, sys\nspec = importlib.util.spec_from_file_location("types_sdk", ${JSON.stringify(join(sdk, "types", "__init__.py"))}, submodule_search_locations=[${JSON.stringify(join(sdk, "types"))}])\nmod = importlib.util.module_from_spec(spec)\nsys.modules["types_sdk"] = mod\nspec.loader.exec_module(mod)\nprint('OK')`], { encoding: "utf8" });
  assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
});

test("py27 output of the types fixture has no annotations", () => {
  const out = generatePython(input("py27")).files.get("types/models.py") ?? "";
  assert.match(out, /class UnknownClause\(Record\)/);
  assert.doesNotMatch(out, /raw: Any/);
});

test("string-level: validators, base64, unknown and object variants", () => {
  assert.match(models, /on=field\(obj, "on", path, as_date,/);
  assert.match(models, /at=field\(obj, "at", path, as_datetime,/);
  assert.match(models, /id=field\(obj, "id", path, as_uuid,/);
  assert.match(models, /data=field\(obj, "data", path, as_unknown_field,/);
  assert.match(models, /items=field\(obj, "items", path, lambda value, path: as_list\(value, path, as_unknown\),/);
  assert.match(models, /blob=field\(obj, "blob", path, as_bytes,/);
  assert.match(models, /data\["blob"\] = None if self\.blob is None else encode_bytes\(self\.blob\)/);
  assert.match(models, /class UnknownClause:/);
  assert.match(models, /Clause = Union\[Condition, Group, UnknownClause\]/);
  assert.match(models, /if "field" in value and "equals" in value:/);
  assert.match(models, /if "op" in value and "clauses" in value:/);
  assert.match(models, /return UnknownPrincipal\(value\)/);
  assert.match(client, /decode=decode_clause/);
  assert.match(client, /"body": body/);
  assert.match(testing, /return self\.Condition\(\)/);
});

const CHECK = [
  "import importlib.util, json, sys",
  `spec = importlib.util.spec_from_file_location("sdk", ${JSON.stringify(join(sdk, "types", "__init__.py"))}, submodule_search_locations=[${JSON.stringify(join(sdk, "types"))}])`,
  "mod = importlib.util.module_from_spec(spec)",
  'sys.modules["sdk"] = mod',
  "spec.loader.exec_module(mod)",
  "from sdk.models import *",
  "from sdk.testing import examples, mock_client",
  "from sdk import DecodeError",
  "from sdk._runtime.models import to_plain",
  "client, mock = mock_client()",
  "",
  "# a deep tree: children, parent null, forward references",
  'tree = {"label": "a", "children": [{"label": "b", "children": [], "parent": None}], "parent": None, "next": {"label": "n", "children": []}}',
  "mock.get_tree.returns(Tree.from_json(tree))",
  'got = client.get_tree("00000000-0000-4000-8000-000000000000", since="2026-01-01", at="2026-01-01T00:00:00Z")',
  'assert got.children[0].label == "b" and got.next.label == "n", got',
  "assert to_plain(got) == tree, to_plain(got)",
  'assert mock.get_tree.calls[0].url.endswith("/trees/00000000-0000-4000-8000-000000000000?since=2026-01-01&at=2026-01-01T00%3A00%3A00Z") or "since=2026-01-01" in mock.get_tree.calls[0].url, mock.get_tree.calls[0].url',
  "",
  "# a sample with base64, unknown, date and uuid",
  'sample = {"on": "2026-02-28", "at": "2026-01-01T00:00:00Z", "id": "00000000-0000-4000-8000-000000000000", "data": {"x": [1, None]}, "maybe": None, "items": [None, 1, "a"], "extra": {"k": {"z": 1}}, "blob": "AQID", "blobs": ["AA==", ""], "owner": None, "history": []}',
  "decoded = Sample.from_json(sample)",
  'assert decoded.blob == b"\\x01\\x02\\x03" and decoded.blobs == [b"\\x00", b""] and decoded.items == [None, 1, "a"], decoded',
  "assert to_plain(decoded) == sample, to_plain(decoded)",
  'assert Sample.from_json(dict(sample, blob="AQI")).blob == b"\\x01\\x02"',
  "for field, bad in (('on', '2026-02-30'), ('at', '2026-01-01'), ('id', 'nope'), ('blob', 'AQ=='.replace('==', '=')), ('blob', '-_8='), ('data', None), ('items', 5)):",
  "    try:",
  "        Sample.from_json(dict(sample, **{field: bad}))",
  "    except DecodeError as error:",
  "        assert field in str(error), error",
  "    else:",
  "        raise SystemExit('expected DecodeError for ' + field)",
  "ex = examples.Sample()",
  "assert Sample.from_json(to_plain(ex)) == ex",
  "mock.put_sample.returns(ex)",
  'assert client.put_sample("00000000-0000-4000-8000-000000000000", ex, x_trace_id="00000000-0000-4000-8000-000000000000") == ex',
  "",
  "# oneOf: object variants by required keys, unknown fallback, body and result",
  'assert Clause.__args__[-1] is UnknownClause',
  "mock.search.returns(Condition(field=\"f\", equals=\"e\"))",
  'got = client.search(Condition(field="f", equals="e"))',
  "assert isinstance(got, Condition), got",
  'assert json.loads(mock.search.calls[0].body) == {"field": "f", "equals": "e"}',
  'group = {"op": "and", "clauses": [{"field": "f", "equals": "e"}, {"surprise": 1}, 7]}',
  "mock.search.returns(group)",
  "got = client.search(Condition(field='f', equals='e'))",
  "assert isinstance(got, Group) and isinstance(got.clauses[0], Condition), got",
  "assert to_plain(got) == group, to_plain(got)",
  'assert isinstance(got.clauses[1], UnknownClause) and got.clauses[1].raw == {"surprise": 1}',
  'assert isinstance(got.clauses[2], UnknownClause) and got.clauses[2].raw == 7',
  "mock.search_many.returns([Condition(field='a', equals='b'), UnknownClause(raw={'q': [1]})])",
  "many = client.search_many([UnknownClause(raw=[1, 2])])",
  "assert json.loads(mock.search_many.calls[0].body) == [[1, 2]], mock.search_many.calls[0].body",
  "assert isinstance(many[1], UnknownClause) and many[1].raw == {'q': [1]}, many",
  "mock.whoami.returns({'id': '00000000-0000-4000-8000-000000000000', 'email': 'e'})",
  "assert isinstance(client.whoami(), User)",
  "mock.whoami.returns({'id': '00000000-0000-4000-8000-000000000000', 'members': []})",
  "assert isinstance(client.whoami(), Team)",
  "mock.whoami.returns('plain')",
  "assert client.whoami() == 'plain'",
  "mock.whoami.returns({'other': 1})",
  "assert client.whoami() == UnknownPrincipal(raw={'other': 1})",
  "",
  "# unions that recurse, mutual recursion, unknown as body and result",
  "expr = {'op': 'sum', 'left': {'op': 'lit', 'value': 1}, 'right': {'op': 'wat', 'a': 1}}",
  "mock.evaluate.returns(decode_expr(expr))",
  "out = client.evaluate(decode_expr(expr))",
  "assert encode_expr(out) == expr, encode_expr(out)",
  "assert json.loads(mock.evaluate.calls[0].body) == expr",
  "folder = {'name': 'f', 'files': [{'name': 'x', 'folder': None}]}",
  "mock.put_folder.returns(File.from_json({'name': 'x', 'folder': folder}))",
  "assert client.put_folder(Folder.from_json(folder)).folder.files[0].name == 'x'",
  "mock.get_raw.returns({'a': [1, None]})",
  "assert client.get_raw() == {'a': [1, None]}",
  "mock.put_raw.returns([None, 1, {'b': 2}])",
  "assert client.put_raw({'any': 'thing'}) == [None, 1, {'b': 2}]",
  "assert json.loads(mock.put_raw.calls[0].body) == {'any': 'thing'}",
  "print('OK')",
].join("\n");

test("the types fixture runs against its mocks and round-trips", () => {
  writeFileSync(join(root, "check.py"), CHECK);
  const result = spawnSync("python3", ["-I", join(root, "check.py")], { encoding: "utf8", timeout: 60_000 });
  assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
});

test("a variant named Unknown stops generation", () => {
  const ir = typesIr();
  const clash = { ...ir, types: [...ir.types, { name: "UnknownClause", type: { kind: "object" as const, fields: [] } }] };
  assert.throws(() => generatePython({ ...input(), ir: clash as never }), /Unknown/);
});
