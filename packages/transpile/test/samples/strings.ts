// Middleware that uses the string and array methods (SL-T014 to SL-T016). They are written exactly as an SDK author would, run as
// TypeScript and transpiled; the differential test (behavior.test.ts) compares every language with TypeScript, and the unit
// test (strings.test.ts) checks that each one transpiles. The inputs are hostile on purpose: astral characters, no-break
// spaces, empty pieces, positions beyond the text and sort orders where UTF-16 and code point order differ.

import type { Field } from "@sdkloom/ir";
import { hmacSha256Hex } from "../../../../kits/typescript/src/helpers.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- middleware here is written exactly as an SDK author would */
export type MiddlewareFn = (req: any, next: any, ctx: any) => Promise<any>;

export interface StringSample {
  readonly name: string;
  readonly fn: MiddlewareFn;
  readonly config: readonly Field[];
  readonly values: Readonly<Record<string, string>>;
}

const text = (name: string): Field => ({ name, type: { kind: "primitive", name: "string" }, optional: false, nullable: false });

export const STRING_SAMPLES: readonly StringSample[] = [
  {
    name: "stringMethods",
    fn: async (req, next, ctx) => {
      const trimmed = ctx.config.text.trim();
      const smile = trimmed.indexOf("\ud83d\ude00");
      const parts = ctx.config.items.split(",");
      const sorted = parts.toSorted();
      let lengths = 0;
      let kept = "";
      for (const part of parts) {
        lengths += part.length;
        if (part.startsWith("a") || part.endsWith("z")) kept += part + ";";
      }
      ctx.emit("text", {
        trimmed,
        lower: trimmed.toLowerCase(),
        upper: trimmed.toUpperCase(),
        length: trimmed.length,
        smile,
        missing: trimmed.indexOf("nope"),
        empty: trimmed.indexOf(""),
        before: trimmed.slice(0, smile),
        after: trimmed.slice(smile + 2),
        tail: trimmed.slice(-2),
        middle: trimmed.slice(2, -2),
        backwards: trimmed.slice(5, 2),
        beyond: trimmed.slice(0, 1000),
        negative: trimmed.slice(-1000, 3),
        starts: trimmed.startsWith("Mixed"),
        startsEmpty: trimmed.startsWith(""),
        ends: trimmed.endsWith("x"),
        endsLong: trimmed.endsWith("longer than the text itself, which is false"),
        includes: trimmed.includes("-Case"),
        includesNot: trimmed.includes("case"),
        first: trimmed.replace("e", "E"),
        every: trimmed.replaceAll("e", "ee"),
        none: trimmed.replace("zzz", "y"),
        punctuation: trimmed.replaceAll(" ", "\\ \"é\""),
      });
      ctx.emit("list", {
        parts,
        count: parts.length,
        sorted,
        joined: sorted.join("|"),
        lengths,
        kept,
        again: parts.toSorted().join(","),
        multi: ctx.config.multi.split("::"),
        none: ctx.config.empty.split(",").length,
        overlap: "aaa".replaceAll("aa", "b"),
        trailing: "a,".split(",").join("+"),
        numbers: [10, 9, 1.5, -2, 100, 9].toSorted((a: number, b: number) => a - b),
        reversed: [10, 9, 1.5, -2, 100, 9].toSorted((a: number, b: number) => b - a),
        words: ["10", "9", "1"].toSorted(),
      });
      return next(req.withHeader("x-trimmed", trimmed.slice(0, 5)));
    },
    config: [text("text"), text("items"), text("multi"), text("empty")],
    values: {
      text: "\u00a0\ufeff \u2028Mixed-Case \u00c9\ud83d\ude00 \u0391\u0392\u0393 \u0414 x\u3000\t\n",
      // UTF-16 order puts the emoji (a surrogate pair) before U+FF61; code point order would not.
      items: "b,,a,\uff61,\ud83d\ude00,B,xyz,",
      multi: "a::b::::c::",
      empty: "",
    },
  },
  {
    // A request signature in the style of AWS Signature Version 4: the canonical request (method, path, sorted query, lower-cased
    // sorted headers, signed header names) and an HMAC over it. SigV4 itself also needs SHA-256 and a date, which the subset lacks.
    name: "canonicalSignature",
    fn: async (req, next, ctx) => {
      const request = req.withUrl(ctx.config.target).withHeader("x-amz-date", "  20150830T123600Z ");
      const rest = request.url.slice(request.url.indexOf("://") + 3);
      const pathStart = rest.indexOf("/");
      const host = rest.slice(0, pathStart).toLowerCase();
      const target = rest.slice(pathStart);
      const queryStart = target.indexOf("?");
      const path = queryStart < 0 ? target : target.slice(0, queryStart);
      const query = queryStart < 0 ? "" : target.slice(queryStart + 1);
      const names = ctx.config.signedHeaders.toLowerCase().split(",").toSorted();
      let headers = "";
      for (const name of names) {
        const value = name === "host" ? host : (request.header(name) ?? "").trim();
        headers += name + ":" + value + "\n";
      }
      const signedHeaders = names.join(";");
      const canonical = request.method + "\n" + path.replaceAll("//", "/") + "\n" + query.split("&").toSorted().join("&") + "\n" + headers + "\n" + signedHeaders;
      const signature = hmacSha256Hex(ctx.config.secret, canonical);
      ctx.emit("canonical", { canonical, signedHeaders });
      return next(request.withHeader("authorization", `SDK-HMAC-SHA256 Credential=${ctx.config.keyId}, SignedHeaders=${signedHeaders}, Signature=${signature}`));
    },
    config: [text("target"), text("signedHeaders"), text("secret"), text("keyId")],
    values: {
      target: "https://API.Example.com//v1//things/1?b=2&a=1&c=%20x&a=0",
      signedHeaders: "Accept,HOST,x-amz-date,X-Missing",
      secret: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      keyId: "AKIDEXAMPLE",
    },
  },
];
