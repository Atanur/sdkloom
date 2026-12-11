---
name: add-operation
description: Add or change an operation in an sdkloom definition (sdk/index.ts) and prove it in all six languages with a scenario, documentation and an API diff. Use when someone asks to add an endpoint, method, parameter, error or model to an SDK built with sdkloom.
---

# Add an operation to an sdkloom SDK

The definition in `sdk/index.ts` is the only place an operation is written; every language is generated from it.
Never edit `generated/`: a build replaces it and `sdkloom build --check` fails on edits.

## 1. Read the current surface

```sh
sdkloom docs coverage --json   # operations, models and errors that exist, and what is undocumented
```

Open `sdk/index.ts`. Reuse existing models (`model(...)`) and middleware; name the operation in camelCase
(`createRefund`), as every language derives its own casing from it.

## 2. Write it

```ts
import { get, post, model, t } from "@sdkloom/core";

const Refund = model("Refund", { id: t.string({ doc: "Refund id." }), amount: t.int({ doc: "Minor units." }) }, { doc: "A refund." });

// inside sdk("…", { operations: { … } })
createRefund: post("/charges/{id}/refunds", {
  path: { id: t.string() },
  body: model("NewRefund", { amount: t.int() }),
  returns: Refund,
  errors: { 404: "NotFound", 409: "AlreadyRefunded" },
  doc: "Refunds a charge, fully or in part.",
}),
```

- Give the operation, its models and their fields a `doc`: they become doc comments in all six languages and count
  towards `docs coverage`.
- Lists use `paginate`, streams `events`, long-running work `wait`; see `examples/payments/sdk/index.ts` for each.
- Optional query parameters are `t.optional(...)`; nullable results `t.nullable(...)`.

**Check:** `sdkloom build` succeeds. A definition error names the path (`operations.createRefund.body…`).

## 3. Prove it with a scenario

Add `scenarios/<next-number>-<name>.json`: the call, the request the SDK must send, the answer and the result.

```json
{
  "id": "0007-create-refund",
  "name": "createRefund posts the amount and decodes the refund",
  "level": "MUST",
  "requirements": ["ACME-REFUND"],
  "config": { "apiKey": "test" },
  "call": { "op": "createRefund", "args": { "id": "ch_1", "body": { "amount": 500 } } },
  "expectRequest": { "method": "POST", "path": "/charges/ch_1/refunds", "json": { "amount": 500 } },
  "respond": { "status": 200, "json": { "id": "re_1", "amount": 500 } },
  "expect": { "wire": { "id": "re_1", "amount": 500 } }
}
```

Add one for each declared error too (`"respond": { "status": 409, "json": { … } }`, `"expect": { "error": "AlreadyRefunded" }`). See
`examples/payments/scenarios` for headers, pagination and error cases.

**Check:** `sdkloom test` passes in every configured language (`--container` runs missing runtimes in containers).

## 4. Release impact

```sh
sdkloom diff --json        # the change per language and the bump it needs
sdkloom docs coverage      # the new operation is documented and shown or not by an example
```

A new operation is a minor change; changing or removing one is major. `sdkloom version` picks the bump from the diff.

## Finish

Report the operation's signature in two or three languages (from `generated/*/AGENTS.md` when `docs.agents` is on, or
the README), the scenarios you added, and the bump `diff` asked for.
