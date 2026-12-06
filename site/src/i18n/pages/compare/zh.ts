import type { Messages } from "./en";

export const messages: Messages = {
  title: "SDK 生成器对比：sdkloom、OpenAPI Generator、Kiota 与托管服务",
  description: "sdkloom 与手写 SDK、开源 OpenAPI 生成器和商业 SDK 服务的对比：客户端逻辑、跨语言测试、依赖、破坏性变更与成本。",
  crumbHome: "首页",
  crumb: "对比",
  kicker: "对比",
  heading: "如何选择 SDK 生成器",
  lede: "各种方案都是把 API 描述变成 SDK，区别在于调用之外的部分：自定义逻辑、测试、依赖和版本管理。如果 sdkloom 并不适合你，本页也会直说。",
  columns: ["手写 SDK", "OpenAPI Generator、Kiota 及其他开源规范生成器", "商业 SDK 服务", "sdkloom"],
  rows: [
    ["输入", "无；每种语言各写一套代码", "一份 OpenAPI 文档", "一份 OpenAPI 文档（部分服务也支持自有格式）", "一份 TypeScript 定义；可导入 OpenAPI 3.x"],
    ["语言", "取决于你有多少人手", "很多（OpenAPI Generator 支持数十种）", "若干种，视套餐而定", "六种：TypeScript、Python、Java、Go、Rust、C#"],
    ["客户端逻辑（认证、重试、签名、规则）", "每种语言各写一遍", "通常按语言处理，通过模板或手动修改", "通常是配置加上各语言的自定义代码", "用 TypeScript 写一次，转译到各语言，并检查结果一致"],
    ["测试", "每种语言一套", "通常按语言各自测试", "不一定", "同一组场景在每个 SDK 和每个运行时版本上运行"],
    ["SDK 运行时依赖", "由你决定", "通常是 HTTP 或 JSON 库，或一个运行时包", "不一定", "仅使用标准库"],
    ["破坏性变更检查", "人工审查", "通常针对规范进行，甚至可能没有", "不一定", "按语言检查；并确定版本号"],
    ["异步客户端", "按语言处理，通常要再引入一个库", "视模板而定", "不一定", "Python（asyncio）和 Rust（任意执行器）可选启用，仅用标准库：调用在线程上运行"],
    ["旧版运行时", "看有没有人记得", "视模板而定", "不一定", "测试最旧和最新版本；可选的 Python 2.7 和 Java 8 包"],
    ["运行位置与成本", "你的团队", "本地运行；免费", "托管服务；付费", "本地运行；免费（Apache-2.0）"],
  ],
  fitTitle: "这些情况适合选 sdkloom…",
  goodTitle: "适合",
  good: [
    "你正在发布（或计划发布）六种语言中两种及以上的 SDK。",
    "你的 SDK 包含真实的逻辑：认证流程、请求签名、重试、费用、校验。",
    "你的用户还在使用旧版运行时，而你不能让他们出问题。",
    "你想要没有运行时依赖的朴素源码，也不想依赖托管服务。",
  ],
  elsewhereTitle: "建议另选",
  elsewhere: [
    "你需要 TypeScript、Python、Java、Go、Rust 和 C# 之外的语言。",
    "你的 API 目前依赖 WebSockets、Cookie 或递归模型。",
    "你想要带托管文档和发布功能的托管平台。",
  ],
  faqTitle: "常见问题",
  faq: [
    { q: "什么时候应该用 sdkloom 而不是 OpenAPI Generator？", a: "当你要发布 TypeScript、Python、Java、Go、Rust 和 C# 中的多种语言的 SDK，并希望自定义客户端逻辑只写一次、SDK 不含第三方依赖、同一套测试在每个 SDK 和运行时上运行、并按语言评定破坏性变更时。如果你需要 sdkloom 不生成的语言，OpenAPI Generator 支持的语言要多得多。" },
    { q: "sdkloom 是 Stainless、Speakeasy 或 Fern 的替代品吗？", a: "它解决的是同一个问题，即生成并维护多语言 SDK，只不过它是一个开源命令行工具，在你自己的机器上运行，不需要账号，也没有托管服务。托管平台提供一些 sdkloom 没有的功能，例如托管的发布流水线和文档托管。" },
    { q: "sdkloom 目前还不支持什么？", a: "不支持 HEAD 操作、Cookie 参数、递归模型、没有判别字段的对象联合类型、可选的异步 Python 和 Rust 客户端中的非阻塞 I/O（它们在线程上运行阻塞调用），以及 WebSockets。" },
  ],
};
