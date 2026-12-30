# 证据镜 Evidence Lens

> **有引用，不等于有证据。**  
> 一个可填入 API 真实运行的科研摘要证据充分性工作台：找出 AI 摘要中“原文未报告 / 范围被放大 / 机制未检验”的句子，并给出一套可证伪的验证方案。新版入口改成 Moonshot 式黑场：巨型字标、发光透镜锚点和单一居中的拖放对话框；保留 **DSH 插件 + tools**，Agent 可以直接读原始 DOCX / PDF（摘要、正文、参考文献与数字引文映射），自己生成摘要、核查并写报告。

**在线体验：** <https://xianghaoyu2001.github.io/evidence-lens/>  
**仓库：** <https://github.com/xianghaoyu2001/evidence-lens>

![证据镜新版首页：黑场、巨型 EVIDENCE LENS 字标、发光透镜与居中拖放对话框](assets/studio-viewport.png)

> 这是独立完成的概念原型，不代表深势科技或玻尔，也不属于任何官方产品。内置论文、作者、数值与原文引文均为**虚构演示**。真实模型运行产生的结果是你配置的模型给出的初筛，仍需研究者人工判断。

## 1. 它是什么

研究对话式 AI 或科研助手时，常见做法是让摘要“附上引用”。但科研读者还需要知道：

- 原文到底报告了什么、没报告什么？
- 摘要是否把 12 周的结果写成 6 个月长期有效？把特定人群写成“所有老年人”？把没测量的机制写成结论？
- 当系统对证据没有把握时，读者能否看见这个“不确定”，而不是把没有高亮误读为“已经没问题”？

「证据镜」就做这一层：**AI 初筛 → 逐句证据状态 → 读者决定是否采信/核查**。它不替代 Bohrium 已有的引文定位，而是设想接在其后，把残余不确定性讲清楚。

## 2. 当前已经实现的真实功能

- **新版首页（v2）**：视觉参考 [moonshot.cn](https://www.moonshot.cn/) 的克制黑场与构图节律（黑底、小字导航、巨型字标、月食般的光圈、单独一个输入框）；自己的标识是「证据放大镜」——写在 `studio.css` 的 wordmark 轨、发光弧线与刻度环。未使用 Moonshot 的商标/图片/字体资源，也不是他们的官方页面。
- **拖入文本即抓取**：对话框上方有「待核查的 AI 摘要 / 原文证据」两档。把纯文本拖进来，自动判断是原文还是摘要，并在本机报出句段/字数/识别章节/编号文献/`[n]` 标记；两份齐了才能点 ↑。拖入 PDF / Word 时，本地服务直读 OOXML 或 PDF 文本层，把结构、参考文献、引文映射放到同一输入区（仅 localhost；GitHub Pages 静态页只支持纯文本）。
- **新版结果**：模型返回后在黑场下逐句展开；保留“需核对原文/有直接证据/与原文相反/无法判断”、原子要素、原文线索与「复制改写」；citation 的逐字校验和自动降级沿用共享的 `plugin/lib/audit.mjs`。
- **旧版完整工作台仍保留在 [classic.html](classic.html)**：白纸编辑台视图，含读前先看、核查范围、读者核对记录、JSON 导出和评估蓝图。新版聚焦体验路径；旧版的研究功能没有删除。
- **内置虚构样例**：5 条摘要主张，2 条有直接证据、3 条需核对原文（分别演示“原文未报告”“范围被放大”“机制未检验”）。点击任意句子可看拆解、原文引文、保守改写。
- **可填写 API 实际运行**：点“接入模型 API”，填写 Base URL、模型 ID、API Key，粘贴原文和 AI 摘要，页面会真实调用 OpenAI Chat Completions 兼容接口。
- **不是假的“AI 分析”**：浏览器逐句编号 → 发送 prompt → 解析结构化 JSON → 渲染。没有 API Key 时只播放内置示例，不会伪装成真实模型输出。
- **反幻觉护栏**：模型给的每条原文引文都会与用户粘贴的原文做标准化逐字匹配。若一条 `SUPPORTED / PARTIAL / CONTRADICTED` 没有能在原文中逐字找到的引文，浏览器自动降级为 `暂时无法判断` 并展示警告。
- **原文上下文与可编辑的保守表述**：每句给出“原文实际说了什么”“可以怎么说才不夸大原文”，原文位置、引文与核验状态放在一起。
- **v1.2 的研究驱动改动**：主标签改为行动导向的“需核对原文”；中性证据缺口用琥珀色，红色只给与原文相反；摘要上方新增可点击的“读前先看”清单、常驻“核查范围 / 未标记 ≠ 已核实 / 不评价论文质量”；改写区可一键复制；“原文确有这句”与“整句受支持”分开写，避免绿色勾被读成整句已证。
- **读者核对记录与 JSON 导出**：记录“我觉得原文支持/部分支持/未提及/相反/无法判断”，导出当前结构化结果与核对数据（不包含 API Key），用于建立评测集或分析错误。
- **“如何证明有效”视图**：离线金标指标、读者随机对照设计、上线盲审/行为看板；明确区分“设计稿”和“实验结果”。
- **移动端适配**、键盘可操作、弹层焦点循环、减少动效偏好支持。

截图：[新版首页](assets/studio-viewport.png) ・ [新版核查报告](assets/studio-report.png) ・ [模型设置](assets/studio-settings.png) ・ [旧版完整工作台](assets/classic-viewport.png) ・ [假想用户研究页](assets/research-viewport.png)

### 2.1 DSH 插件 + tools：把“粘贴文本”推进到可直接读 Word / PDF

本仓库 [`plugin/`](plugin/README.md) 是一个已在本机 DSH `0.3.0-rc.4` 安装并验证的 Host 插件，注册四个 Agent 可直接调用的工具：

- `evidence_lens_read_document`：直接读原始 `.docx` / `.pdf`，不要求先转 txt；返回题名、摘要、章节、参考文献、文中引文与未解析编号。
- `evidence_lens_extract_citations`：建立数字引文 `[n]` → 参考文献 → 原句上下文的映射；支持保存完整 JSON。
- `evidence_lens_summarize_document`：用当前 DSH 的 LLM 路由生成中文 AI 摘要。
- `evidence_lens_audit_document`：一条命令完成 读原件 → 生成摘要（若未提供）→ 逐句证据核查 → 引文逐字校验/自动降级 → 写 Markdown + JSON 报告。

**直接读取而非手动转换**：

- `.docx` 由 `JSZip` 直接读 OOXML；Word 的上标数字引文（`w:vertAlign=superscript`）被保留为规范文本里的 `[n]`，再映射到 References 表。原文不改写。
- `.pdf` 由 `pdfjs-dist` 读文本层并按坐标重建行与上标数字；对扫描件明确报错（不做 OCR 猜证据）。
- 模型调用走 DSH 的 `llm` 服务（本 profile 使用 pi-ai 适配层与已配置的 `deepseek-flash` 路由）；插件自身不嵌入也不保存 API Key。

详见 [`plugin/README.md`](plugin/README.md)。新版网页的“PDF / Word”上传调用本地 `/api/extract`，复用 `plugin/lib/docx.mjs`、`plugin/lib/pdf.mjs`，只是把同一套解析放到了 localhost，不是另接一个云端转换器。

### 2.2 从零的假想用户研究：证据镜 v1.2 为什么这样改

在线的 [`research.html`](research.html) 与 [`docs/05_用户研究.md`](docs/05_用户研究.md) 记录了一次**明确标注为假想**的形成性研究：

- **公开研究起点**：Microsoft Research 的 appropriate reliance（适当依赖）报告与框架、Buçinca 等的 cognitive forcing 实验、Google PAIR Guidebook、NN/g 的方法指南与 Qwen Agent 可用性案例。
- **假想材料**：8 份合成深度访谈（artifact-based，从近期 AI 摘要/笔记出发）与两轮各 6 个合成画像的任务走查。**全部人物、引语与“4/6”等数字皆为合成，不是真实受访者，也不是效果证据。**
- **四个合成信号**：摘要主要影响选读、记笔记和综述框架；流畅度、数字、引文被当质量线索；“没提醒”会被当默认通过、“需核对”会被听成指责；核查负担高，读者想要“先看哪句、缺什么、我能怎么写”。
- **改动与可证伪的下一步**：见网页的 v1.1→v1.2 决策单。真实研究还要做分层访谈、日记、真人任务测试和预注册对照；当前没有真实用户效果数据。

这一步把“AI 判得准不准”扩展为“读者是否适当依赖”。**下载仓库、跑通 prompt、真实 API 实测，都不能替代用户研究。**

![证据镜假想用户研究：不是先做提醒，是先弄清人怎么信](assets/research-viewport.png)

### 2.3 技术口径：不要夸大 function calling / 文献识别 / 数据库

- **网页端没有做多轮 function calling**：新首页和旧版都是一次 Chat Completions + JSON 输出；不发送 `tools`、不处理 `tool_calls`。
- **DSH 插件是 Agent tools 层**：通过 `ctx.tools.register` 注册四个 JSON Schema 工具，由 DSH Agent 调用；不是直接给 DeepSeek API 传 `tools` 的循环。
- **“识别文献”目前是本地解析**：Word 用 JSZip 读 OOXML 的段落与上标 run；PDF 用 pdfjs-dist 读文本层并按坐标重建行；引文数字与 References 表编号做映射，抽 DOI 字符串/年份/第一作者片段。不是现实文献实体识别，不做作者消歧。
- **没有接入任何外部数据库**：没有 Crossref、OpenAlex、PubMed、Semantic Scholar、向量库或 RAG；也没有 OCR。元数据核验属于下一步，不是现有能力。

详细到代码入口与限制问答：[`docs/06_实现口径_function-calling_文献_数据库.md`](docs/06_实现口径_function-calling_文献_数据库.md)。

## 3. 立即运行

### 选项 A：在线体验（GitHub Pages）

打开 <https://xianghaoyu2001.github.io/evidence-lens/>；研究底稿在 <https://xianghaoyu2001.github.io/evidence-lens/research.html>：

1. 不需要 Key：点「看一个虚构示例」看完整 5 条演示；或把一段文字拖进居中的对话框，先看本机抓取结果。
2. 要跑真实模型：点「模型设置」选服务商 → 填 Base URL、模型 ID、Key → 保存。摘要在「待核查的 AI 摘要」，原文在「原文证据」，两份齐后点 ↑。
3. 静态 GitHub Pages 不运行 Node：浏览器直接把请求发给服务商，Key 默认只存在标签页内存（勾选“记住”才写 localStorage）；只有本地 `node server.mjs` 时才提供 `/api/llm` 代理与 `/api/extract` 文件解析。

> 浏览器直连需要服务商的 API 允许跨域。Cloud 服务商（例如 DeepSeek、OpenAI、OpenRouter、SiliconFlow 等）有的支持、有的可能限制；若遇到 CORS / 混合内容 / 本地 Ollama，推荐使用下面的本地方式。

### 选项 B：本地运行（推荐；自带 CORS 代理）

需要 Node.js 18+（开发与测试使用 Node 24）。根目录前端不需要安装运行时依赖；文件解析与 DSH 插件使用已经安装的 `plugin/node_modules`（`jszip`、`pdfjs-dist`）：

```bash
git clone https://github.com/xianghaoyu2001/evidence-lens.git
cd evidence-lens
node server.mjs
# 打开 http://127.0.0.1:4173
```

Windows 也可以双击 `start-local.bat`（需要 PATH 中有 `node`）。本机测试时可以通过已安装的 Node 直接运行 `node server.mjs`。

本地服务做四件事：

1. 提供静态页面；
2. 在 `http://127.0.0.1:4173/api/llm` 提供**仅监听回环地址**的代理，把浏览器发来的请求连同你的 Authorization 头转发到你填写的 endpoint。它不写请求/密钥日志，也不持久化任何内容；按 `Ctrl+C` 即停。
3. 在 `http://127.0.0.1:4173/api/extract?name=...` 接收浏览器拖入的 `.docx`/`.pdf` 原始字节（≤45 MB），**内存解析、不改文件**：Word 读 OOXML，PDF 读文本层；只把结构结果返回给浏览器。
4. `/api/health` 只回答本地服务是否就绪；`/api/extract` 不做外部数据库查询。

### 可填写的 API 配置

| 服务商示例 | Base URL | 模型 ID 示例 | 说明 |
|---|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-flash`（或 `deepseek-chat`） | 也支持填到 `/v1`；页面会自动拼 `/chat/completions`。`deepseek-flash` 是推理模型，会消耗 completion tokens 作为思考预算 |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` 或你账户可用的模型 | 以你的控制台可用模型为准 |
| OpenRouter | `https://openrouter.ai/api/v1` | `openai/gpt-4o-mini` 或任意其在售模型 | 模型名需带厂商前缀，以官网为准 |
| SiliconFlow | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` 等 | 模型 ID 以控制台为准 |
| 本地 Ollama | `http://localhost:11434/v1` | `qwen3:8b` 等本地已拉取模型 | 建议通过本地 `server.mjs` 入口访问；本地模型 Key 可留空 |
| 其他 | 任何 OpenAI Chat Completions 兼容入口 | 你的模型 ID | 需支持 `/chat/completions` 与 `messages`；不一定支持 JSON mode，页面会在服务商拒绝 `response_format` 时自动重试 |

页面限制：原文 ≤ 80,000 字、摘要 ≤ 12,000 字、最多切分 20 个句段；每次“开始真实核查”通常是一次 Chat Completions 请求（单次 max_tokens = 16384，以容纳推理模型的思考 token 与结构化 JSON；失败参数回退时可能多一次请求）。费用由你的模型服务商收取。模型名称与可用性会变，以服务商控制台为准。

## 4. 为什么是这些设计

| 设计 | 依据 / 假设 |
|---|---|
| 不展示泛泛的“AI 置信度”，显示具体缺口 | 大规模实验发现引用即使错误也会提高信任，而泛化的不确定高亮降低整体信任；具体、可核对的理由更可操作。[Li & Aral 2025（预印本）](https://arxiv.org/abs/2504.06435) |
| 强证据保持安静，弱证据局部提示 | 提醒太频繁会产生“狼来了”；所以评估同时看弱证据检出与强证据误报，而非只追提醒数量。 |
| “没报告”不是“错误” | 科学证据里大量陈述是范围问题、缺失问题，不是二值真假。UI 与 Prompt 使用 `NOT_REPORTED` / `UNCERTAIN`，避免污名化。 |
| AI 给的引文要逐字校验，未命中就降级 | LLM 可能改写/拼接引文，甚至用模型自己的总结当证据；存在性校验是最低成本的护栏。 |
| 提醒是“初筛”，不是终审 | 原文提取、语义支持判断、跨论文冲突都可能出错；保留人的判断、导出数据、评估校准。 |

## 5. 仓库地图

| 路径 | 内容 |
|---|---|
| [index.html](index.html) / [studio.css](studio.css) / [studio.js](studio.js) | **新版黑场入口**：巨型字标、发光透镜视觉锚点、拖入文本、摘要/原文档位、本机抓取预览、真实模型结果与设置弹窗 |
| [classic.html](classic.html) / [styles.css](styles.css) / [app.js](app.js) | **旧版白纸工作台**：完整对照、读前先看、核查范围、读者核对记录、JSON 导出、评估蓝图；保留作深入评审 |
| [studio-demo.json](studio-demo.json) | 新版虚构示例数据；不含真实论文内容 |
| [server.mjs](server.mjs) | 零依赖静态服务、loopback `/api/llm`、`/api/extract` 本地 DOCX/PDF 直读 |
| [prompts/sufficiency_check.md](prompts/sufficiency_check.md) | 页面实际使用的 system prompt / user 模板及降级规则（v1.2） |
| [research.html](research.html) / [research.css](research.css) / [docs/05_用户研究.md](docs/05_用户研究.md) | **假想用户研究**：公开依据、研究问题、合成访谈、四个设计信号、v1.1→v1.2 决策单、真实研究计划；明确区分合成与实测 |
| [plugin/README.md](plugin/README.md) · [plugin/](plugin) | **DSH Host 插件**：直接 DOCX/PDF 读取、参考文献/引文映射、摘要生成、证据核查四工具；自带离线 smoke test |
| [docs/06_实现口径_function-calling_文献_数据库.md](docs/06_实现口径_function-calling_文献_数据库.md) | 直答 function calling、文献识别、数据库、PDF/Word/引文工具；明确做了什么、没做什么 |
| [docs/01_公司与竞品研究.md](docs/01_公司与竞品研究.md) | **先查资料**：深势 / 玻尔公开事实、招聘题解读、Consensus / scite、8 个 GitHub 开源项目与 1 个 EMNLP 研究 demo |
| [docs/02_产品方案.md](docs/02_产品方案.md) | **详细产品方案**：五态、交互、嵌入玻尔路径、Prompt 设计、8 周路线、风险 |
| [docs/03_评估方案与访谈提纲.md](docs/03_评估方案与访谈提纲.md) | **怎样判断提示有效**：访谈提纲、金标标注、指标公式、随机对照、样本量推演、上线监测 |
| [docs/04_HR回复与面试讲述.md](docs/04_HR回复与面试讲述.md) | 以用户研究为主线的 HR 回复、60 秒 / 3 分钟讲述、追问回应、发送前自查（明确说假想不是实际数据） |
| [tests/](tests) | Playwright + 本地 OpenAI-compatible 测试替身的端到端测试；不依赖真实付费 API |
| [assets/](assets) | 1440px 截图（非概念插画，均由页面实际渲染） |

## 6. 运行测试（可复现）

```bash
npm install                 # 只安装 devDependency: playwright-core
npm test                    # 自动启动隔离端口的 app + mock provider，跑 27 项 E2E 检查后关闭

cd plugin && npm install && npm test   # DSH 插件：DOCX 直读、引文映射、假 LLM 的完整 audit + 降级
```

测试要求本机有 Chrome（默认 `C:/Program Files/Google/Chrome/Application/chrome.exe`，可用 `CHROME_PATH` 覆盖）。测试覆盖：

- 内置样例渲染、点击切换、聚焦模式、原文弹层、核对保存；
- 评估视图三层完整出现；
- 错误 API Key 的可读 401 提示；
- 真实调用形状：浏览器 → 本地代理 → OpenAI-compatible `/v1/chat/completions` → mock → 结构化渲染；
- 模拟 GitHub Pages 的浏览器直连（无本地代理）路径，验证 CORS 可用时的真实请求；
- v1.2 研究驱动界面：读前先看 3 条、常驻核查范围、原文命中不等于整句支持、复制改写；研究页的来源/主题/改动计数与移动端无溢出；
- 模型返回引文逐字命中与未命中自动降级；
- 服务商拒绝 `response_format` 时自动去掉参数重试；
- 导出 JSON 不含 API Key；移动端 390px 无横向溢出、无 JS 异常。
- 新版首页：视觉锚点、文本拖入自动定位、摘要/原文档位互不覆盖、内置虚构报告、复制改写、设置持久化、本地 proxy 的真实 API 形状调用；合成 DOCX 经 `/api/extract` 直读 OOXML 上标引文；新版 390px 无溢出。旧版完整工作台与用户研究页仍各自回归。

**验证范围与限制**：仓库没有提供任何真实付费服务商密钥，因此自动测试使用的是本地 OpenAI-compatible 模拟服务。开发过程中另用一份未公开手稿和真实 `deepseek-flash` 接口做过本地实测：测试样本未随仓库分发，结果只是单例调试，不是对照实验或效果证明。GitHub Pages 对真实服务商的连通性取决于该服务商当时的跨域策略、模型名和账户权限。填自己的 Key 后即可进行真实调用。

## 7. 已知限制与下一步

- 网页新版可拖入文本；PDF/Word 文件直读只在本地 `node server.mjs` 的 `/api/extract` 或 DSH 插件里可用，纯 GitHub Pages 静态页做不到文件上传解析。两者都不解析图表/补充材料为图像或结构化数据；PDF 版面/公式引起的引文识别缺口会作为警告返回，引用位置由模型标注，可能有误。
- 网页没有多轮 function calling、没有外部文献数据库、没有 OCR/RAG；DSH 插件是 Agent 工具层。细节见 [`docs/06_实现口径_function-calling_文献_数据库.md`](docs/06_实现口径_function-calling_文献_数据库.md)。
- 单次 LLM 调用做全部判断，可能漏句/误判/过度保守；原型已有漏句标 `UNCERTAIN`、引文逐字校验、自动降级等工程护栏，但不等于科学充分性已被验证。
- 没有真人实验与专家金标结果；评估页里的门槛是**待预注册的建议**，不是成绩。
- “未标记 ≠ 已验证”：当前只从给定文本找缺口，不保证全文所有结论都被审过；生产化需显示材料覆盖范围、增加独立 verifier、数字/单位检查、领域校准与跨论文冲突层。
- 浏览器端 API Key 属于客户端密钥；共享电脑/不可信脚本环境有风险。生产环境应使用短期、权限受限的服务端代发，而不是把长期密钥放前端。
- 这个原型不是深势 / 玻尔官方产品，也不应被当作科研事实的最终裁判。

## 8. 许可

代码以 [MIT License](LICENSE) 发布；文档与内置虚构样例用于作品集展示。转载引用外部资料请保留原始链接与署名；第三方商标归各自权利人。
