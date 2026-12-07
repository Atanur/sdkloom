// 日本語：/languages/ ページ。コード、コマンド、識別子、数値は翻訳しません。
import type { Messages } from "./en";

export const messages: Messages = {
  title: "TypeScript、Python、Java、Go、Rust、C# 向け SDK ジェネレーター",
  description: "1 つの TypeScript 定義または OpenAPI ドキュメントから、HTTP API 向けの各言語らしい依存ゼロの SDK を TypeScript、Python、Java、Go、Rust、C# で生成します。",
  crumbHome: "ホーム",
  crumb: "対応言語",
  kicker: "対応言語",
  heading: "1 つの定義から 6 つの言語へ",
  lede: "どの SDK も同じ定義から生成され、その言語の標準ライブラリだけを使い、対応する最も古いランタイムと最新のランタイムで同じ {scenarios} 個のシナリオに合格します。",
  cardTitle: "{name} SDK ジェネレーター",
  cardLines: "payments サンプルで {lines} 行を生成 · {registry}",
  items: {
    typescript: { registry: "npm", runtimes: "Node.js 18 以降（18 と 24 でテスト）。Web 標準の API だけを使うので、同じパッケージが Deno、Bun、ブラウザー、エッジワーカーで動きます。" },
    python: { registry: "PyPI (wheel)", runtimes: "Python 3.8 以降（3.8 と 3.15 でテスト）。同じ API を持つ、オプトインの Python 2.7 向けパッケージもあります。" },
    java: { registry: "Maven Central", runtimes: "java.net.http を使う Java 11 以降（11 と 21 でテスト）。HttpURLConnection を使う、オプトインの Java 8 向けパッケージもあります。" },
    go: { registry: "Go modules（リリースにタグを付ける）", runtimes: "Go 1.18 以降（1.18 と 1.26 でテスト）。" },
    rust: { registry: "crates.io", runtimes: "Rust 1.70 以降（1.70 と 1.99 でテスト）。クレートは std::net 上の平文 HTTP で通信します。https には、`sdkloom adapter rust ureq`（または `reqwest`）でプロジェクトに TLS の Transport を書き出すか、すでに使っている TLS ライブラリで作った Transport を渡してください。アダプターは SDK ではなくアプリケーションの依存関係です。" },
    csharp: { registry: "NuGet", runtimes: ".NET 8+ 向けの netstandard2.1 ライブラリ 1 つ（.NET 8 と 10 の SDK でテスト）。" },
  },
};
