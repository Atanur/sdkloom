// A small but complete IR used by the validator tests. Tests clone it and break one thing at a time,
// so it is typed loosely on purpose.

export type Loose = { [key: string]: any };

const STRING = { kind: "primitive", name: "string" };

function field(name: string, type: Loose, extra: Loose = {}): Loose {
  return { name, type, optional: false, nullable: false, ...extra };
}

export function validIr(): Loose {
  return {
    irVersion: 0,
    name: "Payments",
    doc: "Payments API.",
    servers: [
      { name: "production", url: "https://api.example.com/v1" },
      { name: "sandbox", url: "https://sandbox.example.com/v1" },
    ],
    defaultServer: "production",
    use: ["bearer"],
    middlewares: [
      { name: "bearer", config: [field("apiKey", { kind: "primitive", name: "secret" })] },
      { name: "hmacSign", config: [], doc: "Signs request bodies." },
    ],
    types: [
      {
        name: "Order",
        type: {
          kind: "object",
          fields: [
            field("id", STRING),
            field("amount", { kind: "primitive", name: "decimal" }),
            field("currency", { kind: "enum", values: ["TRY", "USD"] }),
            field("note", STRING, { optional: true, nullable: true, doc: "Free text." }),
            field("tags", { kind: "list", item: STRING }),
            field("metadata", { kind: "map", value: STRING }),
            field("method", { kind: "ref", name: "PaymentMethod" }),
          ],
        },
      },
      { name: "Card", type: { kind: "object", fields: [field("last4", STRING)] } },
      { name: "Bank", type: { kind: "object", fields: [field("iban", STRING)] }, deprecated: "Use Card." },
      {
        name: "PaymentMethod",
        type: {
          kind: "union",
          discriminator: "type",
          variants: [
            { tag: "card", type: "Card" },
            { tag: "bank", type: "Bank" },
          ],
        },
      },
    ],
    operations: [
      {
        name: "getOrder",
        method: "GET",
        path: "/orders/{id}",
        params: [{ name: "id", in: "path", type: STRING, optional: false }],
        returns: { kind: "ref", name: "Order" },
        errors: [{ status: 404, name: "NotFound" }],
        stability: "stable",
        use: [],
        doc: "Returns one order.",
      },
      {
        name: "uploadReceipt",
        method: "POST",
        path: "/orders/{id}/receipt",
        params: [
          { name: "id", in: "path", type: STRING, optional: false },
          { name: "x-request-id", in: "header", type: STRING, optional: true },
        ],
        body: { kind: "primitive", name: "stream" },
        errors: [],
        stability: "beta",
        use: ["hmacSign"],
        deprecated: "Use uploadDocument.",
      },
    ],
  };
}
