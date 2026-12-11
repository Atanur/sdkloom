# Restricted TypeScript subset

Middleware is written in TypeScript and transpiled into every target language. Only this subset is accepted, so that a
middleware behaves the same in TypeScript, Python, Java, Go, Rust and C#. Every rule has a number; a transpile error names the rule, the
middleware and the line.

_Status: v0 (Phase 3). Applies to middleware. Tests and documentation examples follow in later versions._

## Shape

**SL-T001** A middleware is `async (req, next, ctx) => …` or `async function name(req, next, ctx) { … }` with exactly three
parameters. The body is a block or a single expression.

**SL-T002** Allowed statements: `const` and `let` declarations, assignment (`=`, `+=`, `-=`, `*=`, `++`, `--` on a
variable), `if`/`else`, `for (let …; …; …)`, `for (const x of list)`, `while`, `break`, `return`, `throw new Error(message)`,
`try { … } catch (error) { … }` and calls as statements. Not allowed: `var`, `switch`, `continue`, labels, classes, nested
functions or arrow functions (except the comparison argument of `toSorted`, SL-T016), generators, destructuring, spread, `delete`, `typeof`, `in`, `instanceof`, regular
expressions, optional chaining. In Rust a `try` body runs as a closure, so `break` inside a `try` cannot leave a loop
that is outside it; move the loop into the `try`.

**SL-T003** Every path through a middleware ends with `return` or `throw`.

## Values and types

**SL-T004** A variable is declared with an initializer and keeps the type of that initializer: a number stays a number, a
string stays a string. `null` and `undefined` are not initializers on their own. A name is declared once per middleware,
even in separate blocks (two loops use two loop variables): C# rejects a name that a closed block already declared.

**SL-T005** Conditions (`if`, `while`, `for`, `? :`, `!`, `&&`, `||`) must be booleans. There is no truthiness: write
`token !== undefined`, not `token`. JavaScript, Python and Java disagree on whether `0`, `""`, `[]` and `{}` are true.

**SL-T006** Equality is `===` and `!==`. `null` and `undefined` are the same value (absent).

**SL-T007** Numbers: integer literals and the results of `+`, `-`, `*`, `%` on integers are integers; `/`, `**` and
`Math.random()` give non-integers. `Math.floor`, `Math.ceil` turn a number into an integer. Integers are 64-bit in Java.
Keep numbers finite: `% 0` and `Math.floor`/`Math.ceil` of NaN or Infinity fail or differ in some targets.

**SL-T008** `a ?? b` needs a variable, a property read, `header(name)` or `ctx.state.get(key)` on its left, because the
left side is read twice in some targets.

**SL-T009** Strings join with `+`, `+=` (with a string) or template literals; other values are converted like
`String(value)`. A value that may be undefined (an optional config field, `header(name)`) is resolved with `??` before it
becomes text: JavaScript prints it as `undefined`, Python and Java as `null`.

## What a middleware can use

**SL-T010** Only these names exist: the three parameters, local variables, `Math.min`, `Math.max`, `Math.floor`,
`Math.ceil`, `Math.abs`, `Math.random`, `String(value)`, `Number(text)`, `JSON.parse(text)` (JSON text, from a
header, a state value or a body, as a JSON value read like the result of `json()`; text that is not JSON fails like a
`throw`), `btoa(text)` (Base64 of text whose
characters each fit in one byte; anything else fails, as in JavaScript) and `encodeURIComponent(text)` (for form bodies
and query strings a middleware builds itself), the string and array methods of SL-T014 to SL-T016, and three helpers imported from `@sdkloom/core`: `randomUUID()` (a random
version 4 UUID), `hmacSha256Hex(key, text)` and `hmacSha256Base64(key, text)` (HMAC-SHA256 of UTF-8 text with a UTF-8
key).

**SL-T011** Only these members exist:

| Value | Members |
|---|---|
| `req` (a request) | `method`, `url`, `header(name)`, `withHeader(name, value)`, `withoutHeader(name)`, `withUrl(url)`, `withBody(text)` (sent as UTF-8), `text()` (the body as UTF-8 text, "" without one) |
| a response | `status`, `header(name)`, `await text()`, `await json()` |
| `ctx` | `config.<field>`, `operation.name`, `operation.method`, `operation.path`, `sdk.name`, `sdk.version`, `sdk.language`, `clock.now()`, `await clock.sleep(ms)`, `state.get(key)`, `state.set(key, value)`, `state.set(key, value, { ttlMs })`, `state.setIfAbsent(key, value, { ttlMs }?)` (a boolean), `state.delete(key)`, `state.deleteIf(key, text)`, `emit(name, { … })`, `request(method, url)`, `await send(request)` |
| `next` | `await next(request)` |
| JSON from `json()` or `state.get()` | `value.field` (absent fields read as `undefined`) |
| a string | `length`, `split(text)`, `startsWith(text)`, `endsWith(text)`, `includes(text)`, `indexOf(text)`, `slice(start, end?)`, `toLowerCase()`, `toUpperCase()`, `trim()`, `replace(text, text)`, `replaceAll(text, text)` (SL-T014, SL-T015) |
| an array | `length`, `join(text)`, `toSorted()`, `toSorted((a, b) => a - b)`, `toSorted((a, b) => b - a)` (SL-T016) |
| a caught error | `error.message` |

`state.setIfAbsent` and `state.deleteIf` are atomic in every language, so concurrent calls can coordinate:
`setIfAbsent` stores the value only when the key is absent or expired and says whether it did (a lease: the call that
gets `true` fetches the token, the others `await ctx.clock.sleep(…)` and read it), and `deleteIf` removes the value only
while it is still the given text (a call forgets the token it sent, never one another call stored after it).

**SL-T012** `await` is written exactly where it is needed: on `next(…)`, `ctx.send(…)`, `ctx.clock.sleep(…)`,
`response.text()` and `response.json()`, and nowhere else. A `return` (or an arrow function's expression body) may hand
back `next(…)` or `ctx.send(…)` without `await`.

**SL-T013** Object literals have plain keys (`name`, `"x-key"`) and are used as event fields, state values or the
`{ ttlMs }` option. Array literals hold values of any type.

## Strings and arrays

The methods below are the ones signing, token and path logic needs (SigV4-style canonical requests, JWT-shaped tokens split
on `.`, path and header normalisation). Each behaves the same in TypeScript, Python, Java, Go, Rust and C#; what the
languages would read differently is refused with a rule number instead of translated.

**SL-T014** Strings. A string that may be undefined (an optional config field, `header(name)`) is resolved with `??` first.
A value read from JSON (`json()`, `state.get`, `JSON.parse`) is only known at run time, so it has no string methods or
`length`: write `String(value).trim()`.

- `length`, `indexOf(text)` and `slice(start, end?)` count UTF-16 code units, as JavaScript does, in every language (an emoji
  is two). `slice` takes integers; a negative position counts from the end and both are kept inside the text. Cutting
  between the two halves of an emoji is outside the subset: its result is not the same everywhere (cut next to
  `indexOf` of the emoji, or at positions you computed from it).
- `startsWith`, `endsWith`, `includes` and `indexOf` take one string and compare code units, never the current culture.
- `trim()` removes the JavaScript white space and line terminators (tab, line feed, vertical tab, form feed, carriage return,
  space, no-break space, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF) and nothing else.
- `toLowerCase()` and `toUpperCase()` map every letter the way the language's culture-free Unicode mapping does: the same
  for ASCII and ordinary letters (the samples cover `É`, Greek `ΑΒΓ` and Cyrillic `Д`), but not for the special cases (`ß`, `İ`, the final sigma). Use
  them on header names, keys and identifiers, not to compare free text.

**SL-T015** Literal text. The text arguments of `split`, `replace` and `replaceAll` are string literals, because
the languages read an empty or computed pattern differently (a regular expression, an empty separator, `$&` in a
replacement). `split("…")` and the search of `replace`/`replaceAll` are not empty; the replacement has no `$`.
`split` returns every piece, empty and trailing ones too (`"a,".split(",")` is `["a", ""]`, `"".split(",")` is `[""]`);
`replace` changes the first match, `replaceAll` every non-overlapping match from the left.

**SL-T016** Arrays. The result of `split`, `toSorted()` and an array literal of strings is an array of strings:
`for (const part of parts)` gives strings, and only an array of strings has `join(text)` and `toSorted()`. `toSorted()`
returns a new array in UTF-16 code unit order (`"😀"` before `"｡"`, `"B"` before `"a"`); a number is never sorted by its text:
write `toSorted((a, b) => a - b)` (ascending) or `toSorted((a, b) => b - a)` (descending), the only functions the subset
accepts, for an array of numbers. A value that is not a string (or number) in the array fails like a `throw`. There is
no in-place `sort`, no `map`/`filter`/`reduce`, and no index access: loop with `for … of`. Only arrays the checker knows
(array literals, `split`, `toSorted`) have these methods; an array read from JSON has none, and no `length`, because its items
are only known at run time. The comparison `(a, b) => a - b` is the one function the subset accepts (SL-T002 otherwise refuses
functions), and only as the argument of `toSorted`, so numbers are sorted when they are written in the middleware (an array
literal), not when they come from JSON. A string written as `\u{1F600}` is refused by the lexer: write the character itself
or its surrogate pair (`"\ud83d\ude00"`).

## Feature map

What a middleware or logic function can do, and what each part unlocks. The differential tests in
`packages/transpile/test/behavior.test.ts` run the features of this table in all six languages against the TypeScript
source; the string and array rows are covered by the samples in `packages/transpile/test/samples/strings.ts`.

| Feature | Rule | Unlocks |
|---|---|---|
| `if`/`for`/`while`/`try`, arithmetic, `Math.*`, template strings | SL-T002 to SL-T009 | retry and backoff, timing, counters |
| `ctx.state`, `ctx.clock`, `ctx.emit`, `ctx.request`/`ctx.send` | SL-T011 | token caches, OAuth client credentials, telemetry |
| `ctx.state.setIfAbsent`/`deleteIf` | SL-T011 | single-flight token refresh (one call fetches, the others wait), a 401 that never evicts a fresher token |
| `JSON.parse`, `btoa`, `encodeURIComponent`, `hmacSha256Hex`/`Base64`, `randomUUID` | SL-T010 | body signing, form bodies, Basic auth, idempotency keys |
| `split`, `join`, `slice`, `indexOf`, `startsWith`/`endsWith`/`includes`, `trim` | SL-T014 to SL-T016 | parsing a URL or a token, a path, a header list, a `Bearer …` prefix |
| `toLowerCase`/`toUpperCase`, `replace`/`replaceAll` | SL-T014, SL-T015 | header-name and path normalisation |
| `toSorted()` | SL-T016 | canonical query strings and canonical header lists |
| `toSorted((a, b) => a - b)` | SL-T016 | numbers written in the middleware (an array literal); not arrays read from JSON |
| `logic(…)` functions | SL-L001 to SL-L007 | pure business rules shared by all SDKs |

The sample `canonicalSignature` (`packages/transpile/test/samples/strings.ts`) builds a signature in the style of AWS
Signature Version 4: the canonical request (method, normalised path, sorted query, lower-cased and trimmed sorted headers,
signed header names) and an HMAC-SHA256 over it, identical in all six languages. It is "SigV4-style", not SigV4: the real
protocol also hashes the payload and the canonical request with SHA-256 and writes the date in a fixed format.

Still outside the subset, in each case because the six languages do not agree or the kits do not carry it yet: `Date` and
time formatting (the clock gives epoch milliseconds only), SHA-256 and other plain hashes (only HMAC-SHA256), Base64
decoding (`atob`; only `btoa`), regular expressions, decimal arithmetic, `padStart`/`padEnd`, `charAt`/`charCodeAt`, array
index access, `map`/`filter`/`reduce`, in-place `sort`, and `Object.keys`/`entries`. JWT parsing therefore stops at splitting
the token: decoding its parts needs Base64 decoding.

The native path for anything outside the subset is a per-language file that replaces the transpiled middleware:
`custom/python/middleware.py`, `custom/java/Middlewares.java`, `custom/go/middleware.go`, `custom/rust/middleware.rs` or
`custom/csharp/Middleware.cs` (see the README). It is written once per language, so it is not "write once": log what
forced it as a gap (`skills/migrate-to-sdkloom/references/gaps.md`) so the subset can grow instead.

## Logic functions

`logic(name, { input, returns, doc? }, (input) => …)` declares a pure function the SDK exports in every language
(`feeCents` in TypeScript, `fee_cents` in Python and Rust, `PaymentsLogic.feeCents` in Java, `FeeCents` in Go,
`PaymentsLogic.FeeCents` in C#). Its body follows the rules above, with these differences.

**SL-L001** A logic function is `(input) => …`, `input => …` or `function name(input) { … }`: one parameter, not `async`.
Its inputs are read as `input.<name>`; `input` is not a value on its own.

**SL-L002** Inputs are required `t.int()`, `t.number()`, `t.string()` or `t.bool()`, and the result is one of those.
Every `return` gives the declared type (an integer where a number is declared is fine) and never undefined.

**SL-L003** There is no `req`, `next` or `ctx`, and nothing to `await`. The functions of SL-T010 are available, except
`Math.random` and `randomUUID`: a logic function is pure, so the same inputs always give the same result in every
language. Draw randomness in a middleware and pass it in as an input. (`Math.random` is not a cryptographic source
either; never use it for secrets, use `randomUUID()` in a middleware.)

**SL-L004** A local variable may not have the name of an input: inputs become the parameters of the generated
function, and Java, Go and C# do not let a local shadow a parameter.

**SL-L005** `throw new Error(message)` fails the call: an exception in TypeScript, Python, Java and C#, an `error`
result in Go and an `Err` in Rust.

**SL-L006** Middleware and logic functions may call the project's logic functions (those in the definition's `logic`
list), imported from any module of the project: `feeCents({ amountCents: 100, country, express: false })`, one object
literal with every input once, in declared order (TypeScript evaluates them as written, the others in declared order),
and nothing else. Each value has the input's type (an integer where a number is declared is fine). The call gives the
declared result; a failure inside it fails the caller like a `throw`.

**SL-L007** A logic function calls only logic functions listed before it in `logic`, so nothing recurses (a stack
overflow cannot be caught the same way in every language). Logic names must also differ from the SDK's types,
middleware, operations and webhooks however they are spelled (`feeCents`, `fee_cents` and `FeeCents` are one name).

## Tests (v0)

TypeScript tests in `tests/*.test.ts` are transpiled to all six languages when `sdkloom test` runs: Python
(`unittest`), Java (the kit's `@Test` runner), Go (`go test`), Rust (an integration test of a crate, `cargo test`) and
C# (public static methods of a `*Tests` class, run by the kit's own minimal runner); TypeScript runs them as written.
Each `test(…)` is translated on its own: a test that uses something outside these rules is skipped for that language
with the rule and line, and still runs in the others. Type annotations are ignored. The generated tests use each
language's standard library only.

Go, Rust and C# are statically typed, so a few things are stricter there. A model value is built from JSON with the SDK's
own decoder, so a value that does not fit its declared type (`"x"` where an int is expected, a field the model lacks)
is a skipped test, never a weaker one; `a ?? b` is supported on strings and header reads only; an event stream or a
multipart body cannot be read; `assert.match` in Rust is limited to literal text with `^` and `$`, because the standard
library has no regular expressions. Errors are matched by class where the language has one (`errors.As` in Go, the
declared error's name in Rust, the exception type in C#).

**SL-S001** A test file imports only `test` from `node:test`, `assert` from `node:assert/strict` and names from the
generated SDK (`…/index.ts`, `…/testing.ts`). At the top level it has `test("name", async () => { … })` calls and
`const name = <literal>;` constants.

**SL-S002** A test body has `const { client, mock } = mockClient(config?)` (or just `{ mock }`), `const x = <expression>`
and expression statements. No `if`, loops, `let` or helper functions. Lambdas only as `() => …` in `assert.throws`,
`(item) => …` in `list.map`, and the check of `assert.rejects` (`(error) => a && b` or a block of assertions ending in
`return true`).

**SL-S003** Expressions: `await client.op({ …args })`, `await client.raw.op(…)` with `.data` and `.response.status`;
`mock.op.returns(value)`, `.fails(status, body?)`, `.then`, `.calls`, `.calls[i]` with `.header(name)`, `.url` and
`.method`, `.calls.length`; `mock.clock.now()`; `mock.events`, `.events.length`, `.events[i].name` and `.fields`;
`examples.Model(overrides?)`; fields of results (`payment.id`), `.length` and `[i]` of lists; literals, object and array
literals, constants and `{ ...value, field: … }`; `a ?? b`; `list.map((item) => …)` and `list.at(-1)`;
`new TextEncoder().encode(text)`, `new TextDecoder().decode(bytes)`, `new Uint8Array([…])`, `JSON.parse(text)` and a
recorded request's `body`. `?.` reads like `.`.

**SL-S004** Assertions: `assert.equal`, `assert.strictEqual`, `assert.deepEqual`, `assert.deepStrictEqual` and
`assert.notEqual` compare JSON values, so `"10.50"` equals a decimal 10.50 and `300` equals a 64-bit 300;
`assert.ok(a === b)`, `assert.ok(a !== b)` and `assert.ok(error instanceof ErrorClass)`; `assert.match(text, /regex/)`;
`await assert.rejects(client.op(…), ErrorClass or check)` and `assert.throws(() => …, ErrorClass)`. Bytes compare as
bytes.

A test outside these rules is not silently lost: `sdkloom test` lists it with the rule it breaks, and `--strict` fails
on it. A test that only TypeScript runs is reported as a skip, never as a pass.
