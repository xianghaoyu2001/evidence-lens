/**
 * Evidence-sufficiency audit semantics shared by the DSH plugin.
 * This is the Node counterpart of the browser prototype's validated pipeline.
 */

export const STATUS_META = {
  supported: { label: "有直接证据", badge: "直接支持", symbol: "✓", tone: "ok" },
  partial: { label: "需核对原文", badge: "范围被放大", symbol: "!", tone: "warn" },
  not_reported: { label: "需核对原文", badge: "原文未报告", symbol: "!", tone: "warn" },
  contradicted: { label: "与原文矛盾", badge: "与原文矛盾", symbol: "×", tone: "bad" },
  uncertain: { label: "暂时无法判断", badge: "材料不足", symbol: "?", tone: "neutral" }
};

const STATUS_ALIASES = {
  SUPPORTED: "supported",
  DIRECT: "supported",
  PARTIAL: "partial",
  PARTIAL_SCOPE: "partial",
  OVERREACH: "partial",
  NOT_REPORTED: "not_reported",
  NOTREPORTED: "not_reported",
  NOT_REPORT: "not_reported",
  CONTRADICTED: "contradicted",
  CONTRADICTORY: "contradicted",
  CONTRADICTION: "contradicted",
  UNCERTAIN: "uncertain",
  INSUFFICIENT: "uncertain",
  UNSUPPORTED: "uncertain"
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function clampString(value, max = 2000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function stripWrappingQuote(text) {
  return String(text ?? "")
    .trim()
    .replace(/^[\s"'“”‘’「」『』]+/, "")
    .replace(/[\s"'“”‘’「」『』]+$/, "")
    .replace(/^(?:…|\.\.\.)+/, "")
    .replace(/(?:…|\.\.\.)+$/, "")
    .trim();
}

function normalizeForMatch(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\ufeff\u00ad]/g, "")
    .replace(/\[\s*\d+(?:\s*[,，、;；\-–−]\s*\d+)*\s*\]/g, "")
    .replace(/[“”„‟«»〝〞]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[‐‑‒–—―﹣−]/g, "-")
    .replace(/[…]/g, "...")
    .replace(/[\s\u00a0\u3000]+/g, "")
    .replace(/[［【〔]/g, "[")
    .replace(/[］】〕]/g, "]")
    .trim();
}

export function verifyQuoteInSource(quote, normalizedSource) {
  const cleaned = normalizeForMatch(stripWrappingQuote(quote));
  if (cleaned.length < 8) return false;
  return normalizedSource.includes(cleaned);
}

export function splitSummary(text) {
  const input = String(text ?? "").replace(/\r\n?/g, "\n");
  const lines = input.split("\n");
  const output = [];
  for (const rawLine of lines) {
    const line = rawLine.replace(/[ \t\u00a0\u3000]+/g, " ").trim();
    if (!line) continue;
    let start = 0;
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      let boundary = false;
      if ("。！？!?；;".includes(ch)) boundary = true;
      else if (ch === ".") {
        const prev = line[i - 1] || "";
        const next = line[i + 1] || "";
        if (!/\d/.test(prev) && (next === "" || /\s/.test(next))) boundary = true;
      }
      if (!boundary) {
        i += 1;
        continue;
      }
      let end = i + 1;
      while (end < line.length && /[。！？!?；;.…"”’」』）)\]]/.test(line[end])) {
        if (line[end] === "]" && !/^\[\s*\d/.test(line.slice(end - 4, end + 1))) break;
        end += 1;
      }
      let cursor = end;
      while (true) {
        let next = cursor;
        while (next < line.length && /\s/.test(line[next])) next += 1;
        if (line[next] !== "[") break;
        const close = line.indexOf("]", next);
        if (close !== -1 && close - next <= 20 && /^\[\s*\d+(?:\s*[,，、;；\-–]\s*\d+)*\s*\]$/.test(line.slice(next, close + 1))) {
          cursor = close + 1;
          continue;
        }
        break;
      }
      const segment = line.slice(start, cursor).trim();
      if (segment && /[\p{L}\p{N}]/u.test(segment)) output.push(segment);
      start = cursor;
      i = cursor;
    }
    const tail = line.slice(start).trim();
    if (tail && /[\p{L}\p{N}]/u.test(tail)) output.push(tail);
  }
  return output;
}

function normalizeStatus(rawStatus) {
  if (typeof rawStatus !== "string") return "uncertain";
  const key = rawStatus.trim().toUpperCase().replace(/[\s-]+/g, "_");
  return STATUS_ALIASES[key] || "uncertain";
}

function normalizeAtomState(rawState) {
  const s = String(rawState || "").toLowerCase();
  if (["ok", "supported", "match", "yes", "true"].includes(s)) return "ok";
  if (["gap", "missing", "no", "false", "fail"].includes(s)) return "gap";
  return "warn";
}

/**
 * Strict-ish JSON extraction from the model's text response.
 */
export function parseModelJson(text) {
  let cleaned = String(text || "").trim().replace(/^\uFEFF/, "");
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const attempts = [cleaned];
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const sliced = cleaned.slice(firstBrace, lastBrace + 1);
    attempts.push(sliced);
    attempts.push(sliced.replace(/,\s*([}\]])/g, "$1"));
    // Models occasionally emit straight newlines inside JSON strings. Only
    // apply this last-resort repair if normal parsing failed.
    attempts.push(sliced.replace(/,\s*([}\]])/g, "$1").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ""));
  }
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && Array.isArray(parsed.claims)) return parsed;
    } catch {
      // next candidate
    }
  }
  const error = new Error("模型没有返回可解析的 JSON 核查结果。");
  error.code = "BAD_MODEL_JSON";
  error.raw = cleaned.slice(0, 3000);
  throw error;
}

/**
 * Validate an untrusted model result against the exact source text.
 */
export function postProcessAudit(rawResult, summary, source) {
  const sentences = splitSummary(summary);
  const normalizedSource = normalizeForMatch(source);
  const rawClaims = Array.isArray(rawResult?.claims) ? rawResult.claims : [];
  const byIndex = new Map();
  rawClaims.forEach((claim, position) => {
    if (!claim || typeof claim !== "object") return;
    const index = Number.isFinite(Number(claim.index)) ? Number(claim.index) : position + 1;
    if (index >= 1 && index <= sentences.length && !byIndex.has(index)) byIndex.set(index, claim);
  });

  const claims = sentences.map((sentence, offset) => {
    const index = offset + 1;
    const raw = byIndex.get(index);
    if (!raw) {
      return {
        id: `c${index}`,
        index,
        quote: sentence,
        status: "uncertain",
        headline: "模型没有返回这一句的判断",
        explanation: "模型的输出缺少这一句。系统不会把它当作“通过”，而是保留为“暂时无法判断”，请人工核对或重新运行。",
        atoms: [{ label: "输出完整性", value: "模型返回结果缺失", state: "warn" }],
        evidence: [],
        rewrite: "暂不改写：请先人工核对原文，或重新运行核查。",
        warning: "自动核查不完整：缺少该句对应的结构化结果。",
        missing: true
      };
    }
    let status = normalizeStatus(raw.status);
    const originalStatus = status;
    const originalLabel = STATUS_META[status].label;
    let headline = clampString(raw.headline, 80) || STATUS_META[status].badge;
    let explanation = clampString(raw.explanation, 1200);
    let warning = "";
    let rewrite = clampString(raw.rewrite, 700);
    const evidence = [];
    if (Array.isArray(raw.evidence)) {
      raw.evidence.slice(0, 5).forEach((item) => {
        if (!item || typeof item !== "object") return;
        const quote = stripWrappingQuote(clampString(item.quote, 2000));
        if (!quote || !/[\p{L}\p{N}]/u.test(quote)) return;
        const location = clampString(item.location, 160) || "模型未标注位置";
        evidence.push({ location, quote, verified: verifyQuoteInSource(quote, normalizedSource) });
      });
    }
    evidence.sort((a, b) => Number(b.verified) - Number(a.verified));
    const verifiedEvidence = evidence.filter((e) => e.verified);
    if (["supported", "partial", "contradicted"].includes(status) && verifiedEvidence.length === 0) {
      const hadUnverified = evidence.length > 0;
      status = "uncertain";
      headline = "模型结论缺少可定位的原文依据";
      explanation =
        `模型原本判定为“${originalLabel}”，但` +
        (hadUnverified ? "它给出的引文无法在给定原文中逐字找到。" : "它没有给出任何能在给定原文中逐字找到的引文。") +
        "系统已把这条降级为“暂时无法判断”，请不要仅凭模型标签采信。";
      warning = "自动校验未通过：支持性判断没有可逐字匹配的原文引文。可能是模型改写或编造了引文，也可能只是标点、省略号等格式差异，请人工核对。";
      rewrite = "暂不改写：先回到原文确认是否有直接依据。";
    } else if (status === "not_reported" && evidence.length > 0 && verifiedEvidence.length === 0) {
      warning = "模型给出的“原文线索”没有逐字命中给定原文，请人工确认它关于“未报告”的判断。";
    } else if (status === "uncertain" && evidence.length > 0 && verifiedEvidence.length === 0) {
      warning = "模型附加的引文没有逐字命中给定原文，请人工核对上下文。";
    }
    if (!explanation) explanation = "模型没有给出详细解释。请点击原文上下文自行判断。";
    const atoms = [];
    if (Array.isArray(raw.atoms)) {
      raw.atoms.slice(0, 7).forEach((atom) => {
        if (!atom || typeof atom !== "object") return;
        const label = clampString(atom.label, 30);
        const value = clampString(atom.value, 130);
        if (!label || !value) return;
        atoms.push({ label, value, state: normalizeAtomState(atom.state) });
      });
    }
    if (atoms.length === 0) atoms.push({ label: "判定摘要", value: STATUS_META[status].badge, state: status === "supported" ? "ok" : "warn" });
    if (!rewrite) rewrite = status === "supported" ? "可以保留，但仍需注意研究人群、时间窗和结论强度的限定条件。" : "请先核查原文，并把表述限定在原文实际报告的对象、时间窗和结论强度内。";
    return {
      id: `c${index}`,
      index,
      quote: sentence,
      status,
      headline,
      explanation,
      atoms,
      evidence,
      rewrite,
      warning,
      was_downgraded: status !== originalStatus
    };
  });
  const overall = clampString(rawResult?.overall, 1200) || "这是模型的初筛，不是终审。请把提醒当作待核对的线索。";
  return {
    claims,
    overall,
    generatedAt: new Date().toISOString()
  };
}

export function statusCounts(claims) {
  return {
    total: claims.length,
    direct: claims.filter((c) => c.status === "supported").length,
    needs: claims.filter((c) => ["partial", "not_reported", "contradicted"].includes(c.status)).length,
    unclear: claims.filter((c) => c.status === "uncertain").length,
    verifiedQuotes: claims.reduce((sum, c) => sum + c.evidence.filter((e) => e.verified).length, 0),
    allQuotes: claims.reduce((sum, c) => sum + c.evidence.length, 0)
  };
}

export function renderMarkdownReport({ fileInfo, docInfo, summary, audit, run }) {
  const counts = statusCounts(audit.claims);
  const lines = [];
  lines.push(`# 证据镜核查报告：${docInfo.title || fileInfo.name}`, "");
  lines.push(`- 原始文件：\`${fileInfo.path}\``);
  lines.push(`- 格式：${docInfo.format.toUpperCase()} · 页数：${docInfo.pageCount ?? "—"} · 正文段落/行：${docInfo.paragraphs.length} · 全文 ${docInfo.charCount.toLocaleString("zh-CN")} 字符`);
  lines.push(`- 原始文件 SHA-256：\`${fileInfo.sha256}\``);
  lines.push(`- 参考文献：${docInfo.citationSummary.referenceCount} 条 · 文中引文标记：${docInfo.citationSummary.inTextMarkerCount} 处 · 被引用文献：${docInfo.citationSummary.citedReferenceCount} 条`);
  lines.push(`- 未解析的引文编号：${docInfo.citationSummary.unresolvedCitationNumbers.join(", ") || "无"} · 未被文中引用的文献：${docInfo.citationSummary.uncitedReferenceNumbers.join(", ") || "无"}`);
  lines.push(`- 核查模型：${run.provider}/${run.model} · ${(run.elapsedMs / 1000).toFixed(1)} s · prompt ${run.promptVersion}`);
  lines.push(`- 模型用量：${run.usage ? JSON.stringify(run.usage) : "未返回"}`);
  lines.push("");
  lines.push("> 判定仅针对给定原文材料；引文已做逐字命中校验，但支持性判断仍可能出错，需要研究者核对。");
  lines.push("", "## 核查摘要", "");
  lines.push(`**${counts.total} 条可核查主张：${counts.direct} 条有直接证据，${counts.needs} 条需核查，${counts.unclear} 条暂时无法判断。**`, "");
  lines.push(audit.overall, "");
  lines.push("## 待核查项", "");
  const flagged = audit.claims.filter((c) => c.status !== "supported");
  if (flagged.length === 0) lines.push("模型未标出需核查项。仍请结合下方逐条证据与人工判断。");
  for (const c of flagged) {
    const meta = STATUS_META[c.status];
    lines.push(`### ${c.id.toUpperCase()} · ${meta.label}${meta.badge !== meta.label ? " · " + meta.badge : ""}`, "");
    lines.push(`> ${c.quote}`, "");
    lines.push(`**${c.headline}**`, "", c.explanation, "");
    if (c.atoms.length) {
      lines.push("| 要素 | 状态 | 内容 |", "|---|---|---|");
      for (const a of c.atoms) lines.push(`| ${a.label.replace(/\|/g, "/")} | ${a.state} | ${a.value.replace(/\|/g, "/")} |`);
      lines.push("");
    }
    for (const e of c.evidence) {
      lines.push(`- 原文（${e.verified ? "已逐字命中" : "未逐字命中"}；${e.location}）：${e.quote}`);
    }
    lines.push(`- 建议改写：${c.rewrite}`, "");
  }
  lines.push("## 逐句总览", "", "| # | 状态 | 判定 | 摘要原句 |", "|---|---|---|---|");
  for (const c of audit.claims) {
    const meta = STATUS_META[c.status];
    lines.push(`| ${c.index} | ${meta.label}${c.status === "supported" ? "" : " · " + meta.badge} | ${c.headline.replace(/\|/g, "/")} | ${c.quote.replace(/\|/g, "/")} |`);
  }
  lines.push("", "## AI 摘要原文", "", summary, "");
  lines.push("## 文献与引用读取", "");
  lines.push(`- 摘要：${docInfo.abstractFound ? `已直接读取（${docInfo.abstract.length} 字符）` : "未识别到 Abstract 标题"}`);
  lines.push(`- 参考文献：${docInfo.references.length} 条（原始编号/文本保留）`);
  lines.push(`- 文中引文：${docInfo.citations.length} 个标记，已解析到 ${docInfo.citationSummary.citedReferenceCount} 条参考文献`);
  if (docInfo.citationSummary.unresolvedCitationNumbers.length) lines.push(`- 无法解析的编号：${docInfo.citationSummary.unresolvedCitationNumbers.join(", ")}`);
  lines.push("");
  return lines.join("\n");
}
