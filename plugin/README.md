# dsh-evidence-lens · DSH 的「证据镜」工具插件

把 Evidence Lens 从浏览器工作台推进到 **DeepSeek Harness 的 Host 工具层**：Agent 可以直接读原始 `DOCX` / `PDF`，自己生成中文摘要，再逐句核查摘要的证据充分性并写出报告；不需要先把论文手工转成 txt，也不需要把摘要逐段复制给小工具。

## 它注册的六个工具 + 两个内置技能

| 工具 | 作用 |
|---|---|
| `evidence_lens_read_document` | 直接读取原始 `.docx` / `.pdf` / `.txt` / `.md`，返回题名、摘要、章节结构、参考文献数、文中引文数与未解析编号。 |
| `evidence_lens_extract_citations` | 解析数字编号引文与参考文献表，返回 `编号 → 第一作者/年份 → 引用上下文`；可保存完整映射 JSON。 |
| `evidence_lens_summarize_document` | 用已配置的 DSH 模型路由，从原文生成中文 AI 摘要，供随后的核查使用。 |
| `evidence_lens_audit_document` | 完整流水线：直接读原件 →（如未给摘要）生成摘要 → 逐句证据判断 → 原文引文逐字校验/自动降级 → 写 JSON + Markdown 报告。 |
| `evidence_lens_ref_check` | 新增：调用内置的 `ref-check` 技能脚本，把参考文献的 DOI 送 Crossref、arXiv ID 送 arXiv（arXiv DOI 走 DataCite），逐条比官方标题/年份并给出 `OK / REVIEW / MISMATCH / FAIL / ARXIV / NODOI`。仅发送参考文献条目；需要网络。 |
| `evidence_lens_claimcite_check` | 调用 vendored 的 ClaimCite 0.11.1（MIT，无 LLM）：DOI/PMID/arXiv 存在性、撤稿、标题/年份/作者、引号原文等确定性核查，输出 JSON/可读摘要。可关普通网页抓取和无标识标题搜索。 |

在 DSH 新会话里可以直接说：

> 用证据镜核查 `D:\papers\my_manuscript.docx`，生成摘要并做逐句证据充分性检查，报告写到 `E:\reports`。

也可以自己先调 `evidence_lens_summarize_document` 得到摘要，再交给 `evidence_lens_audit_document` 的 `summary_file` 或 `summary` 参数。

### 内置技能（可直接 `skill` 加载）

`plugin/skills/` 里 vendored 了两个 MIT 技能的完整原文和辅助脚本，`index.js` 用 `ctx.skills.register(...)` 把它们放进当前 DSH 的 skill catalog：

- **`ref-check`** — [Imad7777/ref-check](https://github.com/Imad7777/ref-check)（commit `d81e410…`）。参考文献真实性核验：DOI→Crossref，arXiv→arXiv/DataCite，标题最佳滑窗比对，年份核对，输出 `OK/REVIEW/MISMATCH/FAIL/ARXIV/NODOI`。对应工具：`evidence_lens_ref_check`。
- **`chi-review`** — [Imad7777/CHI-Review](https://github.com/Imad7777/CHI-Review)（commit `db051de…`）。CHI/HCI 审稿全流程（撰写 / 自查 / 外部审查三模式），带证据核验 grep 清单、PCS 填写、评分纪律、反驳预案和行号定位脚本。

原作者的完整 MIT 许可、来源与本地小改记录固定在 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)：技能正文保留原意，仅按项目用词要求替换了 3 处中文措辞并在末尾附上本地路径。`chi-review/scripts/locate_lines.py` 需要 `pymupdf>=1.24`；`check_refs.py` 只用 Python 标准库。`evidence_lens_ref_check` 只把参考文献条目发给外部 API，不发送摘要/正文；返回的 `OK` 只表示元数据匹配，不代表文献支持正文主张。DOI/arXiv 识别依赖参考文献表中已有这些标识；无 DOI 的条目返回 `NODOI`，不判失败。

`vendor/claimcite/` 是 [wasabihu/claimcite](https://github.com/wasabihu/claimcite) 0.11.1（commit `f9c57ee…`）的 MIT 纯标准库实现，许可与来源在 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。`evidence_lens_claimcite_check` 只读 `.md/.txt/.bib/.tex`，默认 `--no-web --no-search`；它是确定性来源核查，不判断转述是否忠实。

## 它是如何“直接读取”的

- **Word `.docx`**：用 `JSZip` 打开原始 OOXML，直接读 `word/document.xml` 段落和 run 属性。Word 中作为上标（`w:vertAlign=superscript`）保存的数字引文会被保留为规范文本中的 `[n]`，随后与 References 表逐一映射。比如 `categories¹` 成为 `categories[1]`，原始字节不改写。没有调用 LibreOffice / Pandoc / 文本转换器。
- **PDF `.pdf`**：用 `pdfjs-dist` 直接读取文本层，用文字块的 x/y 位置重建行，用较小的上抬文字高度识别上标数字引文，再在重建文本中执行同样的结构/摘要/文献解析。扫描图像 PDF 没有文本层时会明确报错，不把 OCR 猜测当原文证据。
- **完整性**：报告记录原始文件 SHA-256、字节数、页数/段落数、摘要长度、参考文献数、文中引文数、已映射引用数、未解析编号和未被引用文献。原文不改写，除非显式指定，否则不会把任何文件复制到工作目录之外。
- **PDF 的局限**：文本提取依赖 PDF 的作者导出质量；公式、花体、合并/字距异常可能丢失上标数字或空格。一个与 Word 同版本的 23 页 PDF 预览中，直接读到了 63 条参考文献、80 个文中引文标记，映射到 62 条文献；1 个编号未能从 pdfjs 文本层恢复，工具把它列在 `uncitedReferenceNumbers` 警告里，不假装完整。Word 原稿的 superscript run 更可靠（同一手稿：63 条文献、83 个标记、全部映射，无未解析）。因此需要最强引文完整度时优先用 `.docx`；PDF 结果需核对警告。
- **引用样式**：当前自动映射针对数字编号制（上标数字、`[n]`、范围 `[4–7]`）。作者–年份等样式会识别参考文献列表，但不自动建立全部对应，也不应把“未解析”误读成“没有引用”。

## 用的是哪条模型路由

插件自身**不存 API Key**。它调用当前 DSH 的 `llm` 服务；在本 profile 里该服务由 `@deepseek-ai/dsh-llm-pi-ai`（基于 `@earendil-works/pi-ai`）与其配置的 provider 路由提供。默认配置在 `cordis.patch.yml`：

```yaml
- id: evidence-lens
  name: 'dsh-evidence-lens'
  config:
    provider: deepseek-account
    model: deepseek-flash
    summaryMaxTokens: 8192
    auditMaxTokens: 16384
    python: ''   # 可选；留空时用 DSH bundled Python 或 PATH 上的 Python
```

要换成其他 pi-ai / OpenAI 兼容路由，在 DSH 的 Models 设置里配置好 provider，然后把 `provider` / `model` 改到你的 profile 的 `cordis.patch.yml`（或在单个工具调用里用同名参数覆盖）。可用 DSH 的凭据/Models 管理入口保存 key，无需也**不要把 key 写进本插件目录或源码**。

## 安装

本仓库的 `plugin/` 就是可安装的 bundle。开发／安装前先装两个运行依赖：

```bash
cd plugin
npm install
```

然后在 DSH：

- 用 Plugins / Add plugin 选择这个本地目录；或
- 用 `plugin_manager` `install_bundle`，target 为 `plugin/` 的绝对路径；
- 安装后在新会话里六个 `evidence_lens_*` 工具与 `ref-check` / `chi-review` 技能会出现。本仓库的开发 profile 已经安装并启用（DSH `0.3.0-rc.4`）。

插件的 `engines.dsh` 是 `^0.3.0-rc.4`；更老版本可能缺少 `ctx.llm.stream` / 当前工具 registry API。

## 报告与核查语义

- 状态：`supported`（直接支持）、`partial`（范围/强度被放大）、`not_reported`（原文未报告）、`contradicted`（与原文矛盾）、`uncertain`（材料不足或校验失败，自动降级也落在这里）。
- 每次核查会生成三个本地文件（默认在当前会话工作区的 `evidence-lens-runs/`）：
  - `*.evidence.json`：原文来源 SHA-256、解析统计、完整参考文献/引文映射、生成的摘要、执行元数据、逐条判断与原文引文；
  - `*.evidence.md`：可直接阅读的报告（待核查项 → 原子要素表 → 原文引文 → 不过界改写 → 逐句总览）；
  - `*.summary.txt`：本次被核查的 AI 摘要正文。
- **引文护栏**：模型给出的 `SUPPORTED/PARTIAL/CONTRADICTED` 必须有可在原文中逐字匹配的引文，否则自动降级为 `UNCERTAIN`。匹配前会去空白、全半角、引号与 `[n]` 标记差异。
- **硬限制**：逐字命中只说明引文确实存在，不证明语义支持；模型仍可能漏检/误报。它输出的是局部的证据充分性提示，不是学术真伪终审，不替代研究者核对。

## 测试

```bash
cd plugin
npm test
```

`tests/smoke.mjs` 用临时构造的 DOCX（含 Word 上标引文与参考文献）和一个假的 DSH LLM 路由测试：两个内置技能的注册/资源、直读摘要、文献/引文映射、完整 audit 流水线、不可定位引文自动降级、报告写出。测试不调用外部网络、不需要真实 API Key。`ref-check` 的真实网络核验另做过 smoke：AlphaFold DOI → Crossref `OK 1.0`，Attention Is All You Need arXiv → `OK 1.0`，无 DOI 书章 → `NODOI`。

## 这个插件的适用范围与限制

- 不是独立 agent 进程：它是 **Agent 的工具层**。用户把原始文件给 DSH Agent，Agent 选择 `evidence_lens_*` 工具来读取、生成、核查与写报告。
- 单次审计把原文送入当前配置的模型路由（这会消耗 token，请确认手稿允许发送给该服务）。不做自动上传；不将原文写到报告以外。
- 当前是单文件、数字编号引文的原型：多文件补充材料、作者–年份、跨论文多来源冲突和图像 OCR 都未实现；不能把它当正式科研诚信系统。
- 本仓库公开页面可拖文本；PDF/Word 直读仅在本地 `server.mjs`（`/api/extract`）或 DSH Host 工具中，因为纯前端没有读取你本机任意文件的权限。
