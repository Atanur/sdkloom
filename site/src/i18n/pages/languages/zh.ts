// 简体中文：/languages/ 页面。代码、命令、标识符和数字不翻译。
import type { Messages } from "./en";

export const messages: Messages = {
  title: "适用于 TypeScript、Python、Java、Go、Rust 和 C# 的 SDK 生成器",
  description: "从一份 TypeScript 定义或 OpenAPI 文档，为你的 HTTP API 生成符合各语言习惯、零依赖的 TypeScript、Python、Java、Go、Rust 和 C# SDK。",
  crumbHome: "首页",
  crumb: "语言",
  kicker: "语言",
  heading: "一份定义，六种语言",
  lede: "每个 SDK 都由同一份定义生成，只使用其语言的标准库，并在受支持的最旧和最新运行时上通过同样的 {scenarios} 个场景。",
  cardTitle: "{name} SDK 生成器",
  cardLines: "为 payments 示例生成了 {lines} 行 · {registry}",
  items: {
    typescript: { registry: "npm", runtimes: "Node.js 18 及更高版本（在 18 和 24 上测试）。只使用 Web 标准 API，因此同一个包可以运行在 Deno、Bun、浏览器和边缘 Worker 上。" },
    python: { registry: "PyPI (wheel)", runtimes: "Python 3.8 及更高版本（在 3.8 和 3.15 上测试），另有可选的 Python 2.7 包，API 相同。" },
    java: { registry: "Maven Central", runtimes: "Java 11 及更高版本，使用 java.net.http（在 11 和 21 上测试），另有可选的 Java 8 包，使用 HttpURLConnection。" },
    go: { registry: "Go modules（给发布打 tag）", runtimes: "Go 1.18 及更高版本（在 1.18 和 1.26 上测试）。" },
    rust: { registry: "crates.io", runtimes: "Rust 1.70 及更高版本（在 1.70 和 1.99 上测试）。该 crate 通过 std::net 使用明文 HTTP；如需 https，运行 `sdkloom adapter rust ureq`（或 `reqwest`）即可把 TLS Transport 写入你的项目，也可以提供基于你已在用的 TLS 库构建的 Transport；该适配器是你应用的依赖，而不是 SDK 的依赖。" },
    csharp: { registry: "NuGet", runtimes: "一个 netstandard2.1 库，适用于 .NET 8+（使用 .NET 8 和 10 SDK 测试）。" },
  },
};
