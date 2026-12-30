# 独立 Evidence Lens Agent

`node server.mjs` 后，新首页的本地请求走 `/api/agent`。它不调用机器上安装的 DSH：`package.json` 已固定 `@deepseek-ai/dsh@0.3.0-rc.4`，从本仓库的 `node_modules` 启动同一套 Agent loop。

```text
studio.js → POST /api/agent
              ↓
agent/service.mjs  创建 .agent-home/workspaces/conv-*/ {summary.txt, source.txt, report/}
              ↓
agent/runtime.mjs  → @deepseek-ai/dsh headless --json [--session-id …]
              ↓ DSH 自主多步循环，真实 tool calls
plugin tools: read_document → (extract_citations) → audit_document → [ref_check / claimcite_check]
              ↓
.evidence.json → server 回填现有折叠报告；UI 展示 trace 和继续追问
```

- **首轮**：`POST /api/agent` 带 `{materials:{summary,source}, apiKey, baseUrl, model}`。服务写两个工作区文本文件（不修改用户原件），DSH 的 prompt 要求调用 `evidence_lens_audit_document` 写报告。
- **续轮**：`POST /api/agent` 带 `{conversationId, message, apiKey, baseUrl}`。服务使用保存的 DSH `session-id` 与同一 workspace，DSH 保留完整上下文再选择工具；`trace` 回报新增的 `tool_call`/`tool_result` 名与状态。
- **隔离**：首次使用会在仓库的 `.agent-home/` 生成私有 DSH profile；它只启用我们的插件（`dsh-evidence-lens`）并禁用通用 bash/pwsh/文件搜索/网页等工具。它不读写用户安装版 DSH profile。`DSH_HOME` 仅对该子进程设为 `.agent-home`。
- **凭据**：`apiKey` 只在启动该轮 DSH 子进程时放入 `DEEPSEEK_API_KEY` 环境变量，不写进会话 JSON / 日志。Agent 走 DSH 的 `deepseek-official` Messages adapter，默认模型 `deepseek-flash`。静态 GitHub Pages 没有该后端，会回退单轮。
- **材料支持**：直接贴入文本（包含从 Word/PDF 提取的文本）会作为 `.txt` 交给插件；新 `parsePlainText` 也能让 `.md/.txt` 用作 tool 输入。原始 `.docx`/`.pdf` 仍可直接用作 DSH 工具的 `file`。

## 确定性核查（借鉴 ClaimCite）

`plugin/vendor/claimcite` 是 [wasabihu/claimcite](https://github.com/wasabihu/claimcite) `0.11.1` 的 MIT 零依赖实现。`evidence_lens_claimcite_check` 在默认模式下只查已有 DOI/PMID/arXiv、撤稿标记、元数据与引号原文，不调用 LLM；`search_missing:true` 才会按标题搜索。与 `ref-check` 的分工：

- `ref-check`：轻量、快；主要核 DOI/arXiv 的标题相似度与年份；
- ClaimCite：覆盖来源更多，包含 PubMed/撤稿/作者与引号原文；
- 两者都不判断转述是否忠实，更不证明正文的因果或强度主张。

## 验证

- `npm test`：默认通过 `tests/fake-dsh-headless.mjs` 的测试替身走同一 `/api/agent` 协议，离线验证报告回填、工具 trace、同一会话续问时传入 `--session-id`。
- `npm run agent:check`：用项目自己的 `@deepseek-ai/dsh` 真正 boot 隔离 profile 并让内核走到“缺少 API key”门，证明不依赖外部 DSH 安装。
- 开发中用本地真实 DSH + 真实模型另做过同一 session 两轮续接：第一轮文本回答，第二轮真实调用 `evidence_lens_read_document` 后完成。
