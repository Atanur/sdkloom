// What `sdkloom import openapi` carries over and what it prints as warnings; shared by the OpenAPI pages.

import { messages } from "@/i18n/pages/openapi/en";

/** The English lists, as tuples; the page itself reads them from its messages in every language. */
export const OPENAPI_MAPPED: readonly (readonly [string, string])[] = messages.mapped.map((row) => [row.from, row.to] as const);

export const OPENAPI_WARNED: readonly string[] = messages.warned;
