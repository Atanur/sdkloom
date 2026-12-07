// Deutsch: die Seite /languages/. Code, Befehle, Bezeichner und Zahlen werden nicht übersetzt.
import type { Messages } from "./en";

export const messages: Messages = {
  title: "SDK-Generator für TypeScript, Python, Java, Go, Rust und C#",
  description: "Erzeugen Sie idiomatische, abhängigkeitsfreie SDKs für Ihre HTTP-API in TypeScript, Python, Java, Go, Rust und C# aus einer TypeScript-Definition oder einem OpenAPI-Dokument.",
  crumbHome: "Startseite",
  crumb: "Sprachen",
  kicker: "Sprachen",
  heading: "Sechs Sprachen aus einer Definition",
  lede: "Jedes SDK wird aus derselben Definition erzeugt, nutzt nur die Standardbibliothek seiner Sprache und besteht auf der ältesten und der neuesten unterstützten Laufzeit dieselben {scenarios} Szenarien.",
  cardTitle: "{name}-SDK-Generator",
  cardLines: "{lines} Zeilen für das Beispiel payments erzeugt · {registry}",
  items: {
    typescript: { registry: "npm", runtimes: "Node.js 18 und neuer (getestet mit 18 und 24). Es werden nur Web-Standard-APIs verwendet, daher läuft dasselbe Paket in Deno, Bun, Browsern und Edge-Workern." },
    python: { registry: "PyPI (wheel)", runtimes: "Python 3.8 und neuer (getestet mit 3.8 und 3.15), dazu ein optionales Paket für Python 2.7 mit derselben API." },
    java: { registry: "Maven Central", runtimes: "Java 11 und neuer mit java.net.http (getestet mit 11 und 21), dazu ein optionales Java-8-Paket, das HttpURLConnection nutzt." },
    go: { registry: "Go-Module (Release taggen)", runtimes: "Go 1.18 und neuer (getestet mit 1.18 und 1.26)." },
    rust: { registry: "crates.io", runtimes: "Rust 1.70 und neuer (getestet mit 1.70 und 1.99). Die Crate spricht einfaches HTTP über std::net; für https schreibt `sdkloom adapter rust ureq` (oder `reqwest`) einen TLS-Transport in Ihr Projekt, oder Sie übergeben einen Transport, der auf der bereits genutzten TLS-Bibliothek aufbaut; der Adapter ist eine Abhängigkeit Ihrer Anwendung, nicht des SDK." },
    csharp: { registry: "NuGet", runtimes: "Eine netstandard2.1-Bibliothek für .NET 8+ (getestet mit den SDKs von .NET 8 und 10)." },
  },
};
