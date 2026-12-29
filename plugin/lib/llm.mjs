/**
 * Model access through DSH's LLM service. In this profile that service is
 * registered by @deepseek-ai/dsh-llm-pi-ai (the pi-ai adapter), so Evidence
 * Lens does not need to store provider keys or call provider SDKs directly.
 */

function requestMessages(system, userText) {
  const messages = [];
  // The DSH llm service accepts request-only user input objects. In this
  // version content is an array of typed text blocks.
  messages.push({ role: "user", content: [{ type: "text", text: userText }] });
  return { system, messages };
}

function failureMessage(reason) {
  if (!reason) return "未知原因";
  if (typeof reason === "string") return reason;
  const failure = reason.failure || reason.error || reason;
  return failure.message || JSON.stringify(failure).slice(0, 800);
}

/**
 * @param {object} llm DSH llm service (ctx.get('llm')).
 * @param {object} options
 */
export async function generateText(llm, options) {
  if (!llm) throw new Error("当前 DSH 没有可用的 LLM 服务。请确认已启用模型路由。");
  const {
    provider = "deepseek-account",
    model = "deepseek-flash",
    system = "",
    userText = "",
    maxTokens = 8192,
    temperature,
    reasoningEffort,
    signal,
    onProgress
  } = options;
  const { messages } = requestMessages(system, userText);
  const request = { provider, model, messages, maxTokens };
  if (system) request.system = system;
  if (typeof temperature === "number") request.temperature = temperature;
  if (reasoningEffort) request.reasoningEffort = reasoningEffort;
  if (signal) request.signal = signal;

  let text = "";
  let reasoningChars = 0;
  let usage = null;
  let finished = null;
  let lastBlockText = "";
  for await (const chunk of llm.stream(request)) {
    if (chunk.type === "text-delta") {
      text += chunk.text || "";
      if (onProgress) onProgress({ chars: text.length, reasoningChars });
    } else if (chunk.type === "reasoning-delta") {
      reasoningChars += (chunk.text || "").length;
    } else if (chunk.type === "block-end") {
      if (chunk.block?.type === "text" && typeof chunk.block.text === "string") lastBlockText = chunk.block.text;
    } else if (chunk.type === "usage") {
      usage = chunk.usage || usage;
    } else if (chunk.type === "finish") {
      finished = chunk.reason || null;
    }
  }
  if (!text && lastBlockText) text = lastBlockText;
  const kind = finished?.kind || (finished && finished.kind) || (finished ? "unknown" : "missing");
  if (kind !== "stop") {
    throw new Error(`模型 ${provider}/${model} 未正常结束（${kind}）：${failureMessage(finished)}`);
  }
  if (!text.trim()) {
    throw new Error(`模型 ${provider}/${model} 返回了空文本。请检查该路由是否支持当前调用，或尝试另一个模型。`);
  }
  return {
    text,
    reasoningChars,
    usage,
    provider,
    model,
    finish: finished
  };
}
