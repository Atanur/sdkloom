// @requirement SDKL-HTTP-005
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMultipart } from "../src/scenarios.ts";

test("parseMultipart reads the parts of a multipart/form-data body by its boundary", () => {
  const body =
    '--b0\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n' +
    '--b0\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\nContent-Type: text/csv\r\n\r\nx,y\r\n1,2\r\n' +
    "--b0--\r\n";

  assert.deepEqual(parseMultipart(body, "multipart/form-data; boundary=b0"), [
    { name: "note", value: "hi" },
    { name: "file", value: "x,y\r\n1,2", filename: "a.csv", contentType: "text/csv" },
  ]);
  assert.deepEqual(parseMultipart("--b0--\r\n", 'multipart/form-data; boundary="b0"'), []);
  assert.equal(parseMultipart(body, "application/json"), undefined);
  assert.equal(parseMultipart("--b0\r\nno end", "multipart/form-data; boundary=b0"), undefined);
});
