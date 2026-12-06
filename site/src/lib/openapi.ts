// What `sdkloom import openapi` carries over and what it prints as warnings; shared by the OpenAPI pages.

export const OPENAPI_MAPPED: readonly (readonly [string, string])[] = [
  ["components.schemas", "models (model())"],
  ["allOf", "one merged model"],
  ["oneOf / anyOf with a discriminator", "a union (union())"],
  ["oneOf / anyOf without a discriminator, options of different JSON kinds (a string or an array), in a model field", "t.oneOf(…)"],
  ["nullable (3.0) or type: [..., \"null\"] (3.1)", "t.nullable(…)"],
  ["enum", "t.enum([...]); unknown values from newer servers are kept"],
  ["multipart/form-data bodies", "t.multipart()"],
  ["text/event-stream responses", "events: Model (server-sent events)"],
  ["4xx / 5xx responses", "named, typed errors"],
  ["securitySchemes", "the recipe to add (bearer, apiKeyHeader, basic, oauthClientCredentials)"],
];

export const OPENAPI_WARNED: readonly string[] = [
  "Recursive schemas",
  "Cookie parameters",
  "HEAD operations",
  "oneOf/anyOf without a discriminator whose options share a JSON kind",
  "Bodies other than JSON, multipart and bytes (sent as t.bytes())",
];
