import type { Messages } from "./en";

export const messages: Messages = {
  title: "Comparar generadores de SDK: sdkloom, OpenAPI Generator, Kiota y servicios alojados",
  description: "Cómo se compara sdkloom con los SDK escritos a mano, los generadores OpenAPI de código abierto y los servicios comerciales de SDK: lógica de cliente, pruebas entre lenguajes, dependencias, cambios incompatibles y coste.",
  crumbHome: "Inicio",
  crumb: "Comparar",
  kicker: "Comparar",
  heading: "Cómo elegir un generador de SDK",
  lede: "Todos los enfoques convierten la descripción de una API en SDK. Se diferencian en lo que ocurre alrededor de las llamadas: lógica propia, pruebas, dependencias y versionado. Cuando sdkloom no es la opción adecuada, esta página lo dice.",
  columns: ["SDK escritos a mano", "OpenAPI Generator, Kiota y otros generadores de código abierto a partir de especificaciones", "Servicios comerciales de SDK", "sdkloom"],
  rows: [
    ["Entrada", "Ninguna; código por lenguaje", "Un documento OpenAPI", "Un documento OpenAPI (algunos también su propio formato)", "Una definición en TypeScript; se puede importar OpenAPI 3.x"],
    ["Lenguajes", "Los que permita tu plantilla", "Muchos (decenas en OpenAPI Generator)", "Varios, según el plan", "Seis: TypeScript, Python, Java, Go, Rust, C#"],
    ["Lógica de cliente (autenticación, reintentos, firma, reglas)", "Se escribe por lenguaje", "Normalmente por lenguaje, en plantillas o con ediciones a mano", "Normalmente configuración más código personalizado por lenguaje", "Se escribe una vez en TypeScript, se transpila y se comprueba que los resultados sean idénticos"],
    ["Pruebas", "Un conjunto por lenguaje", "Normalmente por lenguaje", "Varía", "Un único conjunto de escenarios ejecutado contra cada SDK y versión de entorno de ejecución"],
    ["Dependencias de ejecución del SDK", "A tu elección", "Normalmente una biblioteca HTTP o JSON, o un paquete de entorno de ejecución", "Varía", "Solo la biblioteca estándar"],
    ["Comprobación de cambios incompatibles", "Revisión a ojo", "Normalmente sobre la especificación, si es que se hace", "Varía", "Por lenguaje; determina la versión"],
    ["Clientes asíncronos", "Por lenguaje, normalmente con una segunda biblioteca", "Varía según la plantilla", "Varía", "Opcional en Python (asyncio) y Rust (cualquier ejecutor), solo con la biblioteca estándar: las llamadas se ejecutan en hilos"],
    ["Entornos de ejecución antiguos", "Si alguien se acuerda", "Varía según la plantilla", "Varía", "Se prueban el más antiguo y el más reciente; paquetes opcionales para Python 2.7 y Java 8"],
    ["Dónde se ejecuta, coste", "Tu equipo", "En local; gratis", "Servicio alojado; de pago", "En local; gratis (Apache-2.0)"],
  ],
  fitTitle: "Elige sdkloom cuando…",
  goodTitle: "Buen encaje",
  good: [
    "Publicas (o planeas publicar) SDK en dos o más de los seis lenguajes.",
    "Tus SDK llevan lógica real: flujos de autenticación, firma de peticiones, reintentos, comisiones, validación.",
    "Tus usuarios usan entornos de ejecución antiguos y no puedes romperlos.",
    "Quieres código fuente sencillo, sin dependencias de ejecución y sin servicio alojado.",
  ],
  elsewhereTitle: "Mejor busca otra opción",
  elsewhere: [
    "Necesitas un lenguaje distinto de TypeScript, Python, Java, Go, Rust y C#.",
    "Tu API depende hoy de WebSockets, cookies o modelos recursivos.",
    "Quieres una plataforma alojada con documentación y publicación gestionadas.",
  ],
  faqTitle: "Preguntas",
  faq: [
    { q: "¿Cuándo debería usar sdkloom en lugar de OpenAPI Generator?", a: "Cuando publicas SDK en varios de TypeScript, Python, Java, Go, Rust y C# y quieres escribir una sola vez la lógica de cliente personalizada, tener SDK sin dependencias de terceros, ejecutar un único conjunto de pruebas contra cada SDK y entorno de ejecución, y valorar los cambios incompatibles por lenguaje. Si necesitas un lenguaje que sdkloom no genera, OpenAPI Generator cubre muchos más lenguajes." },
    { q: "¿Es sdkloom una alternativa a Stainless, Speakeasy o Fern?", a: "Resuelve el mismo problema, generar y mantener SDK en varios lenguajes, como una herramienta de línea de comandos de código abierto que se ejecuta en tu máquina, sin cuenta ni servicio alojado. Las plataformas alojadas ofrecen cosas que sdkloom no ofrece, como canales de publicación gestionados y alojamiento de documentación." },
    { q: "¿Qué no hace todavía sdkloom?", a: "No admite operaciones HEAD, parámetros de cookie, modelos recursivos, uniones de objetos sin discriminador, E/S no bloqueante en los clientes asíncronos opcionales de Python y Rust (ejecutan llamadas bloqueantes en hilos) ni WebSockets." },
  ],
};
