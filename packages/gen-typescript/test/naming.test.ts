import { test } from "node:test";
import assert from "node:assert/strict";
import { propertyKey } from "../src/naming.ts";

test("propertyKey quotes names that would change an object literal", () => {
  assert.equal(propertyKey("amount"), "amount");
  assert.equal(propertyKey("created-at"), '"created-at"');
  assert.equal(propertyKey("class"), '"class"');
  assert.equal(propertyKey("__proto__"), '"__proto__"');
  assert.equal(propertyKey("constructor"), "constructor");
});
