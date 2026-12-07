// Türkçe: /languages/ sayfası. Kod, komutlar, tanımlayıcılar ve sayılar çevrilmez.
import type { Messages } from "./en";

export const messages: Messages = {
  title: "TypeScript, Python, Java, Go, Rust ve C# için SDK üretici",
  description: "HTTP API'niz için TypeScript, Python, Java, Go, Rust ve C# dillerinde deyimsel, bağımlılıksız SDK'ları tek bir TypeScript tanımından veya bir OpenAPI belgesinden üretin.",
  crumbHome: "Ana sayfa",
  crumb: "Diller",
  kicker: "Diller",
  heading: "Tek tanımdan altı dil",
  lede: "Her SDK aynı tanımdan üretilir, yalnızca kendi dilinin standart kitaplığını kullanır ve desteklenen en eski ve en yeni çalışma zamanında aynı {scenarios} senaryoyu geçer.",
  cardTitle: "{name} SDK üreticisi",
  cardLines: "Ödeme örneği için üretilen {lines} satır · {registry}",
  items: {
    typescript: { registry: "npm", runtimes: "Node.js 18 ve üzeri (18 ve 24'te test edilir). Yalnızca web standardı API'ler kullanıldığı için aynı paket Deno, Bun, tarayıcılar ve edge worker'larda çalışır." },
    python: { registry: "PyPI (wheel)", runtimes: "Python 3.8 ve üzeri (3.8 ve 3.15'te test edilir); ayrıca aynı API'ye sahip, isteğe bağlı bir Python 2.7 paketi." },
    java: { registry: "Maven Central", runtimes: "java.net.http ile Java 11 ve üzeri (11 ve 21'de test edilir); ayrıca HttpURLConnection kullanan, isteğe bağlı bir Java 8 paketi." },
    go: { registry: "Go modülleri (sürümü etiketleyin)", runtimes: "Go 1.18 ve üzeri (1.18 ve 1.26'da test edilir)." },
    rust: { registry: "crates.io", runtimes: "Rust 1.70 ve üzeri (1.70 ve 1.99'da test edilir). Crate, std::net üzerinden düz HTTP konuşur; https için `sdkloom adapter rust ureq` (veya `reqwest`) projenize bir TLS Transport yazar, ya da zaten kullandığınız TLS kitaplığıyla oluşturulmuş bir Transport verebilirsiniz; adaptör uygulamanızın bağımlılığıdır, SDK'nın değil." },
    csharp: { registry: "NuGet", runtimes: ".NET 8+ için tek bir netstandard2.1 kitaplığı (.NET 8 ve 10 SDK'larıyla test edilir)." },
  },
};
