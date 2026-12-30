import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { agentHomePath, ensureAgentProfile, runDshTurn, DSH_VERSION, PROFILE } from "./runtime.mjs";

const MAX_SUMMARY = 24000;
const MAX_SOURCE = 80000;
const MAX_MESSAGE = 12000;
const conversations = new Map();
const busy = new Set();
let profilePromise;

export class AgentError extends Error {
  constructor(message, status = 400, code = "AGENT") { super(message); this.status = status; this.code = code; }
}

function testDouble() { return Boolean(process.env.EVIDENCE_LENS_DSH_BIN); }

export async function agentHealth() {
  if (testDouble()) return { ok: true, embeddedDsh: false, testDouble: true, profile: PROFILE };
  if (!profilePromise) profilePromise = ensureAgentProfile(agentHomePath()).catch((error) => { profilePromise = null; throw error; });
  const ready = await profilePromise;
  return { ok: true, embeddedDsh: true, version: DSH_VERSION, profile: PROFILE, home: ready.home };
}

function auditPrompt(workspace, extra) {
  const summary = path.join(workspace, "summary.txt");
  const source = path.join(workspace, "source.txt");
  const out = path.join(workspace, "report");
  return `你是 Evidence Lens 的独立核查 Agent。现在要核查工作区里的两个文字文件：
- 待核查摘要：${summary}
- 原文证据：${source}

请务必调用 evidence_lens_audit_document 工具完成核查（file 用 source.txt 的绝对路径，summary_file 用 summary.txt 的绝对路径，output_dir 用 ${out}）。这个工具会逐句判断、校验原文引文并写出 JSON+Markdown 报告。你可以先调用 evidence_lens_read_document 或 evidence_lens_extract_citations 了解材料；如材料有参考文献，可调用 evidence_lens_ref_check 核验元数据。需要 CHI/HCI 审稿时，可先用 skill 工具加载 chi-review。

不要只凭记忆回答，不要修改或删除两个输入文件。最终用简体中文简短告诉用户：核查已完成，几处需核对，并给出报告路径；具体条目由界面读取工具写出的 JSON 报告来展示。

用户在本轮的补充要求：${extra || "请开始核查。"}`;
}

async function walkFiles(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

async function newestReport(workspace) {
  const files = (await walkFiles(path.join(workspace, "report"))).filter((f) => f.endsWith(".evidence.json"));
  if (!files.length) return null;
  const ranked = await Promise.all(files.map(async (file) => ({ file, mtime: (await stat(file)).mtimeMs })));
  ranked.sort((a, b) => b.mtime - a.mtime);
  try {
    const report = JSON.parse(await readFile(ranked[0].file, "utf8"));
    return {
      result: report.result,
      run: report.run,
      summary: report.summary,
      createdAt: report.createdAt,
      reportJson: ranked[0].file,
      reportMarkdown: ranked[0].file.replace(/\.evidence\.json$/, ".evidence.md")
    };
  } catch { return null; }
}

function responseFor(id, turn, report = undefined) {
  const out = {
    ok: true,
    conversationId: id,
    sessionId: turn.sessionId,
    text: turn.text,
    trace: turn.toolCalls,
    totalTokens: turn.usage || 0
  };
  if (report !== undefined) out.report = report;
  return out;
}

async function saveConversation(record) {
  const dir = path.join(agentHomePath(), "conversations");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${record.id}.json`), JSON.stringify(record, null, 2), "utf8");
}

async function loadConversation(id) {
  if (conversations.has(id)) return conversations.get(id);
  try {
    const record = JSON.parse(await readFile(path.join(agentHomePath(), "conversations", `${id}.json`), "utf8"));
    if (record?.id === id && record?.dshSessionId) { conversations.set(id, record); return record; }
  } catch { /* unknown id */ }
  return null;
}

/**
 * Turn 1: materialise user-pasted text into the private workspace, start a
 * DSH session, let the DSH Agent loop call Evidence Lens tools, return the
 * structured report the audit tool wrote. Later turns resume the same DSH id.
 */
export async function startAgentConversation(body) {
  const summary = String(body?.materials?.summary || "").trim();
  const source = String(body?.materials?.source || "").trim();
  const message = String(body?.message || "").trim();
  if (!summary) throw new AgentError("还缺摘要。");
  if (!source) throw new AgentError("还缺原文。");
  if (summary.length > MAX_SUMMARY) throw new AgentError(`摘要超过 ${MAX_SUMMARY} 字符。`);
  if (source.length > MAX_SOURCE) throw new AgentError(`原文超过 ${MAX_SOURCE} 字符。`);
  if (message.length > MAX_MESSAGE) throw new AgentError("补充要求过长。");
  const apiKey = String(body?.apiKey || "");
  if (!testDouble() && !apiKey) throw new AgentError("独立 Agent 需要 DeepSeek API Key；在模型设置里填入后再试。", 401, "MISSING_API_KEY");

  await agentHealth();
  const id = `conv-${randomUUID()}`;
  const workspace = path.join(agentHomePath(), "workspaces", id);
  await mkdir(path.join(workspace, "report"), { recursive: true });
  await writeFile(path.join(workspace, "summary.txt"), summary + "\n", "utf8");
  await writeFile(path.join(workspace, "source.txt"), source + "\n", "utf8");
  const turn = await runDshTurn({
    home: agentHomePath(), prompt: auditPrompt(workspace, message), cwd: workspace,
    apiKey, baseUrl: body?.baseUrl || "", model: body?.model || "", timeoutMs: 480000
  });
  if (!turn.ok || !turn.sessionId) {
    throw new AgentError(`DSH Agent 未完成：${turn.error || "未知错误"}`, 502, "DSH_TURN_FAILED");
  }
  const report = await newestReport(workspace);
  const record = {
    id, dshSessionId: turn.sessionId, workspace, createdAt: new Date().toISOString(),
    reportJson: report?.reportJson || null, reportMarkdown: report?.reportMarkdown || null
  };
  conversations.set(id, record);
  await saveConversation(record);
  return responseFor(id, turn, report);
}

export async function continueAgentConversation(body) {
  const id = String(body?.conversationId || "");
  const message = String(body?.message || "").trim();
  if (!id) throw new AgentError("缺少 conversationId。");
  if (!message) throw new AgentError("请输入要继续问的内容。");
  if (message.length > MAX_MESSAGE) throw new AgentError("这一轮的问题超过 12,000 字符。", 413);
  if (busy.has(id)) throw new AgentError("这一轮还没结束，请稍候。", 409, "BUSY");
  const record = await loadConversation(id);
  if (!record) throw new AgentError("找不到这个 Agent 会话（服务可能已重启）。请重新核查以开新会话。", 404, "NO_CONVERSATION");
  const apiKey = String(body?.apiKey || "");
  if (!testDouble() && !apiKey) throw new AgentError("继续会话需要当前会话的 DeepSeek API Key。", 401, "MISSING_API_KEY");
  busy.add(id);
  try {
    const turn = await runDshTurn({
      home: agentHomePath(), sessionId: record.dshSessionId, prompt: message, cwd: record.workspace,
      apiKey, baseUrl: body?.baseUrl || "", model: body?.model || "", timeoutMs: 480000
    });
    if (!turn.ok) throw new AgentError(`DSH Agent 未完成本轮：${turn.error || "未知错误"}`, 502, "DSH_TURN_FAILED");
    return responseFor(id, turn);
  } finally { busy.delete(id); }
}
