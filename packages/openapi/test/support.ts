// Shared by the overlay, selection and diagnostics tests: a small zoo API and a loader for imported definitions.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { extract, type SdkDef } from "@sdkloom/core";

/** Saves an imported definition next to the tests (so @sdkloom/core resolves) and loads it as a definition. */
export async function load(source: string): Promise<ReturnType<typeof extract>["ir"]> {
  const dir = mkdtempSync(join(import.meta.dirname, ".import-"));
  try {
    const file = join(dir, "index.ts");
    writeFileSync(file, source);
    const module = (await import(pathToFileURL(file).href)) as { readonly default: SdkDef };
    return extract(module.default).ir;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const json = (schema: unknown): Record<string, unknown> => ({ "200": { description: "ok", content: { "application/json": { schema } } } });
const ref = (name: string): { $ref: string } => ({ $ref: `#/components/schemas/${name}` });

/** The zoo: animals (with habitats), keepers (who care for animals), a health check and one schema nobody uses. */
export function zoo(change: { readonly extraOperation?: boolean; readonly extraField?: boolean; readonly renamedList?: boolean } = {}): Record<string, unknown> {
  return {
    openapi: "3.0.3",
    info: { title: "Zoo API", description: "Animals and the people who care for them." },
    servers: [{ url: "https://api.zoo.test" }],
    paths: {
      "/animals": {
        get: { operationId: change.renamedList === true ? "listAllAnimals" : "listAnimals", tags: ["animals"], summary: "List the animals", responses: json({ type: "array", items: ref("Animal") }) },
        post: {
          operationId: "createAnimal",
          tags: ["animals"],
          requestBody: { content: { "application/json": { schema: ref("Animal") } } },
          responses: json(ref("Animal")),
        },
      },
      "/animals/{id}": {
        get: {
          operationId: "getAnimal",
          tags: ["animals"],
          summary: "Get one animal",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: json(ref("Animal")),
        },
      },
      "/keepers": { get: { operationId: "listKeepers", tags: ["staff"], summary: "List the keepers", responses: json({ type: "array", items: ref("Keeper") }) } },
      "/health": { get: { operationId: "checkHealth", tags: ["ops"], summary: "Is the zoo open?", responses: json({ type: "object", properties: { open: { type: "boolean" } }, required: ["open"] }) } },
      ...(change.extraOperation === true ? { "/tickets": { get: { operationId: "listTickets", tags: ["sales"], responses: json({ type: "array", items: ref("Ticket") }) } } } : {}),
    },
    components: {
      schemas: {
        Animal: {
          type: "object",
          description: "A creature in the zoo",
          required: ["id", "name"],
          properties: { id: { type: "string" }, name: { type: "string", description: "Its given name" }, habitat: ref("Habitat"), ...(change.extraField === true ? { age: { type: "integer" } } : {}) },
        },
        Habitat: { type: "object", required: ["biome"], properties: { biome: { type: "string" } } },
        Keeper: { type: "object", required: ["name"], properties: { name: { type: "string" }, cares_for: { type: "array", items: ref("Animal") } } },
        Ticket: { type: "object", required: ["code"], properties: { code: { type: "string" } } },
        Unused: { type: "object", properties: { never: { type: "string" } } },
      },
    },
  };
}
