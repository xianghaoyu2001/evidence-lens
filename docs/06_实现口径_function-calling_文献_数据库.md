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

`plugin/index.js` 通过 `ctx.tools.register(tool)` 注册五个有 JSON Schema 的 Agent 工具；同一插件还用 `ctx.skills.register(...)` 把 `ref-check` 与 `chi-review` 两个技能装入 DSH 的 skill catalog：

| 工具 | 模型/Agent 用它做什么 | Host 侧实际执行 |
|---|---|---|
| `evidence_lens_read_document` | 读文件结构与摘要 | `parseDocx` / `parsePdf` |
| `evidence_lens_extract_citations` | 要引文→文献→上下文映射 | `doc.references` / `doc.citations` 本地映射 |
| `evidence_lens_summarize_document` | 要一段可核查的中文摘要 | 调 DSH `llm` 服务（本 profile 为 `deepseek-account/deepseek-flash`） |
| `evidence_lens_audit_document` | 要完整核查与报告 | 读文件 → 必要时代写摘要 → 模型 → 解析/校验 → 写本地 JSON+MD |
| `evidence_lens_ref_check` | 要核验参考文献是否真实存在、元数据是否匹配 | 运行内置 `ref-check` 技能脚本：Crossref / arXiv / DataCite |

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

- **新首页的“逐句证据核查”本身不查数据库**：它只对照你提供的摘要和原文；One-shot JSON Chat Completions 仍如 1.1 所述，不是 function-calling loop。网页没有向量库、嵌入模型、全文索引、RAG、OpenAlex/PubMed/Semantic Scholar 查询。
- **DSH 插件新增了可选的实名核验工具**：`evidence_lens_ref_check` 执行内置的 `ref-check` 技能脚本（vendored，MIT）。它只发送**参考文献条目**（不发送正文/摘要），把 DOI 送 **Crossref**，把 arXiv ID 送 **arXiv API**，arXiv DOI 走 arXiv，Crossref 404 时回退 **DataCite**；再将整条引文与官方标题做 best-window 比对、核对年份，输出 `OK / REVIEW / MISMATCH / FAIL / ARXIV / NODOI`。
- **实测**：AlphaFold 的 DOI → Crossref `OK` (score 1.0)，Attention Is All You Need 的 arXiv ID → arXiv `OK`，无 DOI 书章 → `NODOI`。工具仅核验参考文献元数据，不能证明该文献支持正文中的某个具体主张。
- 没有服务器数据库。浏览器只有 localStorage（模型设置/可选记住 Key、旧版核对记录）；DSH 插件解析缓存仅在本进程内存，报告是你指定工作区的 JSON/Markdown 文件。

### 还没接的

PMID/PubMed、OpenAlex、Semantic Scholar、CNKI、撤稿检查与多数据库交叉核验；作者–年份式参考文献的自动抽取。`OK` 只回答“元数据存在且匹配”，不回答“引用是否支持正文”。

## 4. 具体用什么工具

| 层 | 工具/依赖 | 处理什么 | 入口 |
|---|---|---|---|
| Word | `jszip` → OOXML | 段落、标题、上标数字引文、References 表 | `plugin/lib/docx.mjs` |
| PDF | `pdfjs-dist` 文本层 | 文本行重建、上标数字候选、参考文献表 | `plugin/lib/pdf.mjs` |
| 规范化/映射 | 自有 JS/正则 | 章节、文献编号、引文→参考文献、上下文 | `plugin/lib/structure.mjs` |
| 引用校验 | 自有 JS（NFKC、去标记/空白规范化） | 模型引文是否在给定原文逐字存在；缺失自动降级 | `plugin/lib/audit.mjs` |
| 模型 | OpenAI 兼容 Chat Completions 或 DSH pi-ai | 摘要生成/逐句证据核查（单次结构化输出） | 网页 `studio.js` / 旧 `app.js` / `plugin/lib/llm.mjs` |
| 文件上传 | 本地 Node server `/api/extract` | 浏览器把原始 PDF/Word 字节交给本地解析；不经过云端转换器 | `server.mjs` |
| 参考文献真实性 | 内置 `ref-check`（Crossref / arXiv / DataCite） | DOI/arXiv 标识解析、官方标题/年份比对、分类报告 | `plugin/lib/refcheck.mjs`；`plugin/skills/ref-check/scripts/check_refs.py` |
| Agent tools & skills | DSH `ctx.tools.register` + `ctx.skills.register` | 五个工具 + `ref-check` / `chi-review` 两个内置技能 | `plugin/index.js`、`plugin/lib/skills.mjs`、`plugin/skills/` |
| 测试 | Playwright + 本地 OpenAI-compatible mock | 端到端形状、降级、上传、报告等 | `tests/` |

**当前限制陈述（可直接用来答面试）**：

> “网页端目前是单轮结构化模型调用，没有做多轮 function calling；工具调用是在 DSH 插件层做的。正文引文识别是本地解析：Word 用 JSZip 读 OOXML 上标引文，PDF 用 pdfjs-dist 文本层，把数字引文映射到 References 表。真实数据库核验是插件里新增的 `evidence_lens_ref_check`：仅对参考文献条目查 Crossref/arXiv/DataCite 元数据，输出 OK/REVIEW/MISMATCH 等。它证明元数据是否匹配，不证明引文支撑正文。没有接 PubMed/OpenAlex/CNKI 或向量检索。引文是否在给定原文逐字出现，是本地校验，不是模型自证。”
