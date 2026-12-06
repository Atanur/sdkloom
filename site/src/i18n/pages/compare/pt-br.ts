import type { Messages } from "./en";

export const messages: Messages = {
  title: "Comparar geradores de SDK: sdkloom, OpenAPI Generator, Kiota e serviços hospedados",
  description: "Como o sdkloom se compara a SDKs escritos à mão, geradores OpenAPI de código aberto e serviços comerciais de SDK: lógica de cliente, testes entre linguagens, dependências, mudanças incompatíveis e custo.",
  crumbHome: "Início",
  crumb: "Comparar",
  kicker: "Comparar",
  heading: "Como escolher um gerador de SDK",
  lede: "Todas as abordagens transformam a descrição de uma API em SDKs. A diferença está no que acontece em volta das chamadas: lógica personalizada, testes, dependências e versionamento. Quando o sdkloom não é a escolha certa, esta página diz isso.",
  columns: ["SDKs escritos à mão", "OpenAPI Generator, Kiota e outros geradores de código aberto a partir de especificações", "Serviços comerciais de SDK", "sdkloom"],
  rows: [
    ["Entrada", "Nenhuma; código por linguagem", "Um documento OpenAPI", "Um documento OpenAPI (alguns também aceitam um formato próprio)", "Uma definição em TypeScript; é possível importar OpenAPI 3.x"],
    ["Linguagens", "As que sua equipe der conta", "Muitas (dezenas no OpenAPI Generator)", "Várias, conforme o plano", "Seis: TypeScript, Python, Java, Go, Rust, C#"],
    ["Lógica de cliente (autenticação, novas tentativas, assinatura, regras)", "Escrita por linguagem", "Normalmente por linguagem, em templates ou com edições manuais", "Normalmente configuração mais código personalizado por linguagem", "Escrita uma vez em TypeScript, transpilada, com verificação de que os resultados são idênticos"],
    ["Testes", "Uma suíte por linguagem", "Normalmente por linguagem", "Varia", "Um único conjunto de cenários executado contra cada SDK e versão de runtime"],
    ["Dependências de execução do SDK", "Escolha sua", "Normalmente uma biblioteca HTTP ou JSON, ou um pacote de runtime", "Varia", "Somente a biblioteca padrão"],
    ["Verificação de mudanças incompatíveis", "Revisão no olho", "Normalmente sobre a especificação, se houver", "Varia", "Por linguagem; define a versão"],
    ["Clientes assíncronos", "Por linguagem, geralmente com uma segunda biblioteca", "Varia conforme o template", "Varia", "Opcional em Python (asyncio) e Rust (qualquer executor), somente com a biblioteca padrão: as chamadas rodam em threads"],
    ["Runtimes antigos", "Se alguém lembrar", "Varia conforme o template", "Varia", "O mais antigo e o mais recente são testados; pacotes opcionais para Python 2.7 e Java 8"],
    ["Onde roda, custo", "Sua equipe", "Localmente; gratuito", "Serviço hospedado; pago", "Localmente; gratuito (Apache-2.0)"],
  ],
  fitTitle: "Escolha o sdkloom quando…",
  goodTitle: "Boa opção",
  good: [
    "Você publica (ou planeja publicar) SDKs em duas ou mais das seis linguagens.",
    "Seus SDKs carregam lógica de verdade: fluxos de autenticação, assinatura de requisições, novas tentativas, taxas, validação.",
    "Seus usuários usam runtimes antigos e você não pode quebrá-los.",
    "Você quer código-fonte simples, sem dependências de execução e sem serviço hospedado.",
  ],
  elsewhereTitle: "Procure outra opção",
  elsewhere: [
    "Você precisa de uma linguagem fora de TypeScript, Python, Java, Go, Rust e C#.",
    "Sua API hoje depende de WebSockets, cookies ou modelos recursivos.",
    "Você quer uma plataforma hospedada com documentação e publicação gerenciadas.",
  ],
  faqTitle: "Perguntas",
  faq: [
    { q: "Quando devo usar o sdkloom em vez do OpenAPI Generator?", a: "Quando você publica SDKs em várias das linguagens TypeScript, Python, Java, Go, Rust e C# e quer escrever a lógica de cliente personalizada uma só vez, ter SDKs sem dependências de terceiros, executar uma única suíte de testes contra cada SDK e runtime, e classificar as mudanças incompatíveis por linguagem. Se você precisa de uma linguagem que o sdkloom não gera, o OpenAPI Generator cobre muito mais linguagens." },
    { q: "O sdkloom é uma alternativa ao Stainless, Speakeasy ou Fern?", a: "Ele resolve o mesmo problema, gerar e manter SDKs em várias linguagens, como uma ferramenta de linha de comando de código aberto que roda na sua máquina, sem conta nem serviço hospedado. As plataformas hospedadas oferecem coisas que o sdkloom não oferece, como pipelines de publicação gerenciados e hospedagem de documentação." },
    { q: "O que o sdkloom ainda não faz?", a: "Não há operações HEAD, parâmetros de cookie, modelos recursivos, uniões de objetos sem discriminador, E/S não bloqueante nos clientes assíncronos opcionais de Python e Rust (eles executam chamadas bloqueantes em threads) nem WebSockets." },
  ],
};
