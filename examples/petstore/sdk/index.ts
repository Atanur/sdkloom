import { get, middleware, model, post, sdk, t } from "@sdkloom/core";
import { retry } from "./recipes/retry.ts";
import { timing } from "./recipes/timing.ts";

const Pet = model("Pet", { id: t.string({ doc: "Pet id." }), name: t.string(), tag: t.optional(t.string()) }, { doc: "A pet." });
const NewPet = model("NewPet", { name: t.string(), tag: t.optional(t.string()) });

const bearer = middleware("bearer", { config: { apiKey: t.secret({ doc: "API key." }) } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),
);

export default sdk("Petstore", {
  doc: "A small pet store API.",
  servers: { production: "https://petstore.example.com/v1" },
  use: [timing, bearer, retry],
  operations: {
    getPet: get("/pets/{id}", { path: { id: t.string() }, returns: Pet, errors: { 404: "NotFound" }, doc: "Returns one pet." }),
    listPets: get("/pets", { query: { limit: t.optional(t.int()) }, returns: t.list(Pet), doc: "Lists pets." }),
    createPet: post("/pets", { body: NewPet, returns: Pet, doc: "Adds a pet." }),
  },
});
