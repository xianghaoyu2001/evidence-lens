import {
  splitSummary,
  parseModelJson,
  postProcessAudit,
  statusCounts,
  STATUS_META,
  escapeHtml
} from "./plugin/lib/audit.mjs";
import { AUDIT_SYSTEM, PROMPT_VERSION, buildAuditUser } from "./plugin/lib/prompts.mjs";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const STORAGE = {
  config: "evidence-lens-api-config-v1",
  keyLocal: "evidence-lens-api-key-v1",
  keySession: "evidence-lens-session-key-v1"
};

const PROVIDERS = {
  deepseek: { baseUrl: "https://api.deepseek.com", model: "deepseek-flash" },
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  ollama: { baseUrl: "http://localhost:11434/v1", model: "qwen3:8b" }
};

const dom = {
  form: $("#composerForm"),
  textarea: $("#composerText"),
  tabs: $$("[data-role]"),
  summaryDot: $("#summaryDot"),
  sourceDot: $("#sourceDot"),
  roleHint: $("#roleHint"),
  sendBtn: $("#sendBtn"),
  filePickBtn: $("#filePickBtn"),
  fileInput: $("#fileInput"),
  exampleBtn: $("#exampleBtn"),
  settingsBtn: $("#settingsBtn"),
  headSettingsBtn: $("#headSettingsBtn"),
  error: $("#composerError"),
  intakeLine: $("#intakeLine"),
  report: $("#report"),
  reportTitle: $("#reportTitle"),
  reportMeta: $("#reportMeta"),
  reportList: $("#reportList"),
  agentZone: $("#agentZone"),
  agentTrace: $("#agentTrace"),
  agentTraceSummary: $("#agentTraceSummary"),
  agentTraceList: $("#agentTraceList"),
  agentThread: $("#agentThread"),
  agentFollowForm: $("#agentFollowForm"),
  agentFollowInput: $("#agentFollowInput"),
  agentFollowBtn: $("#agentFollowBtn"),
  agentFollowError: $("#agentFollowError"),
  backToComposerBtn: $("#backToComposerBtn"),
  modelStatus: $("#modelStatus"),
  modelLed: $("#modelLed"),
  toast: $("#toast"),
  settingsModal: $("#settingsModal"),
  settingsForm: $("#settingsForm"),
  settingsBase: $("#settingsBase"),
  settingsModel: $("#settingsModel"),
  settingsKey: $("#settingsKey"),
  settingsRemember: $("#settingsRemember"),
  settingsError: $("#settingsError"),
  clearSettingsBtn: $("#clearSettingsBtn")
};

const state = {
  activeRole: "summary",
  summaryText: "",
  sourceText: "",
  sourceMeta: null,
  summaryEdited: false,
  sourceEdited: false,
  summaryAutoFilled: false,
  result: null,
  resultMode: null,
  resultMeta: null,
  config: loadConfig(),
  running: false,
  proxyAvailable: false,
  agentAvailable: false,
  agentConversationId: null,
  agentSessionId: null,
  agentTrace: [],
  agentMessages: [],
  agentBusy: false,
  toastTimer: null,
  dragDepth: 0,
  lastFocus: null
};

function safeJson(value) {
  try { return JSON.parse(value); } catch { return null; }
}

function loadConfig() {
  let saved = {};
  try { saved = safeJson(localStorage.getItem(STORAGE.config)) || {}; } catch { /* unavailable storage */ }
  let apiKey = "";
  try {
    apiKey = (saved.remember ? localStorage.getItem(STORAGE.keyLocal) : sessionStorage.getItem(STORAGE.keySession)) || "";
  } catch { apiKey = ""; }
  return {
    baseUrl: typeof saved.baseUrl === "string" ? saved.baseUrl : "",
    model: typeof saved.model === "string" ? saved.model : "",
    apiKey,
    remember: Boolean(saved.remember)
  };
}

function saveConfig(config) {
  state.config = { ...config };
  try {
    localStorage.setItem(STORAGE.config, JSON.stringify({
      baseUrl: config.baseUrl, model: config.model, remember: Boolean(config.remember)
    }));
    if (config.remember) {
      localStorage.setItem(STORAGE.keyLocal, config.apiKey || "");
      sessionStorage.removeItem(STORAGE.keySession);
    } else {
      localStorage.removeItem(STORAGE.keyLocal);
      if (config.apiKey) sessionStorage.setItem(STORAGE.keySession, config.apiKey);
      else sessionStorage.removeItem(STORAGE.keySession);
    }
  } catch { /* storage can be disabled */ }
  updateModelStatus();
}

function clearStoredConfig() {
  try {
    [STORAGE.config, STORAGE.keyLocal, STORAGE.keySession].forEach((key) => {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    });
  } catch { /* ignore */ }
  state.config = { baseUrl: "", model: "", apiKey: "", remember: false };
  updateModelStatus();
}

function updateModelStatus() {
  const { baseUrl, model, apiKey } = state.config;
  const keylessLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(baseUrl);
  const ready = Boolean(baseUrl && model && (apiKey || keylessLocal));
  dom.modelStatus.textContent = ready ? model : "模型";
  dom.modelLed.classList.toggle("is-on", ready);
  dom.headSettingsBtn.setAttribute("aria-label", ready ? `模型设置：当前 ${model}` : "模型设置");
}

function showToast(message, duration = 3000) {
  window.clearTimeout(state.toastTimer);
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  state.toastTimer = window.setTimeout(() => { dom.toast.hidden = true; }, duration);
}

function showError(message) {
  dom.error.textContent = message;
  dom.error.hidden = false;
}

function clearError() {
  dom.error.hidden = true;
  dom.error.textContent = "";
}

function charCount(text) {
  return Array.from(text || "").length;
}

function citationMarkers(text) {
  const numbers = new Set();
  const pattern = /\[(\d+(?:\s*[–—\-−,，]\s*\d+)*)\]/g;
  let match;
  let markerCount = 0;
  while ((match = pattern.exec(text || ""))) {
    markerCount += 1;
    for (const bit of match[1].split(/[,，]/)) {
      const bounds = bit.split(/[–—\-−]/).map((s) => Number(s.trim())).filter(Number.isFinite);
      if (bounds.length === 1) numbers.add(bounds[0]);
      else if (bounds.length >= 2) for (let n = Math.min(...bounds); n <= Math.max(...bounds) && n - Math.min(...bounds) < 80; n += 1) numbers.add(n);
    }
  }
  return { markerCount, numbers: [...numbers].sort((a, b) => a - b) };
}

function isReferenceHeading(line) {
  return /^(?:\d+[.、)]?\s*)?(?:references|reference list|bibliography|literature cited|参考文献)\s*$/i.test(line.trim());
}

function isSectionHeading(line) {
  return /^(?:(?:\d+(?:\.\d+)*[.、)]?)\s*)?(?:abstract|summary|introduction|background|methods?|materials and methods|results?|discussion|conclusions?|limitations?|references|bibliography|acknowledg(?:e)?ments?|author contributions?|data availability|code availability|摘要|引言|前言|资料与方法|方法|结果|讨论|结论|局限|参考文献|致谢)\s*$/i.test(line.trim());
}

function analyzePlain(text, role) {
  const clean = text.trim();
  const lines = clean.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const chars = charCount(clean);
  const citations = citationMarkers(clean);
  if (role === "summary") {
    return { role, chars, sentences: splitSummary(clean).length, markers: citations.markerCount, citedNumbers: citations.numbers.length };
  }
  const headings = [];
  let refsStart = -1;
  lines.forEach((line, index) => {
    if (isSectionHeading(line) && !headings.includes(line.replace(/^\d+(?:\.\d+)*[.、)]?\s*/, ""))) {
      headings.push(line.replace(/^\d+(?:\.\d+)*[.、)]?\s*/, ""));
    }
    if (refsStart === -1 && isReferenceHeading(line)) refsStart = index;
  });
  let referenceLines = 0;
  if (refsStart >= 0) {
    for (let i = refsStart + 1; i < lines.length; i += 1) {
      if (/^(和|与|及).*(贡献|致谢)|^(acknowledg|author contributions|competing interests|funding)/i.test(lines[i])) break;
      if (/^(?:\[\d+\]|\d+[.、)])\s*\S/.test(lines[i])) referenceLines += 1;
    }
  }
  const dois = new Set((clean.match(/\b10\.\d{4,9}\/[^\s,;)\]}]+/g) || []).map((d) => d.replace(/[.).;]+$/, "")));
  return {
    role, chars, lineCount: lines.length, sections: headings.length,
    references: referenceLines, markers: citations.markerCount, citedNumbers: citations.numbers.length,
    dois: dois.size
  };
}

function currentText(role = state.activeRole) {
  return state[role === "summary" ? "summaryText" : "sourceText"];
}

function syncTextarea() {
  state[state.activeRole === "summary" ? "summaryText" : "sourceText"] = dom.textarea.value;
}

function resetResultOnEdit() {
  if (state.result) {
    state.result = null;
    state.resultMode = null;
    state.resultMeta = null;
    dom.report.hidden = true;
  }
  resetAgentConversation();
}

function resizeTextarea() {
  dom.textarea.style.height = "auto";
  dom.textarea.style.height = `${Math.min(Math.max(dom.textarea.scrollHeight, 86), 340)}px`;
}

function updateRoleTabs() {
  for (const tab of dom.tabs) {
    const active = tab.dataset.role === state.activeRole;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  dom.summaryDot.classList.toggle("has-value", Boolean(state.summaryText.trim()));
  dom.sourceDot.classList.toggle("has-value", Boolean(state.sourceText.trim()));
  const placeholders = {
    summary: "拖入 AI 摘要",
    source: "拖入论文原文"
  };
  dom.textarea.placeholder = placeholders[state.activeRole];
  dom.textarea.setAttribute("aria-label", state.activeRole === "summary" ? "待核查的 AI 摘要" : "原文证据");
}

function activateRole(role, options = {}) {
  if (!options.alreadySynced) syncTextarea();
  state.activeRole = role === "source" ? "source" : "summary";
  dom.textarea.value = currentText();
  updateRoleTabs();
  resizeTextarea();
  renderCapture();
  if (options.focus !== false) dom.textarea.focus({ preventScroll: true });
}

function renderCapture() {
  syncTextarea();
  const summary = state.summaryText.trim();
  const source = state.sourceText.trim();
  if (!summary && !source) {
    dom.intakeLine.hidden = true;
    dom.roleHint.textContent = state.running ? "核查中" : "";
    return;
  }
  dom.intakeLine.hidden = false;
  dom.summaryDot.classList.toggle("has-value", Boolean(summary));
  dom.sourceDot.classList.toggle("has-value", Boolean(source));
  const sm = analyzePlain(summary || "", "summary");
  const so = analyzePlain(source || "", "source");
  const counts = state.sourceMeta?.document?.citationSummary;
  const parts = [];
  if (summary) parts.push(`<span><b>摘要</b> ${sm.sentences} 句 · ${sm.chars.toLocaleString("zh-CN")} 字</span>`);
  if (source) {
    const src = counts
      ? `${charCount(source).toLocaleString("zh-CN")} 字 · ${counts.referenceCount} 文献 · ${counts.inTextMarkerCount} 引文`
      : `${so.chars.toLocaleString("zh-CN")} 字 · ${so.references} 文献${so.sections ? ` · ${so.sections} 节` : ""}`;
    parts.push(`<span><b>原文</b> ${src}</span>`);
  }
  dom.intakeLine.innerHTML = parts.join('<i>·</i>');
  if (summary && source) dom.roleHint.textContent = state.result ? "已核查" : "就绪";
  else if (summary) dom.roleHint.textContent = "还缺原文";
  else dom.roleHint.textContent = "还缺摘要";
}

function classifyDroppedText(text) {
  const s = analyzePlain(text, "source");
  const looksLikeArticle = s.chars > 1800 || (s.sections >= 3 && s.references >= 1) || (s.sections >= 2 && /references|bibliography|参考文献/i.test(text));
  if (looksLikeArticle) return "source";
  if (!state.summaryText.trim() && state.activeRole === "summary") return "summary";
  if (state.activeRole === "source" && !state.sourceText.trim()) return "source";
  if (!state.summaryText.trim()) return "summary";
  return state.sourceText.trim() ? "summary" : "source";
}

function setRoleText(role, text) {
  if (role === "source") {
    state.sourceText = text;
    state.sourceMeta = null;
  } else {
    state.summaryText = text;
    state.summaryAutoFilled = false;
  }
}

async function handleDroppedText(rawText) {
  const text = String(rawText || "").replace(/\r\n/g, "\n").trim();
  if (!text) return;
  resetResultOnEdit();
  const role = classifyDroppedText(text);
  syncTextarea();
  setRoleText(role, text);
  clearError();
  activateRole(role, { focus: false, alreadySynced: true });
  const stats = analyzePlain(text, role);
  if (role === "summary") showToast(`摘要 · ${stats.sentences} 句`);
  else showToast(`原文 · ${stats.chars.toLocaleString("zh-CN")} 字`);
}

function readableError(error) {
  if (!error) return "未知错误";
  if (error.name === "AbortError") return "请求超时。模型服务商没有在 180 秒内返回，请稍后重试或换更快的模型。";
  if (error instanceof ApiFailure) {
    let text = error.message;
    if (error.detail) text += `\n\n${error.detail}`;
    return text;
  }
  return error.message || "发生未预期错误";
}

// ---------------------------------------------------------------------------
// Model settings
// ---------------------------------------------------------------------------
function openSettings() {
  state.lastFocus = document.activeElement;
  dom.settingsBase.value = state.config.baseUrl || "";
  dom.settingsModel.value = state.config.model || "";
  dom.settingsKey.value = state.config.apiKey || "";
  dom.settingsRemember.checked = Boolean(state.config.remember);
  dom.settingsError.hidden = true;
  dom.settingsModal.hidden = false;
  document.body.classList.add("modal-open");
  window.requestAnimationFrame(() => dom.settingsBase.focus());
}

function closeSettings() {
  dom.settingsModal.hidden = true;
  document.body.classList.remove("modal-open");
  if (state.lastFocus && typeof state.lastFocus.focus === "function") state.lastFocus.focus({ preventScroll: true });
}

function refreshSettingsError(message) {
  dom.settingsError.textContent = message;
  dom.settingsError.hidden = !message;
}

function onSubmitSettings(event) {
  event.preventDefault();
  const baseUrl = dom.settingsBase.value.trim();
  const model = dom.settingsModel.value.trim();
  const apiKey = dom.settingsKey.value.trim();
  let parsed;
  try { parsed = new URL(baseUrl); } catch { parsed = null; }
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
    refreshSettingsError("请填写以 http:// 或 https:// 开头的 Base URL。");
    dom.settingsBase.focus();
    return;
  }
  if (!model) {
    refreshSettingsError("请填写模型 ID，例如 deepseek-flash。");
    dom.settingsModel.focus();
    return;
  }
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  if (!apiKey && !local) {
    refreshSettingsError("请填写 API Key。只有 localhost 的本地模型可以留空。");
    dom.settingsKey.focus();
    return;
  }
  saveConfig({ baseUrl, model, apiKey, remember: dom.settingsRemember.checked });
  closeSettings();
  showToast(`已保存模型设置：${model}`);
  if (state.summaryText.trim() && state.sourceText.trim()) dom.textarea.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Transport + model call
// ---------------------------------------------------------------------------
class ApiFailure extends Error {
  constructor(message, { detail = "", status = 0, code = "API" } = {}) {
    super(message);
    this.name = "ApiFailure";
    this.detail = detail;
    this.status = status;
    this.code = code;
  }
}

function normalizeEndpoint(baseUrl) {
  let value = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(value)) return value;
  return `${value}/chat/completions`;
}

async function detectProxy() {
  if (!/^https?:$/.test(location.protocol)) return false;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) return false;
  try {
    const response = await fetch("/api/health", { cache: "no-store" });
    return response.ok && (await response.json()).service === "evidence-lens-proxy";
  } catch { return false; }
}

async function postChatPayload(payload, signal) {
  const config = state.config;
  const endpoint = normalizeEndpoint(config.baseUrl);
  const headers = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  const direct = !state.proxyAvailable;
  let response;
  try {
    response = await fetch(direct ? endpoint : "/api/llm", {
      method: "POST", headers, signal,
      body: JSON.stringify(direct ? payload : { endpoint, payload })
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new ApiFailure(
      "无法连接模型接口。GitHub Pages 直连可能被服务商跨域策略拦截；请用本地 node server.mjs，或在设置里换一个允许浏览器直连的服务商。",
      { code: "NETWORK" }
    );
  }
  const raw = await response.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { /* handle below */ }
  if (!response.ok) {
    const detail = data?.error?.message || raw.slice(0, 700);
    let message = `模型服务商返回 HTTP ${response.status}。`;
    if (response.status === 401) message = "API Key 无效或已过期（401）。请检查密钥、服务商与账户权限。";
    else if (response.status === 402) message = "模型服务商返回余额不足或需付费（402）。请检查账户余额。";
    else if (response.status === 403) message = "模型服务商拒绝访问（403）。请检查密钥权限、模型是否已开通或地区限制。";
    else if (response.status === 404) message = "接口或模型不存在（404）。请检查 Base URL 是否应含 /v1，模型 ID 是否正确。";
    else if (response.status === 429) message = "请求被限流或额度已用尽（429），请稍后再试。";
    const error = new ApiFailure(message, { detail, status: response.status, code: "HTTP" });
    error.httpStatus = response.status;
    throw error;
  }
  if (!data) throw new ApiFailure("模型接口返回的不是合法 JSON 响应。请确认 Base URL 是 OpenAI Chat Completions 兼容接口。", { detail: raw.slice(0, 500) });
  if (data.error) throw new ApiFailure("模型服务商在响应中返回了错误。", { detail: data.error.message || JSON.stringify(data.error).slice(0, 600) });
  return data;
}

async function requestAudit(signal) {
  const sentences = splitSummary(state.summaryText).filter(Boolean);
  const messages = [
    { role: "system", content: AUDIT_SYSTEM },
    { role: "user", content: buildAuditUser(state.sourceText, sentences) }
  ];
  const payload = {
    model: state.config.model,
    messages,
    temperature: 0.1,
    max_tokens: 16384,
    response_format: { type: "json_object" }
  };
  let lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const data = await postChatPayload(payload, signal);
      const choice = data?.choices?.[0];
      let content = choice?.message?.content ?? "";
      if (Array.isArray(content)) content = content.map((part) => typeof part === "string" ? part : part?.text || part?.content || "").join("");
      if (choice?.finish_reason === "length") {
        throw new ApiFailure("模型输出因长度上限被截断。请缩短材料、检查服务商是否把它计入 completion，或换一个模型。");
      }
      if (!String(content).trim()) throw new ApiFailure("模型返回了空内容。请检查模型 ID 是否支持 Chat Completions，或稍后重试。");
      return { text: content, usage: data.usage || null };
    } catch (error) {
      lastError = error;
      const detail = `${error.detail || ""} ${error.message || ""}`.toLowerCase();
      if (!(error instanceof ApiFailure) || ![400, 422].includes(error.httpStatus)) throw error;
      let changed = false;
      if (detail.includes("response_format") && "response_format" in payload) {
        delete payload.response_format;
        changed = true;
      }
      if (detail.includes("temperature") && "temperature" in payload) {
        delete payload.temperature;
        changed = true;
      }
      if (detail.includes("max_tokens") && "max_tokens" in payload) {
        delete payload.max_tokens;
        changed = true;
      }
      if (!changed) throw error;
    }
  }
  throw lastError || new ApiFailure("模型调用失败。");
}

// ---------------------------------------------------------------------------
// Standalone agent: DSH kernel + multi-turn tool calls
// ---------------------------------------------------------------------------
async function detectAgent() {
  if (!state.proxyAvailable) return false;
  try {
    const response = await fetch("/api/agent/health", { cache: "no-store" });
    const data = await response.json();
    return response.ok && data?.ok === true && (data?.embeddedDsh === true || data?.testDouble === true);
  } catch { return false; }
}

function usesEmbeddedAgent() {
  if (!state.agentAvailable) return false;
  try { return new URL(state.config.baseUrl).hostname === "api.deepseek.com"; } catch { return false; }
}

function resetAgentConversation() {
  state.agentConversationId = null;
  state.agentSessionId = null;
  state.agentTrace = [];
  state.agentMessages = [];
  state.agentBusy = false;
  if (!dom.agentZone) return;
  dom.agentZone.hidden = true;
  dom.agentTraceList.innerHTML = "";
  dom.agentThread.innerHTML = "";
  dom.agentFollowInput.value = "";
  dom.agentFollowError.hidden = true;
}

async function postAgent(payload, signal) {
  let response;
  try {
    response = await fetch("/api/agent", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new ApiFailure("没有连到本地独立 Agent。请先运行 node server.mjs，再从 http://127.0.0.1:4173 打开此页。", { code: "AGENT_NETWORK" });
  }
  const raw = await response.text();
  let data = null;
  try { data = JSON.parse(raw); } catch { /* handle below */ }
  if (!response.ok || !data?.ok) {
    throw new ApiFailure(data?.error?.message || `独立 Agent 返回 HTTP ${response.status}。`, { detail: raw.slice(0, 500), status: response.status, code: data?.error?.code || "AGENT_HTTP" });
  }
  return data;
}

function renderAgentTraceUI() {
  if (!dom.agentZone) return;
  const trace = state.agentTrace || [];
  dom.agentTraceSummary.textContent = `Agent · ${trace.length} 次工具调用`;
  dom.agentTraceList.innerHTML = trace.map((t) => `<li class="${t.status === "error" ? "is-error" : ""}">${escapeHtml(t.tool || "工具")} ${escapeHtml(t.status === "error" ? "失败" : t.status === "running" ? "运行中" : "完成")}</li>`).join("");
  dom.agentThread.innerHTML = (state.agentMessages || []).map((m) => `<div class="agent-msg is-${m.role === "user" ? "user" : "agent"}">${escapeHtml(m.text || "")}</div>`).join("");
  dom.agentZone.hidden = !state.agentConversationId;
}

function appendAgentMessage(role, text) {
  state.agentMessages.push({ role, text });
  const node = document.createElement("div");
  node.className = `agent-msg is-${role === "user" ? "user" : "agent"}`;
  node.textContent = text || "";
  dom.agentThread.appendChild(node);
  dom.agentZone.hidden = false;
}

async function requestAgentAudit(summary, source, signal) {
  const data = await postAgent({
    materials: { summary, source },
    apiKey: state.config.apiKey,
    baseUrl: state.config.baseUrl,
    model: state.config.model
  }, signal);
  if (!data.report?.result) {
    throw new ApiFailure("Agent 已结束，但没有找到 evidence_lens_audit_document 写出的报告。", { detail: data.text || "" });
  }
  state.agentConversationId = data.conversationId;
  state.agentSessionId = data.sessionId;
  state.agentTrace = Array.isArray(data.trace) ? data.trace : [];
  state.agentMessages = data.text ? [{ role: "agent", text: data.text }] : [];
  state.result = data.report.result;
  state.resultMode = "agent";
  state.resultMeta = {
    model: data.report.run?.model || state.config.model,
    elapsedMs: data.report.run?.elapsedMs || 0,
    usage: data.report.run?.usage || null,
    promptVersion: data.report.run?.promptVersion || PROMPT_VERSION,
    provider: data.report.run?.provider || "dsh"
  };
  renderReport();
  renderAgentTraceUI();
}

async function handleAgentFollow(event) {
  if (event) event.preventDefault();
  if (state.agentBusy || !state.agentConversationId) return;
  const message = dom.agentFollowInput.value.trim();
  if (!message) return;
  dom.agentFollowError.hidden = true;
  state.agentBusy = true;
  dom.agentFollowBtn.disabled = true;
  dom.agentFollowInput.disabled = true;
  dom.agentFollowInput.value = "";
  appendAgentMessage("user", message);
  try {
    const data = await postAgent({
      conversationId: state.agentConversationId,
      message,
      apiKey: state.config.apiKey,
      baseUrl: state.config.baseUrl,
      model: state.config.model
    });
    if (Array.isArray(data.trace)) state.agentTrace.push(...data.trace);
    appendAgentMessage("agent", data.text || "（没有文字回复）");
    renderAgentTraceUI();
  } catch (error) {
    dom.agentFollowError.textContent = readableError(error);
    dom.agentFollowError.hidden = false;
    dom.agentFollowInput.value = message;
  } finally {
    state.agentBusy = false;
    dom.agentFollowBtn.disabled = false;
    dom.agentFollowInput.disabled = false;
    dom.agentFollowInput.focus({ preventScroll: true });
  }
}

// ---------------------------------------------------------------------------
// Result rendering
// ---------------------------------------------------------------------------
function atomHtml(atom) {
  const stateName = ["ok", "gap", "warn"].includes(atom?.state) ? atom.state : "warn";
  return `<span class="r-atom" data-state="${stateName}"><i></i><b>${escapeHtml(atom?.label || "要素")}</b>${escapeHtml(atom?.value || "")}</span>`;
}

function evidenceHtml(claim) {
  const evidence = Array.isArray(claim.evidence) ? claim.evidence : [];
  if (!evidence.length) return `<p class="r-explain">原文中未定位到对应句子。</p>`;
  return evidence.map((ev) => `<blockquote class="r-evidence${ev.verified ? "" : " is-unverified"}"><small>${escapeHtml(ev.location || "")}${ev.verified ? " · 原文确有这句" : " · 未逐字命中"}</small>${escapeHtml(ev.quote || "")}</blockquote>`).join("");
}

function claimHtml(claim) {
  const meta = STATUS_META[claim.status] || STATUS_META.uncertain;
  const atoms = Array.isArray(claim.atoms) ? claim.atoms : [];
  const stateLabel = claim.status === "supported" ? meta.label : `${meta.label} · ${meta.badge}`;
  return `
    <details class="r-claim tone-${meta.tone}" data-claim-id="${escapeHtml(claim.id)}">
      <summary class="r-sum">
        <span class="r-index">${String(claim.index).padStart(2, "0")}</span>
        <span class="r-main">
          <span class="r-label">${meta.symbol} ${escapeHtml(stateLabel)}</span>
          <span class="r-quote">${escapeHtml(claim.quote || "")}</span>
        </span>
        <span class="r-chev" aria-hidden="true">＋</span>
      </summary>
      <div class="r-body">
        <div><span class="r-label-small">原因</span><p class="r-explain">${escapeHtml(claim.explanation || "")}</p></div>
        ${claim.warning ? `<div class="r-warning">${escapeHtml(claim.warning)}</div>` : ""}
        ${atoms.length ? `<div><span class="r-label-small">要素</span><div class="r-atoms">${atoms.map(atomHtml).join("")}</div></div>` : ""}
        <div><span class="r-label-small">原文</span>${evidenceHtml(claim)}</div>
        <div class="r-rewrite">
          <div><span class="r-label-small">改写</span><p>${escapeHtml(claim.rewrite || "")}</p></div>
          <button type="button" class="r-copy" data-copy-rewrite="${escapeHtml(claim.id)}" aria-label="复制改写">复制</button>
        </div>
      </div>
    </details>`;
}

function renderReport() {
  const audit = state.result;
  if (!audit) return;
  const claims = audit.claims || [];
  const counts = statusCounts(claims);
  const mode = state.resultMode;
  const flagged = counts.needs + counts.unclear;
  dom.reportTitle.textContent = flagged > 0 ? `${flagged} 处需核对` : "未见明显缺口";
  dom.reportMeta.textContent = mode === "demo"
    ? `示例 · ${claims.length} 句 · 引文 ${counts.verifiedQuotes}/${counts.allQuotes}`
    : `${state.resultMeta?.model || state.config.model} · ${(state.resultMeta?.elapsedMs / 1000).toFixed(1)}s · 引文 ${counts.verifiedQuotes}/${counts.allQuotes}`;
  dom.reportList.innerHTML = claims.map((claim) => claimHtml(claim)).join("");
  dom.report.hidden = false;
  dom.roleHint.textContent = "已核查";
}

async function copyRewriteButton(button) {
  const claim = state.result?.claims.find((c) => c.id === button.dataset.copyRewrite);
  if (!claim) return;
  const text = claim.rewrite || "";
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch { copied = false; }
  if (!copied) {
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.appendChild(helper);
    helper.select();
    copied = document.execCommand("copy");
    helper.remove();
  }
  showToast(copied ? "已复制这条改写，可以直接放回笔记" : "复制失败，请选中文字手动复制");
}

// ---------------------------------------------------------------------------
// File input + drag/drop
// ---------------------------------------------------------------------------
let demoPromise = null;
async function getDemo() {
  if (!demoPromise) {
    demoPromise = fetch("studio-demo.json").then((response) => {
      if (!response.ok) throw new Error("示例数据没有加载成功。");
      return response.json();
    });
  }
  return demoPromise;
}

async function loadExample() {
  try {
    const demo = await getDemo();
    resetResultOnEdit();
    state.summaryText = demo.DEMO_SUMMARY;
    state.summaryAutoFilled = false;
    state.sourceText = demo.DEMO_SOURCE;
    state.sourceMeta = null;
    state.activeRole = "summary";
    dom.textarea.value = state.summaryText;
    updateRoleTabs();
    resizeTextarea();
    clearError();
    const audit = postProcessAudit(demo.DEMO_RAW, demo.DEMO_SUMMARY, demo.DEMO_SOURCE);
    state.result = audit;
    state.resultMode = "demo";
    renderCapture();
    renderReport();
    window.requestAnimationFrame(() => dom.report.scrollIntoView({ behavior: "smooth", block: "start" }));
    showToast("示例 · 5 句", 2200);
  } catch (error) {
    showError(`示例载入失败：${readableError(error)}`);
  }
}

async function extractFile(file) {
  const name = file.name || "未命名文件";
  const ext = name.toLowerCase().split(".").pop();
  if (["txt", "md"].includes(ext)) {
    const text = await file.text();
    if (text.length > 80000) throw new Error("这个文本文件超过 80,000 字符，请先截取相关段落。");
    return { text, meta: null };
  }
  if (!["pdf", "docx"].includes(ext)) throw new Error("只支持 .pdf、.docx、.txt、.md 文件。");
  let response;
  try {
    response = await fetch(`/api/extract?name=${encodeURIComponent(name)}`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file
    });
  } catch {
    throw new Error("没有连到本地解析服务。请先运行 node server.mjs，再从 http://127.0.0.1:4173 打开此页。");
  }
  if (!response.ok) {
    let message = "";
    try { message = (await response.json())?.error?.message || ""; } catch { /* ignore */ }
    if (response.status === 404 || response.status === 405) {
      message = "PDF / Word 文件直读需要本地服务（node server.mjs，localhost:4173）；GitHub Pages 静态页只支持拖入纯文本。";
    }
    throw new Error(message || `文件解析失败（${response.status}）。`);
  }
  const data = await response.json();
  if (!data?.document?.fullText) throw new Error("解析结果里没有正文文本。");
  return { text: data.document.fullText, meta: { file: data.file, document: data.document } };
}

async function attachFile(file) {
  const extension = (file.name || "").toLowerCase().split(".").pop();
  if (["pdf", "docx"].includes(extension)) {
    dom.roleHint.textContent = `正在本地解析 ${file.name}…`;
  }
  try {
    const result = await extractFile(file);
    resetResultOnEdit();
    syncTextarea();
    const documentMeta = result.meta?.document;
    const abstract = typeof documentMeta?.abstract === "string" ? documentMeta.abstract.trim() : "";
    const takeAbstract = Boolean(abstract) && (!state.summaryText.trim() || state.summaryAutoFilled);
    let sourceText = result.text;
    if (takeAbstract) {
      // An uploaded paper's Abstract is a useful default for "what do we check?",
      // but it must not also remain in the evidence source (that would self-verify).
      const at = sourceText.indexOf(abstract);
      if (at >= 0) sourceText = (sourceText.slice(0, at).replace(/\s+$/, "") + "\n\n" + sourceText.slice(at + abstract.length).replace(/^\s+/, "")).trim();
      state.summaryText = abstract;
      state.summaryAutoFilled = true;
      state.activeRole = "summary";
    } else {
      state.activeRole = "source";
    }
    state.sourceText = sourceText;
    state.sourceMeta = result.meta;
    dom.textarea.value = state.activeRole === "summary" ? state.summaryText : state.sourceText;
    updateRoleTabs();
    resizeTextarea();
    renderCapture();
    clearError();
    if (documentMeta) {
      const d = documentMeta;
      showToast(`${file.name}${takeAbstract ? " · 已取摘要" : ""} · ${d.citationSummary?.referenceCount ?? "?"} 文献`, 3600);
    } else {
      showToast(file.name);
    }
  } catch (error) {
    dom.roleHint.textContent = "";
    showError(readableError(error));
  } finally {
    dom.fileInput.value = "";
  }
}

function hasTransferData(event) {
  const types = event.dataTransfer?.types || [];
  return types.includes("text/plain") || types.includes("Text") || types.includes("Files");
}

async function onDrop(event) {
  event.preventDefault();
  state.dragDepth = 0;
  dom.form.classList.remove("is-dragging");
  const transfer = event.dataTransfer;
  if (!transfer) return;
  if (transfer.files?.length) {
    for (const file of [...transfer.files]) await attachFile(file);
    return;
  }
  const text = transfer.getData("text/plain") || transfer.getData("Text") || transfer.getData("text");
  if (text.trim()) await handleDroppedText(text);
  else showError("没有读到文字。");
}

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------
async function handleAnalyze(event) {
  if (event) event.preventDefault();
  if (state.running) return;
  clearError();
  syncTextarea();
  const summary = state.summaryText.trim();
  const source = state.sourceText.trim();
  if (!summary) {
    activateRole("summary");
    showError("还缺摘要。");
    return;
  }
  const sentences = splitSummary(summary).filter(Boolean);
  if (sentences.length === 0) {
    showError("没有可核查的句子。");
    return;
  }
  if (sentences.length > 20) {
    showError(`超过单次上限（${sentences.length}/20 句）。请分两次。`);
    return;
  }
  if (!source) {
    activateRole("source");
    showError("还缺原文。");
    return;
  }
  if (!state.config.baseUrl || !state.config.model) {
    openSettings();
    showError("先填模型设置。");
    return;
  }
  state.running = true;
  resetResultOnEdit();
  dom.form.classList.add("is-loading");
  dom.form.setAttribute("aria-busy", "true");
  dom.sendBtn.disabled = true;
  dom.roleHint.textContent = "核查中";
  const start = performance.now();
  const controller = new AbortController();
  const agentMode = usesEmbeddedAgent();
  const timer = window.setTimeout(() => controller.abort(), agentMode ? 480000 : 180000);
  try {
    if (agentMode) {
      await requestAgentAudit(summary, source, controller.signal);
    } else {
      const response = await requestAudit(controller.signal);
      const parsed = parseModelJson(response.text);
      state.result = postProcessAudit(parsed, summary, source);
      state.resultMode = "live";
      state.resultMeta = { model: state.config.model, elapsedMs: performance.now() - start, usage: response.usage, promptVersion: PROMPT_VERSION };
      renderReport();
    }
    window.requestAnimationFrame(() => dom.report.scrollIntoView({ behavior: "smooth", block: "start" }));
    const c = statusCounts(state.result.claims);
    showToast(`核查完成：${c.direct} 条有直接证据，${c.needs} 条需核对原文`, 4000);
  } catch (error) {
    if (error?.code === "BAD_MODEL_JSON") {
      showError(`模型返回了文字，但没有给出可解析的 JSON 核查结果。\n${error.message}\n\n原始输出（节选）：\n${(error.raw || "").slice(0, 1200)}`);
    } else {
      showError(readableError(error));
    }
  } finally {
    window.clearTimeout(timer);
    state.running = false;
    dom.form.classList.remove("is-loading");
    dom.form.removeAttribute("aria-busy");
    dom.sendBtn.disabled = false;
    updateRoleTabs();
    renderCapture();
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
function bindEvents() {
  dom.textarea.addEventListener("input", () => {
    resetResultOnEdit();
    clearError();
    syncTextarea();
    if (state.activeRole === "summary") state.summaryAutoFilled = false;
    if (state.activeRole === "source") state.sourceMeta = null;
    updateRoleTabs();
    renderCapture();
    resizeTextarea();
  });
  dom.textarea.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      dom.form.requestSubmit();
    }
  });
  for (const tab of dom.tabs) tab.addEventListener("click", () => activateRole(tab.dataset.role));
  dom.form.addEventListener("submit", handleAnalyze);
  dom.agentFollowForm.addEventListener("submit", handleAgentFollow);
  dom.form.addEventListener("dragenter", (event) => {
    if (!hasTransferData(event)) return;
    event.preventDefault();
    state.dragDepth += 1;
    dom.form.classList.add("is-dragging");
  });
  dom.form.addEventListener("dragover", (event) => {
    if (!hasTransferData(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  dom.form.addEventListener("dragleave", (event) => {
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0 || !dom.form.contains(event.relatedTarget)) dom.form.classList.remove("is-dragging");
  });
  dom.form.addEventListener("drop", onDrop);
  dom.filePickBtn.addEventListener("click", () => dom.fileInput.click());
  dom.fileInput.addEventListener("change", async () => {
    for (const file of [...dom.fileInput.files]) await attachFile(file);
  });
  dom.settingsBtn.addEventListener("click", openSettings);
  dom.headSettingsBtn.addEventListener("click", openSettings);
  dom.settingsForm.addEventListener("submit", onSubmitSettings);
  dom.clearSettingsBtn.addEventListener("click", () => {
    clearStoredConfig();
    dom.settingsBase.value = "";
    dom.settingsModel.value = "";
    dom.settingsKey.value = "";
    dom.settingsRemember.checked = false;
    refreshSettingsError("");
    showToast("已清空本机保存的模型设置");
  });
  dom.settingsModal.addEventListener("click", (event) => {
    if (event.target.closest("[data-close-settings]")) closeSettings();
  });
  for (const chip of $$(".provider-chip")) {
    chip.addEventListener("click", () => {
      const p = PROVIDERS[chip.dataset.provider];
      if (!p) return;
      dom.settingsBase.value = p.baseUrl;
      dom.settingsModel.value = p.model;
      refreshSettingsError("");
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dom.settingsModal.hidden) closeSettings();
  });
  dom.exampleBtn.addEventListener("click", loadExample);
  dom.backToComposerBtn.addEventListener("click", () => {
    dom.form.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => dom.textarea.focus({ preventScroll: true }), 350);
  });
  dom.reportList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-copy-rewrite]");
    if (button) copyRewriteButton(button);
  });
}

async function boot() {
  updateModelStatus();
  updateRoleTabs();
  renderCapture();
  bindEvents();
  state.proxyAvailable = await detectProxy();
  state.agentAvailable = await detectAgent();
  const health = new URLSearchParams(location.search).get("demo");
  if (health === "1") loadExample();
}

boot();
