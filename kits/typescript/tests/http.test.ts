// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-002
// @requirement SDKL-HTTP-003
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildUrl, HttpRequest, HttpResponse, parseJson } from "../src/http.ts";

test("headers are matched case-insensitively and replaced, not duplicated", () => {
  const request = new HttpRequest("GET", "https://a.test/x").withHeader("Accept", "a").withHeader("accept", "b");

  assert.equal(request.header("ACCEPT"), "b");
  assert.deepEqual(request.headers, [["accept", "b"]]);
});

test("requests are immutable", () => {
  const original = new HttpRequest("GET", "https://a.test/x");
  const changed = original.withHeader("x", "1").withUrl("https://b.test/").withoutHeader("x").withBody(new Uint8Array([1]));

  assert.deepEqual(original.headers, []);
  assert.equal(original.url, "https://a.test/x");
  assert.equal(original.body, undefined);
  assert.equal(changed.url, "https://b.test/");
  assert.equal(changed.header("x"), undefined);
  assert.deepEqual(changed.body, new Uint8Array([1]));
});

test("buildUrl percent-encodes path parameters and keeps query order", () => {
  const url = buildUrl("https://api.test/v1/", "/orders/{id}/items", { id: "a b/c" }, [
    ["b", "2"],
    ["a", ["x", "y"]],
    ["skip", undefined],
    ["flag", true],
  ]);

  assert.equal(url, "https://api.test/v1/orders/a%20b%2Fc/items?b=2&a=x&a=y&flag=true");
});

test("buildUrl encodes exactly like the Python kit", () => {
  assert.equal(buildUrl("https://a.test", "/p/{v}", { v: "!'()*~-_." }, [["q", "a b*~!"]]), "https://a.test/p/!'()*~-_.?q=a+b*%7E%21");
});

test("buildUrl fails on a missing path parameter", () => {
  assert.throws(() => buildUrl("https://a.test", "/x/{id}", {}, []), /missing path parameter id/);
});

test("response bodies can be read more than once as bytes, text or JSON", async () => {
  async function* chunks(): AsyncGenerator<Uint8Array> {
    yield new TextEncoder().encode('{"a"');
    yield new TextEncoder().encode(":1}");
  }
  const response = new HttpResponse(200, [["Content-Type", "application/json"]], chunks());

  assert.equal(await response.text(), '{"a":1}');
  assert.deepEqual(await response.json(), { a: 1 });
  assert.equal((await response.bytes()).length, 7);
  assert.equal(response.header("content-type"), "application/json");
});

test("an empty body has no JSON value", async () => {
  assert.equal(await new HttpResponse(204, [], new Uint8Array()).json(), undefined);
});

test("numbers in the URL are written like String(number), as the Python and Java kits write them", () => {
  const url = buildUrl("https://a.test", "/n/{id}", { id: 7 }, [["x", 1.5], ["y", 2.0], ["z", 1e-7], ["w", 1e23]]);

  assert.equal(url, "https://a.test/n/7?x=1.5&y=2&z=1e-7&w=1e%2B23");
});

test("a path parameter of . or .. is refused: URL parsers read it as a step up the path, even percent-encoded", () => {
  for (const id of [".", ".."]) {
    assert.throws(() => buildUrl("https://api.test", "/files/{id}", { id }, []), (error: unknown) => error instanceof Error && error.name === "ArgumentError" && /cannot be/.test(error.message));
  }
  assert.equal(new URL("https://api.test/files/%2E%2E").pathname, "/", "why encoding is not enough");
  assert.equal(buildUrl("https://api.test", "/files/{id}", { id: "a..b" }, []), "https://api.test/files/a..b");
});

test("a {+name} placeholder keeps the value's slashes and encodes each segment; dot segments are refused", () => {
  assert.equal(buildUrl("https://a.test", "/files/{+path}", { path: "docs/a b/ç.txt" }, []), "https://a.test/files/docs/a%20b/%C3%A7.txt");
  assert.throws(() => buildUrl("https://a.test", "/files/{+path}", { path: "docs/../secret" }, []), /cannot be "\.\."/);
});

test("parseJson keeps every digit of an integer beyond 2^53 as a bigint and leaves everything else as JSON.parse reads it", () => {
  const text = '{"id":9007199254740993,"max":9223372036854775807,"min":-9223372036854775808,"safe":9007199254740991,"small":1,"price":1.5,"exp":1e30,"fraction":9007199254740993.5,"list":[18446744073709551616,2],"name":"9007199254740993"}';

  assert.deepEqual(parseJson(text), {
    id: 9007199254740993n,
    max: 9223372036854775807n,
    min: -9223372036854775808n,
    safe: 9007199254740991,
    small: 1,
    price: 1.5,
    exp: 1e30,
    fraction: 9007199254740993.5,
    list: [18446744073709551616n, 2],
    name: "9007199254740993",
  });
});

test("parseJson does not touch digits inside strings, escapes included, and still rejects invalid JSON", () => {
  assert.deepEqual(parseJson('{"a":"x\\"9007199254740993\\"y","b":9007199254740993}'), { a: 'x"9007199254740993"y', b: 9007199254740993n });
  assert.throws(() => parseJson('{"a":9007199254740993,}'), (error) => error instanceof SyntaxError);
  assert.throws(() => parseJson("0009007199254740993"), (error) => error instanceof SyntaxError);
  assert.equal(parseJson("9007199254740993"), 9007199254740993n);
});

test("HttpResponse.json reads a 64-bit integer with every digit", async () => {
  const response = new HttpResponse(200, [], new TextEncoder().encode('{"id":9223372036854775807}'));

  assert.deepEqual(await response.json(), { id: 9223372036854775807n });
});

test("buildUrl writes a bigint path and query parameter with every digit", () => {
  const url = buildUrl("https://api.test", "/ledgers/{id}", { id: 9223372036854775807n }, [["since", 9007199254740993n]]);

  assert.equal(url, "https://api.test/ledgers/9223372036854775807?since=9007199254740993");
});
