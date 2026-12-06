import type { Messages } from "./en";

export const messages: Messages = {
  title: "SDK-Generatoren im Vergleich: sdkloom, OpenAPI Generator, Kiota und gehostete Dienste",
  description: "Wie sich sdkloom gegenüber handgeschriebenen SDKs, Open-Source-OpenAPI-Generatoren und kommerziellen SDK-Diensten schlägt: Client-Logik, Tests über Sprachen hinweg, Abhängigkeiten, Breaking Changes und Kosten.",
  crumbHome: "Startseite",
  crumb: "Vergleich",
  kicker: "Vergleich",
  heading: "Einen SDK-Generator auswählen",
  lede: "Jeder Ansatz macht aus einer API-Beschreibung SDKs. Unterschiede gibt es bei allem rund um die Aufrufe: eigene Logik, Tests, Abhängigkeiten und Versionierung. Wo sdkloom nicht die richtige Wahl ist, sagt diese Seite das offen.",
  columns: ["Handgeschriebene SDKs", "OpenAPI Generator, Kiota und andere Open-Source-Generatoren für API-Spezifikationen", "Kommerzielle SDK-Dienste", "sdkloom"],
  rows: [
    ["Eingabe", "Keine; Code pro Sprache", "Ein OpenAPI-Dokument", "Ein OpenAPI-Dokument (einige auch ein eigenes Format)", "Eine TypeScript-Definition; OpenAPI 3.x lässt sich importieren"],
    ["Sprachen", "So viele, wie Ihr Team abdeckt", "Viele (bei OpenAPI Generator Dutzende)", "Mehrere, je nach Tarif", "Sechs: TypeScript, Python, Java, Go, Rust, C#"],
    ["Client-Logik (Authentifizierung, Wiederholungen, Signieren, Regeln)", "Pro Sprache geschrieben", "In der Regel pro Sprache, in Templates oder per Handarbeit", "In der Regel Konfiguration plus eigener Code pro Sprache", "Einmal in TypeScript geschrieben, transpiliert und auf identische Ergebnisse geprüft"],
    ["Tests", "Eine Testsuite pro Sprache", "In der Regel pro Sprache", "Unterschiedlich", "Ein Szenarioset, das gegen jedes SDK und jede Laufzeitversion läuft"],
    ["Laufzeitabhängigkeiten des SDK", "Ihre Entscheidung", "In der Regel eine HTTP- oder JSON-Bibliothek oder ein Laufzeitpaket", "Unterschiedlich", "Nur die Standardbibliothek"],
    ["Prüfung auf Breaking Changes", "Prüfung per Augenschein", "In der Regel auf Ebene der Spezifikation, wenn überhaupt", "Unterschiedlich", "Pro Sprache; bestimmt die Version"],
    ["Asynchrone Clients", "Pro Sprache, meist mit einer zweiten Bibliothek", "Je nach Template unterschiedlich", "Unterschiedlich", "Optional für Python (asyncio) und Rust (beliebiger Executor), nur Standardbibliothek: Aufrufe laufen in Threads"],
    ["Alte Laufzeiten", "Wenn sich jemand erinnert", "Je nach Template unterschiedlich", "Unterschiedlich", "Älteste und neueste Version getestet; optionale Pakete für Python 2.7 und Java 8"],
    ["Wo es läuft, Kosten", "Ihr Team", "Lokal; kostenlos", "Gehosteter Dienst; kostenpflichtig", "Lokal; kostenlos (Apache-2.0)"],
  ],
  fitTitle: "sdkloom passt, wenn …",
  goodTitle: "Gute Wahl",
  good: [
    "Sie SDKs in zwei oder mehr der sechs Sprachen veröffentlichen (oder planen).",
    "Ihre SDKs echte Logik enthalten: Authentifizierungsabläufe, Request-Signierung, Wiederholungen, Gebühren, Validierung.",
    "Ihre Nutzer alte Laufzeiten einsetzen und Sie diese nicht brechen dürfen.",
    "Sie schlichten Quellcode ohne Laufzeitabhängigkeiten und ohne gehosteten Dienst wollen.",
  ],
  elsewhereTitle: "Besser woanders suchen",
  elsewhere: [
    "Sie eine Sprache außerhalb von TypeScript, Python, Java, Go, Rust und C# brauchen.",
    "Ihre API heute auf WebSockets, Cookies oder rekursive Modelle angewiesen ist.",
    "Sie eine gehostete Plattform mit verwalteter Dokumentation und Veröffentlichung möchten.",
  ],
  faqTitle: "Fragen",
  faq: [
    { q: "Wann sollte ich sdkloom statt OpenAPI Generator verwenden?", a: "Wenn Sie SDKs in mehreren der Sprachen TypeScript, Python, Java, Go, Rust und C# veröffentlichen und eigene Client-Logik nur einmal schreiben, SDKs ohne Drittanbieter-Abhängigkeiten, eine Testsuite für jedes SDK und jede Laufzeit sowie die Bewertung von Breaking Changes pro Sprache wollen. Wenn Sie eine Sprache brauchen, die sdkloom nicht erzeugt, deckt OpenAPI Generator deutlich mehr Sprachen ab." },
    { q: "Ist sdkloom eine Alternative zu Stainless, Speakeasy oder Fern?", a: "Es löst dasselbe Problem, nämlich mehrsprachige SDKs zu erzeugen und zu pflegen, als Open-Source-Kommandozeilenwerkzeug, das auf Ihrem Rechner läuft, ohne Konto und ohne gehosteten Dienst. Gehostete Plattformen bieten Dinge, die sdkloom nicht bietet, etwa verwaltete Veröffentlichungs-Pipelines und Dokumentations-Hosting." },
    { q: "Was kann sdkloom noch nicht?", a: "Es gibt keine HEAD-Operationen, Cookie-Parameter, rekursiven Modelle, Vereinigungen von Objekten ohne Diskriminator, kein nicht blockierendes I/O in den optionalen asynchronen Python- und Rust-Clients (sie führen blockierende Aufrufe in Threads aus) und keine WebSockets." },
  ],
};
