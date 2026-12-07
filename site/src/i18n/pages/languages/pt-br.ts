// Português (Brasil): página /languages/. Código, comandos, identificadores e números não são traduzidos.
import type { Messages } from "./en";

export const messages: Messages = {
  title: "Gerador de SDK para TypeScript, Python, Java, Go, Rust e C#",
  description: "Gere SDKs idiomáticos e sem dependências para sua API HTTP em TypeScript, Python, Java, Go, Rust e C# a partir de uma única definição em TypeScript ou de um documento OpenAPI.",
  crumbHome: "Início",
  crumb: "Linguagens",
  kicker: "Linguagens",
  heading: "Seis linguagens a partir de uma definição",
  lede: "Cada SDK é gerado a partir da mesma definição, usa apenas a biblioteca padrão da sua linguagem e passa nos mesmos {scenarios} cenários no runtime suportado mais antigo e no mais recente.",
  cardTitle: "Gerador de SDK para {name}",
  cardLines: "{lines} linhas geradas para o exemplo payments · {registry}",
  items: {
    typescript: { registry: "npm", runtimes: "Node.js 18 ou superior (testado no 18 e no 24). Usa apenas APIs padrão da web, então o mesmo pacote roda em Deno, Bun, navegadores e edge workers." },
    python: { registry: "PyPI (wheel)", runtimes: "Python 3.8 ou superior (testado no 3.8 e no 3.15), além de um pacote opcional para Python 2.7 com a mesma API." },
    java: { registry: "Maven Central", runtimes: "Java 11 ou superior com java.net.http (testado no 11 e no 21), além de um pacote opcional para Java 8 que usa HttpURLConnection." },
    go: { registry: "Módulos Go (marque a versão com uma tag)", runtimes: "Go 1.18 ou superior (testado no 1.18 e no 1.26)." },
    rust: { registry: "crates.io", runtimes: "Rust 1.70 ou superior (testado no 1.70 e no 1.99). O crate fala HTTP puro sobre std::net; para https, `sdkloom adapter rust ureq` (ou `reqwest`) escreve um Transport TLS no seu projeto, ou você fornece um construído sobre a biblioteca TLS que já usa; o adaptador é uma dependência da sua aplicação, não do SDK." },
    csharp: { registry: "NuGet", runtimes: "Uma biblioteca netstandard2.1 para .NET 8+ (testada com os SDKs do .NET 8 e 10)." },
  },
};
