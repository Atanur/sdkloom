import type { Messages } from "./en";

export const messages: Messages = {
  title: "SDK üreticilerini karşılaştırın: sdkloom, OpenAPI Generator, Kiota ve barındırılan hizmetler",
  description: "sdkloom'un elle yazılan SDK'lar, açık kaynaklı OpenAPI üreticileri ve ticari SDK hizmetleriyle karşılaştırması: istemci mantığı, diller arası testler, bağımlılıklar, geriye dönük uyumsuz değişiklikler ve maliyet.",
  crumbHome: "Ana sayfa",
  crumb: "Karşılaştır",
  kicker: "Karşılaştır",
  heading: "Bir SDK üreticisi seçmek",
  lede: "Her yaklaşım bir API tanımını SDK'lara dönüştürür. Farklar çağrıların çevresinde ortaya çıkar: özel mantık, testler, bağımlılıklar ve sürümleme. sdkloom'un doğru seçim olmadığı durumları bu sayfa açıkça söyler.",
  columns: ["Elle yazılan SDK'lar", "OpenAPI Generator, Kiota ve diğer açık kaynaklı şema üreticileri", "Ticari SDK hizmetleri", "sdkloom"],
  rows: [
    ["Girdi", "Yok; her dil için ayrı kod", "Bir OpenAPI belgesi", "Bir OpenAPI belgesi (bazıları kendi biçimini de kabul eder)", "Bir TypeScript tanımı; OpenAPI 3.x içe aktarılabilir"],
    ["Diller", "Kadronuzun yettiği kadar", "Çok sayıda (OpenAPI Generator için düzinelerce)", "Birkaç tane, plana göre", "Altı: TypeScript, Python, Java, Go, Rust, C#"],
    ["İstemci mantığı (kimlik doğrulama, yeniden denemeler, imzalama, kurallar)", "Her dil için ayrı yazılır", "Genellikle her dil için ayrı, şablonlarda veya elle düzenlemelerle", "Genellikle yapılandırma ve dile özgü özel kod", "TypeScript'te bir kez yazılır, çevrilir, sonuçların aynı olduğu doğrulanır"],
    ["Testler", "Her dil için ayrı bir takım", "Genellikle her dil için ayrı", "Değişir", "Her SDK'ya ve çalışma zamanı sürümüne karşı çalıştırılan tek bir senaryo kümesi"],
    ["SDK çalışma zamanı bağımlılıkları", "Size kalmış", "Genellikle bir HTTP veya JSON kütüphanesi ya da bir çalışma zamanı paketi", "Değişir", "Yalnızca standart kütüphane"],
    ["Geriye dönük uyumsuz değişiklik denetimi", "Gözle inceleme", "Genellikle şema üzerinde, yapılıyorsa", "Değişir", "Dil başına; sürümü de belirler"],
    ["Asenkron istemciler", "Dil başına, çoğunlukla ikinci bir kütüphane", "Şablona göre değişir", "Değişir", "Python (asyncio) ve Rust (herhangi bir yürütücü) için isteğe bağlı, yalnızca standart kütüphane: çağrılar iş parçacıklarında çalışır"],
    ["Eski çalışma zamanları", "Biri hatırlarsa", "Şablona göre değişir", "Değişir", "En eski ve en yeni sürüm test edilir; isteğe bağlı Python 2.7 ve Java 8 paketleri"],
    ["Nerede çalışır, maliyet", "Ekibiniz", "Yerelde; ücretsiz", "Barındırılan hizmet; ücretli", "Yerelde; ücretsiz (Apache-2.0)"],
  ],
  fitTitle: "sdkloom'u şu durumlarda seçin…",
  goodTitle: "İyi uyum",
  good: [
    "Altı dilden ikisinde veya daha fazlasında SDK yayımlıyorsunuz (ya da planlıyorsunuz).",
    "SDK'larınız gerçek mantık taşıyor: kimlik doğrulama akışları, istek imzalama, yeniden denemeler, ücretler, doğrulama.",
    "Kullanıcılarınız eski çalışma zamanları kullanıyor ve onları bozamazsınız.",
    "Çalışma zamanı bağımlılığı olmayan, sade kaynak kodu istiyorsunuz; barındırılan hizmet istemiyorsunuz.",
  ],
  elsewhereTitle: "Başka yere bakın",
  elsewhere: [
    "TypeScript, Python, Java, Go, Rust ve C# dışında bir dile ihtiyacınız var.",
    "API'niz bugün WebSockets, çerezler veya özyinelemeli modellere dayanıyor.",
    "Yönetilen dokümantasyon ve yayımlama sunan barındırılan bir platform istiyorsunuz.",
  ],
  faqTitle: "Sorular",
  faq: [
    { q: "OpenAPI Generator yerine sdkloom'u ne zaman kullanmalıyım?", a: "TypeScript, Python, Java, Go, Rust ve C# dillerinden birkaçında SDK yayımlıyorsanız ve özel istemci mantığının bir kez yazılmasını, üçüncü taraf bağımlılığı olmayan SDK'ları, her SDK ve çalışma zamanına karşı çalışan tek bir test takımını ve dil başına derecelendirilen geriye dönük uyumsuz değişiklikleri istiyorsanız. sdkloom'un üretmediği bir dile ihtiyacınız varsa OpenAPI Generator çok daha fazla dili kapsar." },
    { q: "sdkloom, Stainless, Speakeasy veya Fern'e bir alternatif mi?", a: "Aynı sorunu, yani çok dilli SDK'ların üretilmesini ve bakımını, hesap ya da barındırılan hizmet gerektirmeden makinenizde çalışan açık kaynaklı bir komut satırı aracı olarak çözer. Barındırılan platformlar sdkloom'un sunmadığı şeyler sunar; örneğin yönetilen yayımlama hatları ve dokümantasyon barındırma." },
    { q: "sdkloom henüz neleri yapmıyor?", a: "HEAD işlemleri, çerez parametreleri, özyinelemeli modeller, ayırt edici alanı olmayan nesne birleşimleri, isteğe bağlı asenkron Python ve Rust istemcilerinde engellemeyen G/Ç (engelleyen çağrıları iş parçacıklarında çalıştırırlar) ve WebSockets desteklenmiyor." },
  ],
};
