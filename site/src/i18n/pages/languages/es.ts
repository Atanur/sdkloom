// Español: página /languages/. El código, los comandos, los identificadores y los números no se traducen.
import type { Messages } from "./en";

export const messages: Messages = {
  title: "Generador de SDK para TypeScript, Python, Java, Go, Rust y C#",
  description: "Genera SDK idiomáticos y sin dependencias para tu API HTTP en TypeScript, Python, Java, Go, Rust y C# a partir de una sola definición en TypeScript o de un documento OpenAPI.",
  crumbHome: "Inicio",
  crumb: "Lenguajes",
  kicker: "Lenguajes",
  heading: "Seis lenguajes a partir de una definición",
  lede: "Cada SDK se genera a partir de la misma definición, usa solo la biblioteca estándar de su lenguaje y pasa los mismos {scenarios} escenarios en el runtime compatible más antiguo y en el más reciente.",
  cardTitle: "Generador de SDK para {name}",
  cardLines: "{lines} líneas generadas para el ejemplo payments · {registry}",
  items: {
    typescript: { registry: "npm", runtimes: "Node.js 18 y posteriores (probado en 18 y 24). Solo usa APIs estándar de la web, así que el mismo paquete funciona en Deno, Bun, navegadores y edge workers." },
    python: { registry: "PyPI (wheel)", runtimes: "Python 3.8 y posteriores (probado en 3.8 y 3.15), más un paquete opcional para Python 2.7 con la misma API." },
    java: { registry: "Maven Central", runtimes: "Java 11 y posteriores con java.net.http (probado en 11 y 21), más un paquete opcional para Java 8 que usa HttpURLConnection." },
    go: { registry: "Módulos de Go (etiqueta la versión)", runtimes: "Go 1.18 y posteriores (probado en 1.18 y 1.26)." },
    rust: { registry: "crates.io", runtimes: "Rust 1.70 y posteriores (probado en 1.70 y 1.99). El crate habla HTTP plano sobre std::net; para https, `sdkloom adapter rust ureq` (o `reqwest`) escribe un Transport TLS en tu proyecto, o puedes darle uno construido sobre la biblioteca TLS que ya usas; el adaptador es una dependencia de tu aplicación, no del SDK." },
    csharp: { registry: "NuGet", runtimes: "Una biblioteca netstandard2.1 para .NET 8+ (probada con los SDK de .NET 8 y 10)." },
  },
};
