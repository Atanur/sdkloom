// One entry point: middleware source → checked → Python, Java, Go or Rust.

import type { Field, LogicFunction } from "@sdkloom/ir";
import { checkLogic, checkMiddleware, type Checked } from "./check.ts";
import { emitGo } from "./emit-go.ts";
import { emitJava } from "./emit-java.ts";
import { emitCSharp } from "./emit-csharp.ts";
import { emitRust } from "./emit-rust.ts";
import { emitPython } from "./emit-python.ts";
import { TranspileError } from "./errors.ts";
import { parseLogic, parseMiddleware } from "./parser.ts";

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
  return emit(checkMiddleware(parseMiddleware(middleware.name, middleware.source), middleware.config), target, options);
}

/**
 * Transpiles one logic function to a function of the same name whose parameters are its inputs, in order; throws
 * TranspileError when it is outside the subset. Go and Rust results also carry an error, Java and C# throw.
 */
export function transpileLogic(logic: LogicFunction, source: string, target: Target): string {
  try {
    return emit(checkLogic(parseLogic(logic.name, source), logic.input, logic.returns), target, {});
  } catch (error: unknown) {
    if (!(error instanceof TranspileError)) throw error;
    const renamed = new TranspileError(logic.name, error.line, "", error.rule);
    renamed.message = error.message.replace(`middleware ${logic.name},`, `logic function ${logic.name},`);
    throw renamed;
  }
}

function emit(checked: Checked, target: Target, options: TranspileOptions): string {
  if (target === "python") return emitPython(checked, options.configKey ?? ((name) => name));
  if (target === "rust") return emitRust(checked);
  if (target === "csharp") return emitCSharp(checked);
  return target === "go" ? emitGo(checked) : emitJava(checked);
}
