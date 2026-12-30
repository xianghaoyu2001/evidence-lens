# 实现口径：function calling、文献识别、数据库与文件解析

> 给面试官或技术评审的一页说明。只写仓库里真的有的东西；没有的明确写“没有”。

## 1. function calling 做了吗？

### 1.1 网页版：没有做多轮 function calling

新首页与旧版网页（`classic.html`）的核查请求都是一次 **Chat Completions + JSON 输出**：

```
browser /api/llm → fetch(endpoint/chat/completions, {
  model, messages: [system, user], max_tokens: 16384,
  response_format: { type: "json_object" }
})
```

- 前端只解析 `choices[0].message.content`，不发送 `tools`，不处理 `tool_calls`，没有多步工具循环。
- `/api/llm` 是 loopback 透传代理：只把 Authorization 头与 payload 转发给你填的 endpoint，不存储、不记正文/密钥。
- 网页的“抓取”是浏览器内正则/计数；引文校验是本地字符串比对，不是模型函数调用。
- 所以不能说“这个网页用 function calling 跑了工具”。
- 新版没有另写一套：`studio.js` 直接 import `plugin/lib/prompts.mjs` 与 `plugin/lib/audit.mjs`；本地上传接口也直接 import `plugin/lib/docx.mjs` / `pdf.mjs`。共享的是**函数和协议模块**，DSH Agent 侧仍通过 tools registry 调同一套实现。

### 1.2 DSH 插件：是 Host tool registry，不是 OpenAI tools 参数的循环

`plugin/index.js` 通过 `ctx.tools.register(tool)` 注册四个有 JSON Schema 的 Agent 工具：

| 工具 | 模型/Agent 用它做什么 | Host 侧实际执行 |
|---|---|---|
| `evidence_lens_read_document` | 读文件结构与摘要 | `parseDocx` / `parsePdf` |
| `evidence_lens_extract_citations` | 要引文→文献→上下文映射 | `doc.references` / `doc.citations` 本地映射 |
| `evidence_lens_summarize_document` | 要一段可核查的中文摘要 | 调 DSH `llm` 服务（本 profile 为 `deepseek-account/deepseek-flash`） |
| `evidence_lens_audit_document` | 要完整核查与报告 | 读文件 → 必要时代写摘要 → 模型 → 解析/校验 → 写本地 JSON+MD |

这层是 **Agent 可以调用的工具**：在 DSH 会话里模型可以选工具并把 JSON 参数交给 Host，Host 执行后把结果还给 Agent。它没有调用 DeepSeek API 的 `tools` 字段；实际传输由 DSH 的 pi-ai 适配层负责。可以叫 tool use / agent tools，但不要把它和“网页做了 function calling”混为一谈。

## 2. 怎么“识别文献”？

准确说：**目前是从文档里解析引文标记与参考文献条目，不是识别现实世界中的文献实体。**

### Word `.docx`

1. `JSZip` 打开原文件，读 `word/document.xml`（以及 run 级别格式）。
2. 逐段读 `w:r`；识别 `w:vertAlign="superscript"` 的 run，把其数字规范为 `[n]`，多个连续上标合成 `[4–7]` 这类范围。
3. 用段落样式/标题词/编号启发式识别 Abstract、Methods、Results、References 等。
4. 在 References 段读取编号条目，用正则抽 DOI 字符串与年份；`firstAuthor` 是启发式截取的第一作者片段。
5. 把 `[n]` 集合与 References 的 number 做一对一映射，给每个 marker 提供所在章节、上下文句子与关联文献；输出未解析编号与未被引用条目。

### PDF `.pdf`

1. `pdfjs-dist` 读文本层（`getTextContent`），不从图像猜字。
2. 按 y 坐标聚类、x 排序重建成行；文字项相对基线上移且字号较小的数字作为上标引文候选。
3. 之后与 Word 共用段落/章节/参考文献/引文编号规则。
4. 扫描 PDF 若文本层不足会明确报错；不做 OCR。公式/特殊字体可能丢上标。私有同版预览实测：63 条参考文献、80 个标记；62 条被映射，1 条公式上标未恢复并进入 `uncitedReferenceNumbers` 警告。原稿 Word 实测 63 条参考文献、83 个标记、全映射、0 未解析。

### 目前不做

- 不识别作者–年份式正文引文到文献的自动映射（只能尽力读 References 列表）。
- 不解析图/表/补充材料中的引文，不做跨语言实体对齐，不保证作者姓名的结构化正确性。
- 不检测“引文是否曲解原意”——那由后续模型核查 + 人工判断，而不是文献识别模块。
- 不判断期刊真伪、风险杂志、撤稿或利益冲突。

## 3. 接入了什么数据库？

**目前没有接入任何外部文献数据库。**

- 没有 Crossref、OpenAlex、PubMed、Semantic Scholar、CNKI 查询；
- 没有向量库、嵌入模型、全文索引或 RAG；不联网检索文献；
- 没有服务器数据库。浏览器只有 localStorage（模型设置/可选记住 Key、旧版核对记录）；DSH 插件解析缓存仅在本进程内存，报告是你指定工作区的 JSON/Markdown 文件。

所以当前只能说“抽取了用户提供的参考文献表并做了编号映射”，不能说“通过数据库核实了文献真实性”或“找到了论文”。 

### 若下一步要验证文献元数据

可以接 DOI/PMID/arXiv 做实体解析：Crossref / OpenAlex / PubMed 验证 existence、作者、年份、期刊；再单独做撤稿检查。必须说明：**元数据存在/匹配只证明这条参考文献真实存在，不能证明它支持正文摘要。** 这属于尚未实现的路线，不是现在的能力。

## 4. 具体用什么工具

| 层 | 工具/依赖 | 处理什么 | 入口 |
|---|---|---|---|
| Word | `jszip` → OOXML | 段落、标题、上标数字引文、References 表 | `plugin/lib/docx.mjs` |
| PDF | `pdfjs-dist` 文本层 | 文本行重建、上标数字候选、参考文献表 | `plugin/lib/pdf.mjs` |
| 规范化/映射 | 自有 JS/正则 | 章节、文献编号、引文→参考文献、上下文 | `plugin/lib/structure.mjs` |
| 引用校验 | 自有 JS（NFKC、去标记/空白规范化） | 模型引文是否在给定原文逐字存在；缺失自动降级 | `plugin/lib/audit.mjs` |
| 模型 | OpenAI 兼容 Chat Completions 或 DSH pi-ai | 摘要生成/逐句证据核查（单次结构化输出） | 网页 `studio.js` / 旧 `app.js` / `plugin/lib/llm.mjs` |
| 文件上传 | 本地 Node server `/api/extract` | 浏览器把原始 PDF/Word 字节交给本地解析；不经过云端转换器 | `server.mjs` |
| Agent tools | DSH `ctx.tools.register` | 四工具供 Agent 选择调用并写本地报告 | `plugin/index.js` |
| 测试 | Playwright + 本地 OpenAI-compatible mock | 端到端形状、降级、上传、报告等 | `tests/` |

**当前限制陈述（可直接用来答面试）**：

> “网页端目前是单轮结构化模型调用，没有做多轮 function calling；工具调用是在 DSH 插件层做的。文献识别目前是本地解析，不是数据库检索：Word 用 JSZip 读 OOXML 上标引文，PDF 用 pdfjs-dist 文本层；把数字引文映射到你给的 References 表。没有接 Crossref/OpenAlex/PubMed，因此不能声称我验证了文献真实性。模型只收到给定材料和摘要；引文逐字校验是本地代码，不是模型自证。”
