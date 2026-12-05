# Restricted TypeScript subset

Middleware is written in TypeScript and transpiled into every target language. Only this subset is accepted, so that a
middleware behaves the same in TypeScript, Python and Java. Every rule has a number; a transpile error names the rule, the
middleware and the line.

_Status: v0 (Phase 3). Applies to middleware. Tests and documentation examples follow in later versions._

## Shape

**SL-T001** A middleware is `async (req, next, ctx) => …` or `async function name(req, next, ctx) { … }` with exactly three
parameters. The body is a block or a single expression.

**SL-T002** Allowed statements: `const` and `let` declarations, assignment (`=`, `+=`, `-=`, `*=`, `++`, `--` on a
variable), `if`/`else`, `for (let …; …; …)`, `for (const x of list)`, `while`, `break`, `return`, `throw new Error(message)`,
`try { … } catch (error) { … }` and calls as statements. Not allowed: `var`, `switch`, `continue`, labels, classes, nested
functions or arrow functions, generators, destructuring, spread, `delete`, `typeof`, `in`, `instanceof`, regular
expressions, optional chaining.

**SL-T003** Every path through a middleware ends with `return` or `throw`.

## Values and types

**SL-T004** A variable is declared with an initializer and keeps the type of that initializer: a number stays a number, a
string stays a string. `null` and `undefined` are not initializers on their own.

**SL-T005** Conditions (`if`, `while`, `for`, `? :`, `!`, `&&`, `||`) must be booleans. There is no truthiness: write
`token !== undefined`, not `token`. JavaScript, Python and Java disagree on whether `0`, `""`, `[]` and `{}` are true.

**SL-T006** Equality is `===` and `!==`. `null` and `undefined` are the same value (absent).

**SL-T007** Numbers: integer literals and the results of `+`, `-`, `*`, `%` on integers are integers; `/`, `**` and
`Math.random()` give non-integers. `Math.floor`, `Math.ceil` turn a number into an integer. Integers are 64-bit in Java.

**SL-T008** `a ?? b` needs a variable or a property read on its left, because the left side is read twice in some targets.

**SL-T009** Strings join with `+` or template literals; other values are converted like `String(value)`.

## What a middleware can use

**SL-T010** Only these names exist: the three parameters, local variables, `Math.min`, `Math.max`, `Math.floor`,
`Math.ceil`, `Math.abs`, `Math.random`, `String(value)`, `Number(text)` and `btoa(text)` (Base64 of text whose
characters each fit in one byte; anything else fails, as in JavaScript).

**SL-T011** Only these members exist:

| Value | Members |
|---|---|
| `req` (a request) | `method`, `url`, `header(name)`, `withHeader(name, value)`, `withoutHeader(name)`, `withUrl(url)` |
| a response | `status`, `header(name)`, `await text()`, `await json()` |
| `ctx` | `config.<field>`, `operation.name`, `operation.method`, `operation.path`, `sdk.name`, `sdk.version`, `sdk.language`, `clock.now()`, `await clock.sleep(ms)`, `state.get(key)`, `state.set(key, value)`, `state.set(key, value, { ttlMs })`, `state.delete(key)`, `emit(name, { … })`, `request(method, url)`, `await send(request)` |
| `next` | `await next(request)` |
| JSON from `json()` or `state.get()` | `value.field` (absent fields read as `undefined`) |
| a caught error | `error.message` |

**SL-T012** `await` is written exactly where it is needed: on `next(…)`, `ctx.send(…)`, `ctx.clock.sleep(…)`,
`response.text()` and `response.json()`, and nowhere else. A `return` (or an arrow function's expression body) may hand
back `next(…)` or `ctx.send(…)` without `await`.

**SL-T013** Object literals have plain keys (`name`, `"x-key"`) and are used as event fields, state values or the
`{ ttlMs }` option. Array literals hold values of any type.
