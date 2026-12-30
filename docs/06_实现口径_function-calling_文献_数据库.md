# 实现口径：function calling、文献识别、数据库与文件解析

> 给面试官或技术评审的一页说明。只写仓库里真的有的东西；没有的明确写“没有”。

## 1. function calling 做了吗？

### 1.1 静态网页 / 旧版：还是单轮；本地独立 Agent：已经多轮 function calling

GitHub Pages 上的静态新首页、旧版网页（`classic.html`）与本地旧 `/api/llm` 路径仍是一次 **Chat Completions + JSON 输出**：

```
browser /api/llm → fetch(endpoint/chat/completions, {
  model, messages: [system, user], max_tokens: 16384,
  response_format: { type: "json_object" }
})
```

- 前端只解析 `choices[0].message.content`，不发送 `tools`，不处理 `tool_calls`，没有多步工具循环。
- `/api/llm` 是 loopback 透传代理：只把 Authorization 头与 payload 转发给你填的 endpoint，不存储、不记正文/密钥。
- 网页的“抓取”是浏览器内正则/计数；引文校验是本地字符串比对，不是模型函数调用。
- 所以静态站 / 旧单轮路径不能说“这个页面用 function calling 跑了工具”。
- **本地 `node server.mjs` 的新首页则走 `/api/agent`**：浏览器 POST 摘要、原文与配置给 loopback 服务；`agent/service.mjs` 把它们写入 `.agent-home/workspaces/<会话>/`，用项目 `node_modules` 里的 `@deepseek-ai/dsh@0.3.0-rc.4` 启动隔离 headless profile。DSH 内核的多步 Agent loop 通过 `tools` 真正调用 `evidence_lens_audit_document` 等；server 从 DSH 的 NDJSON 事件里投影 `tool_call`/`tool_result`，再从工具写出的 `.evidence.json` 取回现有结果界面。第二轮带同一 `session-id` 继续，会保留上下文并再次调用工具。`agent/runtime.mjs` 里禁用通用 shell/文件/网页工具，只留插件工具与技能。
- 新版没有另写一套审计规则：无论是 `/api/agent` 的 DSH 工具，还是旧单轮回退，都复用 `plugin/lib/prompts.mjs`、`plugin/lib/audit.mjs`；`studio.js` 直接 import 同一套 audit 护栏。本地上传 `/api/extract` 也直接 import `plugin/lib/docx.mjs` / `pdf.mjs`。

### 1.2 DSH 插件：是 Host tool registry，不是 OpenAI tools 参数的循环

`plugin/index.js` 通过 `ctx.tools.register(tool)` 注册六个有 JSON Schema 的 Agent 工具；同一插件还用 `ctx.skills.register(...)` 把 `ref-check` 与 `chi-review` 两个技能装入 DSH 的 skill catalog：

| 工具 | 模型/Agent 用它做什么 | Host 侧实际执行 |
|---|---|---|
| `evidence_lens_read_document` | 读文件结构与摘要 | `parseDocx` / `parsePdf` |
| `evidence_lens_extract_citations` | 要引文→文献→上下文映射 | `doc.references` / `doc.citations` 本地映射 |
| `evidence_lens_summarize_document` | 要一段可核查的中文摘要 | 调 DSH `llm` 服务（本 profile 为 `deepseek-account/deepseek-flash`） |
| `evidence_lens_audit_document` | 要完整核查与报告 | 读文件 → 必要时代写摘要 → 模型 → 解析/校验 → 写本地 JSON+MD |
| `evidence_lens_ref_check` | 要核验参考文献是否真实存在、元数据是否匹配 | 运行内置 `ref-check` 技能脚本：Crossref / arXiv / DataCite |
| `evidence_lens_claimcite_check` | 要确定性检查引用存在性、撤稿、作者/年份、引号原文 | 运行 vendored claimcite 0.11.1（纯 Python 标准库、无 LLM）；可联网查询 |

这层是 **Agent 可以调用的工具**：在 DSH 会话里模型可以选工具并把 JSON 参数交给 Host，Host 执行后把结果还给 Agent。独立 Agent 的实际传输由 DSH 内核的 `deepseek-official` Messages 适配器负责；静态单轮路径没用 `tools` 循环。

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

- **逐句“证据是否充分”本身不查数据库**：`evidence_lens_audit_document` 只对照你提供的摘要和原文，模型判断的是那些句子有没有被给定原文支持。数据库类核验是 Agent 可以另外调用的工具，不混进上述逐句判断。
- **`evidence_lens_ref_check`** 执行内置 `ref-check`（vendored，MIT）：仅发送**参考文献条目**（不发送正文/摘要），把 DOI 送 **Crossref**、arXiv ID 送 **arXiv API**、arXiv DOI 走 arXiv，Crossref 404 时回退 **DataCite**；将整条引文与官方标题做 best-window 比对、核对年份，输出 `OK / REVIEW / MISMATCH / FAIL / ARXIV / NODOI`。实测 AlphaFold DOI → Crossref `OK` (1.0)，Attention Is All You Need arXiv → `OK`，无 DOI 书章 → `NODOI`。
- **`evidence_lens_claimcite_check`** 执行 vendored **claimcite 0.11.1**（MIT，纯标准库、无 LLM）：DOI/PMID/arXiv 存在性、撤稿标记、标题/年份/作者、悬空/未引用编号、引号原文是否见于摘要或开放全文。默认关闭普通网页抓取与无标识条目标题搜索（可在参数里打开）。它不检查转述，也不判断语义支持；实测同一组 3 条输入得到 2 ok + 1 unchecked（未开启标题搜索）。
- 没有服务器数据库。浏览器只有 localStorage（模型设置/可选记住 Key、旧版核对记录）；解析缓存只在进程内存，`.agent-home/workspaces/` 是本地会话工作区的文本与报告，claimcite 可能维护其正常查询缓存。没有向量库、嵌入模型、全文索引或 RAG。

### 还没接的

CNKI、OpenAlex、Semantic Scholar 等更多来源的整合检索；作者–年份式正文引文到参考文献的自动抽取仍只做尽力而为。ClaimCite 的撤稿/引号核查也只覆盖其可查到的来源，不等于穷尽。`OK` 只回答“存在/元数据/引号匹配”，不回答“引用是否支持正文”。

## 4. 具体用什么工具

| 层 | 工具/依赖 | 处理什么 | 入口 |
|---|---|---|---|
| Word | `jszip` → OOXML | 段落、标题、上标数字引文、References 表 | `plugin/lib/docx.mjs` |
| PDF | `pdfjs-dist` 文本层 | 文本行重建、上标数字候选、参考文献表 | `plugin/lib/pdf.mjs` |
| 规范化/映射 | 自有 JS/正则 | 章节、文献编号、引文→参考文献、上下文 | `plugin/lib/structure.mjs` |
| 引用校验 | 自有 JS（NFKC、去标记/空白规范化） | 模型引文是否在给定原文逐字存在；缺失自动降级 | `plugin/lib/audit.mjs` |
| 模型 | 内嵌 DSH Agent loop（本地）/ OpenAI Chat Completions（静态回退） | 多轮选择工具；DSH 插件调用 `llm` 服务生成摘要/做逐句核查 | `agent/runtime.mjs`、`agent/service.mjs` / `studio.js` |
| 文件上传 | 本地 Node server `/api/extract` | 浏览器把原始 PDF/Word 字节交给本地解析；不经过云端转换器 | `server.mjs` |
| 参考文献真实性 | 内置 `ref-check`（Crossref / arXiv / DataCite） | DOI/arXiv 标识解析、官方标题/年份比对、分类报告 | `plugin/lib/refcheck.mjs`；`plugin/skills/ref-check/scripts/check_refs.py` |
| 引用硬核查 | vendored ClaimCite 0.11.1 | 存在性、撤稿、作者/年份/引号等确定性检查 | `plugin/lib/claimcite.mjs`、`plugin/vendor/claimcite/` |
| Agent 内核 | `@deepseek-ai/dsh@0.3.0-rc.4`（项目依赖） | 隔离 headless profile、多步工具调用、可续接 `session-id`、NDJSON 事件投影 | `package.json`、`agent/`；默认 home `.agent-home/` |
| Agent tools & skills | DSH `ctx.tools.register` + `ctx.skills.register` | 六个工具 + `ref-check` / `chi-review` 两个内置技能 | `plugin/index.js`、`plugin/lib/skills.mjs`、`plugin/skills/` |
| 测试 | Playwright + fake DSH CLI + OpenAI-compatible mock | 多轮工具 trace、报告回填、降级、上传等；`agent:check` 离线起真实内嵌内核 | `tests/` |

**当前限制陈述（可直接用来答面试）**：

> “静态 GitHub Pages 上仍是单轮结构化模型调用；本地 `node server.mjs` 已经自带 `@deepseek-ai/dsh` 内核，服务端启动隔离 headless profile，Agent 在同一会话里多轮调用 Evidence Lens 工具并写报告，再续接同一 session。正文引文识别仍是本地解析：Word 用 JSZip 读 OOXML 上标引文，PDF 用 pdfjs-dist 文本层，数字引文映射 References 表。确定性核查有两条：ref-check 查 Crossref/arXiv/DataCite 元数据；vendored ClaimCite 查存在性、撤稿、作者/年份和引号原文。它们都可能只覆盖一部分来源，且都不证明引文支持某个转述主张。引文是否在给定原文逐字出现，是本地校验，不是模型自证。”
