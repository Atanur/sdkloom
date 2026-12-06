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

  // پردازش تارگت‌های درخواستی
  let targetConfig = 'targets: { typescript: { package: "petstore-sdk" } },';
  if (targets) {
    const requested = targets.split(",").map((t) => t.trim());
    const targetLines = requested.map((t) => `    ${t}: { package: "petstore-sdk-${t}" }`).join(",\n");
    targetConfig = `targets: {\n${targetLines}\n  },`;
    io.out(`Configuring targets: ${requested.join(", ")}`);
  }

  for (const [path, text] of TEMPLATE_FILES) {
    mkdirSync(dirname(join(io.cwd, path)), { recursive: true });
    
    // اگر فایل کانفیگ است، محتوای آن را با تارگت‌های سفارشی جایگزین می‌کنیم
    let fileContent = text;
    if (path === "sdkloom.config.ts") {
      fileContent = text.replace(
        'targets: { typescript: { package: "petstore-sdk" } },',
        targetConfig
      );
    }
    
    writeFileSync(join(io.cwd, path), fileContent);
  }
  
  io.out("created a petstore SDK project:");
  TEMPLATE_FILES.forEach(([path]) => io.out(`  ${path}`));
  io.out("next: sdkloom build, then sdkloom test");
  return 0;
}
