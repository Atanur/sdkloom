// sdkloom init — creates a small working SDK project in the current directory.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Io } from "../io.ts";
import { CONFIG_FILE } from "../project.ts";
import { TEMPLATE_FILES } from "../templates.ts";

export function initCommand(io: Io, targets?: string): number {
  if (existsSync(join(io.cwd, CONFIG_FILE))) {
    io.err(`${io.cwd} already contains ${CONFIG_FILE}`);
    return 1;
  }
  const existing = TEMPLATE_FILES.find(([path]) => existsSync(join(io.cwd, path)));
  if (existing !== undefined) {
    io.err(`${existing[0]} already exists; not overwriting it`);
    return 1;
  }

  // اگر فلگ targets داده شده باشد، فایل‌ها را بر اساس آن فیلتر می‌کنیم (فعلاً فقط برای نمونه)
  const requestedTargets = targets ? targets.split(",") : undefined;

  for (const [path, text] of TEMPLATE_FILES) {
    mkdirSync(dirname(join(io.cwd, path)), { recursive: true });
    writeFileSync(join(io.cwd, path), text);
  }
  
  io.out("created a petstore SDK project:");
  TEMPLATE_FILES.forEach(([path]) => io.out(`  ${path}`));
  
  if (requestedTargets) {
    io.out(`targets requested: ${requestedTargets.join(", ")}`);
  }
  
  io.out("next: sdkloom build, then sdkloom test");
  return 0;
}
