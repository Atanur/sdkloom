// One entry point: middleware source → checked → Python, Java, Go or Rust.

import type { Field } from "@sdkloom/ir";
import { checkMiddleware } from "./check.ts";
import { emitGo } from "./emit-go.ts";
import { emitJava } from "./emit-java.ts";
import { emitCSharp } from "./emit-csharp.ts";
import { emitRust } from "./emit-rust.ts";
import { emitPython } from "./emit-python.ts";
import { parseMiddleware } from "./parser.ts";

export interface MiddlewareSource {
  readonly name: string;
  /** The function's source as Function.prototype.toString returns it (types already stripped). */
  readonly source: string;
  readonly config: readonly Field[];
}

export type Target = "python" | "java" | "go" | "rust" | "csharp";

export interface TranspileOptions {
  /** Python only: the key a config field has in ctx.config (the generated client passes snake_case keys). */
  readonly configKey?: (name: string) => string;
}

/** Transpiles one middleware; throws TranspileError (with a subset rule number) when it is outside the subset. */
export function transpileMiddleware(middleware: MiddlewareSource, target: Target, options: TranspileOptions = {}): string {
  const checked = checkMiddleware(parseMiddleware(middleware.name, middleware.source), middleware.config);
  if (target === "python") return emitPython(checked, options.configKey ?? ((name) => name));
  if (target === "rust") return emitRust(checked);
  if (target === "csharp") return emitCSharp(checked);
  return target === "go" ? emitGo(checked) : emitJava(checked);
}
