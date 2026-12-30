import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { ingestDocument, summarizeDocumentForTool, resolveFilePath, makeSnippet } from "./documents.mjs";
import { runRefCheck } from "./refcheck.mjs";
import { runClaimcite } from "./claimcite.mjs";
import { generateText } from "./llm.mjs";
import { buildSummaryUser, buildAuditUser, SUMMARY_SYSTEM, AUDIT_SYSTEM, PROMPT_VERSION } from "./prompts.mjs";
import { splitSummary, parseModelJson, postProcessAudit, statusCounts, STATUS_META, renderMarkdownReport } from "./audit.mjs";

function resolveConfig(config) {
  return {
    provider: typeof config?.provider === "string" && config.provider ? config.provider : "deepseek-account",
    model: typeof config?.model === "string" && config.model ? config.model : "deepseek-flash",
    summaryMaxTokens: Number.isInteger(config?.summaryMaxTokens) ? config.summaryMaxTokens : 8192,
    auditMaxTokens: Number.isInteger(config?.auditMaxTokens) ? config.auditMaxTokens : 16384,
    python: typeof config?.python === "string" ? config.python : ""
  };
}

function cwdOf(exec) {
  return exec?.agent?.session?.header?.cwd || process.cwd();
}

function ellipsis(text, max = 200) {
  return makeSnippet(text, max);
}

function toPlainJson(value) {
  return JSON.parse(JSON.stringify(value, (_key, item) => (typeof item === "bigint" ? String(item) : item)));
}

const OUTPUT = { schema: { type: "object", additionalProperties: true } };
const textRenderer = (fn) => (_args, value) => [{ type: "text", text: fn(value) }];

function renderDocument(value) {
  const d = value.document;
  const lines = [];
  lines.push(`已直接读取 ${value.file.name}（${value.file.format.toUpperCase()}），原始 SHA-256 ${value.file.sha256.slice(0, 16)}…`);
  lines.push(`标题：${d.title}`);
  lines.push(`结构：${d.pageCount ?? "—"} 页 · ${d.paragraphCount} 段/行 · ${d.fullTextChars.toLocaleString("zh-CN")} 字符 · 摘要 ${d.abstractFound ? d.abstractChars + " 字符" : "未识别"}`);
  lines.push(`段落标题：${value.sections.slice(0, 24).map((s) => s.text).join(" / ")}`);
  lines.push(`参考文献 ${value.references} 条；文中引文标记 ${value.inTextCitations} 处，覆盖 ${value.citedReferences} 条文献。未解析编号：${value.unresolvedCitationNumbers.join(", ") || "无"}；未引用文献：${value.uncitedReferenceNumbers.join(", ") || "无"}。`);
  lines.push("", "摘要（直接读取）：", d.abstract || "（未识别到 Abstract 标题）");
  return lines.join("\n");
}

function renderCitations(value) {
  const lines = [];
  lines.push(`${value.file.name}：参考文献 ${value.counts.referenceCount} 条，文中引文标记 ${value.counts.inTextMarkerCount} 处，已映射 ${value.counts.citedReferenceCount} 条；未解析编号：${value.counts.unresolvedCitationNumbers.join(", ") || "无"}。`);
  lines.push("", `文中引文（显示前 ${value.inTextCitations.length}/${value.counts.inTextMarkerCount} 处）：`);
  for (const c of value.inTextCitations) {
    const resolved = c.numbers.map((n) => {
      const r = c.resolvedReferences.find((x) => x.number === n);
      return r ? `${n} ${r.firstAuthor || ""}${r.year ? " (" + r.year + ")" : ""}` : `${n}（未解析）`;
    }).join("; ");
    lines.push(`- ${c.id} ${c.marker} [${c.section}] → ${resolved}\n  ${c.context}`);
  }
  lines.push("", `参考文献（显示前 ${value.references.length}/${value.counts.referenceCount} 条）：`);
  for (const r of value.references) lines.push(`- ${r.number}. ${ellipsis(r.raw, 500)}`);
  if (value.drop_path) lines.push(`完整引文映射（含全部上下文/文献）已保存：${value.drop_path}`);
  return lines.join("\n");
}

function renderSummary(value) {
  return `已用 ${value.provider}/${value.model} 生成中文摘要（${value.sentenceCount} 个可核查单元）：\n\n${value.summary}`;
}

function renderAudit(value) {
  const c = value.counts;
  const lines = [];
  lines.push(`证据镜核查完成：${value.file.name}`);
  lines.push(`${c.total} 条可核查主张 · ${c.direct} 条有直接证据 · ${c.needs} 条需核查 · ${c.unclear} 条暂时无法判断 · 引文 ${c.verifiedQuotes}/${c.allQuotes} 逐字命中原文`);
  lines.push(`模型：${value.provider}/${value.model} · ${(value.elapsedMs / 1000).toFixed(1)} s · summary=${value.summarySource}`);
  if (value.flagged.length) {
    lines.push("", "需读者核查：");
    for (const claim of value.flagged) {
      lines.push(`- ${claim.id.toUpperCase()} [${claim.badge}] ${claim.headline}\n  原句：${ellipsis(claim.quote, 240)}`);
    }
  } else {
    lines.push("", "模型未标出需核查项；这只是模型初筛，仍需人工核对关键句。");
  }
  lines.push("", `报告：${value.reportMarkdown}`);
  lines.push(`结构化结果：${value.reportJson}`);
  return lines.join("\n");
}

function renderRefCheck(value) {
  const c = value.counts || {};
  const lines = [];
  lines.push(`参考核验（ref-check）：${value.checked}/${value.totalReferences} 条${value.truncated ? "（已截断）" : ""}`);
  lines.push(`状态：${Object.entries(c).map(([k, v]) => `${k} ${v}`).join(" · ") || "无结果"}`);
  lines.push("这是参考文献元数据核验：OK ≠ 该文献支持正文中的具体主张。");
  lines.push("");
  lines.push(value.raw);
  if (value.stderr) lines.push("", `stderr: ${value.stderr}`);
  return lines.join("\n");
}

function renderClaimcite(value) {
  const s = value.summary || {};
  const lines = [`ClaimCite：通过 ${s.ok ?? 0} · 警告 ${s.warning ?? 0} · 错误 ${s.error ?? 0} · 未核查 ${s.unchecked ?? 0}`];
  lines.push("只证明文中引用的存在性、元数据或引号原文是否匹配；不判断转述是否忠实，也不替代人工。");
  for (const f of value.findings || []) {
    const bits = [f.status, `L${f.line ?? "?"}`, f.id, ...(f.codes || [])];
    if (f.retracted) bits.push("RETRACTED");
    if (f.title_match && f.title_match !== "not_stated") bits.push(`title:${f.title_match}`);
    if (f.year_match) bits.push(`year:${f.year_match}`);
    lines.push(bits.filter(Boolean).join(" · "));
  }
  return lines.join("\n");
}

export function buildEvidenceLensTools(ctx, rawConfig) {
  const cfg = resolveConfig(rawConfig);
  const lastSummaries = new Map();

  function getLlm() {
    const llm = typeof ctx.get === "function" ? ctx.get("llm") : undefined;
    if (!llm) throw new Error("当前 DSH 没有可用的 LLM 服务。请先在 DSH 中配置模型路由。");
    return llm;
  }

  async function generateSummary(record, args, exec, progressCb) {
    const llm = getLlm();
    const provider = args.provider || cfg.provider;
    const model = args.model || cfg.model;
    const sentenceCount = Number.isInteger(args.sentence_count) ? Math.min(12, Math.max(3, args.sentence_count)) : 6;
    const generated = await generateText(llm, {
      provider,
      model,
      system: SUMMARY_SYSTEM,
      userText: buildSummaryUser(record.doc, sentenceCount),
      maxTokens: cfg.summaryMaxTokens,
      signal: exec?.signal,
      onProgress: progressCb
    });
    const summary = generated.text.trim();
    lastSummaries.set(record.fileInfo.sha256, { summary, generated, provider, model, createdAt: new Date().toISOString() });
    return { summary, generated, provider, model };
  }

  const readDocument = {
    name: "evidence_lens_read_document",
    description: "直接读取原始 .docx、.pdf 或已给定的 .txt/.md 文本副本：提取题名、摘要、正文结构、参考文献数量、文中引文数量与未解析编号。适合在核查前先确认文件结构与摘要；返回摘要全文。",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: ".docx / .pdf / .txt / .md 的路径。推荐绝对路径；相对路径按当前会话工作目录解析。" }
      },
      required: ["file"]
    },
    output: { ...OUTPUT, render: textRenderer(renderDocument) },
    timeoutMs: 120000,
    async execute(args, exec) {
      const record = await ingestDocument(args.file, cwdOf(exec));
      return summarizeDocumentForTool(record);
    }
  };

  const extractCitations = {
    name: "evidence_lens_extract_citations",
    description: "直接从原始 .docx/.pdf/.txt/.md 读取参考文献表与文中数字引文（如 [1]、[4–7]），建立编号→文献→上下文句的映射；报告无法解析的引用和未被引用的文献。当前原型针对数字编号样式，作者–年份式检索请人工核对。",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "原始 .docx 或 .pdf 路径。" },
        citation_limit: { type: "integer", description: "返回多少条文内引文上下文，默认 8，最大 200。" },
        reference_limit: { type: "integer", description: "返回多少条参考文献原文，默认 8，最大 200。" },
        save_full_map: { type: "boolean", description: "若为 true，把全部引文/文献映射保存为 JSON 文件并返回路径。" }
      },
      required: ["file"]
    },
    output: { ...OUTPUT, render: textRenderer(renderCitations) },
    timeoutMs: 120000,
    async execute(args, exec) {
      const cwd = cwdOf(exec);
      const record = await ingestDocument(args.file, cwd);
      const doc = record.doc;
      const citationLimit = Math.min(200, Math.max(1, Number.isInteger(args.citation_limit) ? args.citation_limit : 8));
      const referenceLimit = Math.min(200, Math.max(1, Number.isInteger(args.reference_limit) ? args.reference_limit : 8));
      let dropPath = null;
      if (args.save_full_map === true) {
        const outDir = path.join(cwd, "evidence-lens-runs");
        await mkdir(outDir, { recursive: true });
        dropPath = path.join(outDir, `${record.fileInfo.sha256.slice(0, 12)}-citations.json`);
        await writeFile(dropPath, JSON.stringify({ file: record.fileInfo, citations: doc.citations, references: doc.references, citationSummary: doc.citationSummary }, null, 2), "utf8");
      }
      const refByNumber = new Map(doc.references.map((r) => [r.number, r]));
      return toPlainJson({
        ok: true,
        file: { name: record.fileInfo.name, format: record.fileInfo.format, sha256: record.fileInfo.sha256 },
        counts: doc.citationSummary,
        inTextCitations: doc.citations.slice(0, citationLimit).map((c) => ({
          id: c.id,
          marker: c.marker,
          numbers: c.numbers,
          section: c.section,
          context: c.context,
          resolvedReferences: c.numbers.map((n) => {
            const r = refByNumber.get(n);
            return r ? { number: n, firstAuthor: r.firstAuthor, year: r.year, doi: r.doi } : { number: n, firstAuthor: null, year: null, doi: null };
          })
        })),
        references: doc.references.slice(0, referenceLimit).map((r) => ({
          number: r.number, firstAuthor: r.firstAuthor, year: r.year, doi: r.doi, raw: r.raw
        })),
        drop_path: dropPath
      });
    }
  };

  const summarizeDocument = {
    name: "evidence_lens_summarize_document",
    description: "用已配置的 DSH 模型路由阅读原始 .docx/.pdf/.txt/.md 全文并生成一段中文 AI 摘要（约 6 个可核查句），供 Evidence Lens 随后核查。不会把原文写到报告之外。",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "原始 .docx 或 .pdf 路径。" },
        sentence_count: { type: "integer", description: "期望摘要句数，3–12，默认 6。" },
        provider: { type: "string", description: "可选：覆盖插件配置的 DSH LLM provider。" },
        model: { type: "string", description: "可选：覆盖插件配置的模型 ID。" }
      },
      required: ["file"]
    },
    output: { ...OUTPUT, render: textRenderer(renderSummary) },
    timeoutMs: 600000,
    async execute(args, exec) {
      const record = await ingestDocument(args.file, cwdOf(exec));
      const { summary, generated, provider, model } = await generateSummary(record, args, exec);
      return toPlainJson({
        ok: true,
        file: { name: record.fileInfo.name, sha256: record.fileInfo.sha256 },
        provider,
        model,
        usage: generated.usage,
        sentenceCount: splitSummary(summary).length,
        summary
      });
    }
  };

  const verifyReferences = {
    name: "evidence_lens_ref_check",
    description: "用内置的 ref-check 技能核验参考文献元数据：把每条 DOI 送 Crossref（arXiv DOI 转 arXiv/DataCite），把整条引文与官方标题/年份做模糊比对，输出 OK / REVIEW / MISMATCH / FAIL / ARXIV / NODOI。需要网络，逐条请求较慢；只发送参考文献条目，不发送全文。元数据存在或匹配不等于它支持正文主张。",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "先前由 evidence_lens_read_document 读过的原始 .docx / .pdf 路径。" },
        max_references: { type: "integer", description: "可选：最多核验前多少条（默认全部，最多300）。大批参考文献耗时长，可先核验子集。" }
      },
      required: ["file"]
    },
    output: { ...OUTPUT, render: textRenderer(renderRefCheck) },
    timeoutMs: 900000,
    async execute(args, exec) {
      const record = await ingestDocument(args.file, cwdOf(exec));
      const result = await runRefCheck(record, {
        maxReferences: Number.isInteger(args.max_references) ? args.max_references : undefined,
        python: cfg.python,
        signal: exec?.signal
      });
      return toPlainJson(result);
    }
  };

  const claimciteCheck = {
    name: "evidence_lens_claimcite_check",
    description: "用内置的 claimcite 0.11.1（MIT，确定性、无 LLM）核查 Markdown/纯文本/BibTeX/LaTeX 的引用：DOI/PMID/arXiv 是否存在、是否撤稿、标题/年份/作者是否对应、引号原文是否见于摘要或开放全文、悬空/未引用编号。不会使用 OpenAI；逐条网络查询可能慢。默认可关掉普通网页抓取与无标识标题搜索。它不检查转述、不判断文献是否支持主张。",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "要核查的 .md/.txt/.bib/.tex 路径（PDF/DOCX 先用 evidence_lens_read_document 或直接传纯文本草稿）。" },
        search_missing: { type: "boolean", description: "可选：没有 DOI/PMID 的条目是否按标题搜索 Crossref/PubMed（默认 false，较慢）。" }
      },
      required: ["file"]
    },
    output: { ...OUTPUT, render: textRenderer(renderClaimcite) },
    timeoutMs: 900000,
    async execute(args, exec) {
      const cwd = cwdOf(exec);
      const file = resolveFilePath(args.file, cwd);
      const ext = path.extname(file).toLowerCase();
      if (![".md", ".markdown", ".txt", ".bib", ".tex"].includes(ext)) {
        throw new Error("evidence_lens_claimcite_check 只接收 .md/.txt/.bib/.tex 纯文本草稿；PDF/DOCX 请先用 evidence_lens_read_document 提取正文。");
      }
      return toPlainJson(await runClaimcite(file, { searchMissing: args.search_missing === true, python: cfg.python, signal: exec?.signal }));
    }
  };

  const auditDocument = {
    name: "evidence_lens_audit_document",
    description: "对原始 .docx/.pdf/.txt/.md 执行完整的证据镜流程：直接读取原文件（含摘要、正文、参考文献与引文映射）；若未给 summary/summary_file，则先用配置的 DSH 模型生成中文摘要；再逐句核查证据充分性，校验模型返回的原文引文是否逐字存在，自动降级不可定位的支持性结论，并在会话工作区写出 JSON+Markdown 报告。",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "原始 .docx 或 .pdf 路径。" },
        summary: { type: "string", description: "可选：待核查的 AI 摘要原文。未提供且未提供 summary_file 时，自动用配置的模型生成。" },
        summary_file: { type: "string", description: "可选：包含待核查摘要的 .txt/.md 文件路径；与 summary 二选一。" },
        output_dir: { type: "string", description: "可选：报告输出目录，默认当前会话工作区下 evidence-lens-runs。" },
        provider: { type: "string", description: "可选：覆盖插件配置的 DSH LLM provider。" },
        model: { type: "string", description: "可选：覆盖插件配置的模型 ID。" }
      },
      required: ["file"]
    },
    output: { ...OUTPUT, render: textRenderer(renderAudit) },
    timeoutMs: 900000,
    async execute(args, exec) {
      const startMs = Date.now();
      const cwd = cwdOf(exec);
      const record = await ingestDocument(args.file, cwd);
      const doc = record.doc;
      let summary = typeof args.summary === "string" ? args.summary.trim() : "";
      let summarySource = "provided";
      let summaryGeneration = null;
      let provider = args.provider || cfg.provider;
      let model = args.model || cfg.model;
      if (!summary && args.summary_file) {
        summary = (await readFile(resolveFilePath(args.summary_file, cwd), "utf8")).trim();
        summarySource = `file:${path.basename(args.summary_file)}`;
      }
      if (!summary) {
        const cached = lastSummaries.get(record.fileInfo.sha256);
        if (cached) {
          summary = cached.summary;
          provider = cached.provider;
          model = cached.model;
          summarySource = "cached generated summary";
        } else {
          const generated = await generateSummary(record, args, exec);
          summary = generated.summary;
          provider = generated.provider;
          model = generated.model;
          summarySource = "generated by configured DSH model";
          summaryGeneration = generated.generated;
        }
      }
      if (summary.length > 24000) throw new Error("待核查摘要超过 24,000 字符，请缩短后重试。");
      const sentences = splitSummary(summary);
      if (sentences.length === 0) throw new Error("摘要里没有切分出可核查的句子。");
      if (sentences.length > 35) throw new Error(`摘要被切成 ${sentences.length} 个可核查单元，超过本原型单次 35 条上限，请分段。`);

      const llm = getLlm();
      const auditResult = await generateText(llm, {
        provider,
        model,
        system: AUDIT_SYSTEM,
        userText: buildAuditUser(doc.fullText, sentences),
        maxTokens: cfg.auditMaxTokens,
        signal: exec?.signal
      });
      let parsed;
      try {
        parsed = parseModelJson(auditResult.text);
      } catch (error) {
        if (error.code === "BAD_MODEL_JSON") {
          throw new Error(`${error.message} 模型输出节选：${error.raw}`);
        }
        throw error;
      }
      const audit = postProcessAudit(parsed, summary, doc.fullText);
      const counts = statusCounts(audit.claims);
      const elapsedMs = Date.now() - startMs;
      const usage = auditResult.usage || null;
      const createdAt = new Date().toISOString();
      const run = {
        provider,
        model,
        elapsedMs,
        usage,
        reasoningChars: auditResult.reasoningChars,
        promptVersion: PROMPT_VERSION,
        summarySource,
        summaryGeneration: summaryGeneration
          ? { provider: summaryGeneration.provider, model: summaryGeneration.model, usage: summaryGeneration.usage }
          : null
      };
      const outDir = path.resolve(cwd, args.output_dir || "evidence-lens-runs");
      await mkdir(outDir, { recursive: true });
      const safeStem = path.basename(record.fileInfo.name, path.extname(record.fileInfo.name)).replace(/[^\w\u4e00-\u9fff-]+/g, "_").slice(0, 48) || "manuscript";
      const base = `${createdAt.replace(/[:.]/g, "-")}-${safeStem}`;
      const reportJson = path.join(outDir, `${base}.evidence.json`);
      const reportMarkdown = path.join(outDir, `${base}.evidence.md`);
      const summaryTxt = path.join(outDir, `${base}.summary.txt`);
      const report = {
        schemaVersion: "evidence-lens-dsh/1.0",
        createdAt,
        file: record.fileInfo,
        document: {
          title: doc.title,
          format: doc.format,
          pageCount: doc.pageCount,
          paragraphCount: doc.paragraphs.length,
          charCount: doc.charCount,
          abstractFound: doc.abstractFound,
          abstract: doc.abstract,
          citationSummary: doc.citationSummary,
          references: doc.references,
          citations: doc.citations,
          sections: doc.sections
        },
        run,
        summary,
        result: audit,
        notes: [
          "原文件未修改；报告只针对给定材料，不是对论文真实性的终审。",
          "模型给出的引文已经浏览器外/Node 端逐字规范化匹配；supporting/partial/contradicted 若无验证引文会被自动降级为 uncertain。",
          "逐字命中仅证明引文存在，不证明语义支持充分；模型支持性判定仍需人工与金标评估。"
        ]
      };
      await writeFile(reportJson, JSON.stringify(report, (key, value) => (typeof value === "bigint" ? String(value) : value), 2), "utf8");
      const md = renderMarkdownReport({ fileInfo: record.fileInfo, docInfo: doc, summary, audit, run });
      await writeFile(reportMarkdown, md, "utf8");
      await writeFile(summaryTxt, summary + "\n", "utf8");
      return toPlainJson({
        ok: true,
        file: { name: record.fileInfo.name, format: record.fileInfo.format, sha256: record.fileInfo.sha256 },
        provider,
        model,
        elapsedMs,
        usage,
        summarySource,
        summary,
        counts,
        overall: audit.overall,
        flagged: audit.claims.filter((c) => c.status !== "supported").map((c) => ({
          id: c.id,
          status: c.status,
          badge: STATUS_META[c.status].badge,
          headline: c.headline,
          quote: c.quote,
          rewrite: c.rewrite
        })),
        claims: audit.claims.map((c) => ({
          id: c.id, index: c.index, status: c.status, headline: c.headline,
          quote: c.quote, verifiedQuotes: c.evidence.filter((e) => e.verified).length, totalQuotes: c.evidence.length
        })),
        reportJson,
        reportMarkdown,
        summaryTxt
      });
    }
  };

  return [readDocument, extractCitations, summarizeDocument, auditDocument, verifyReferences, claimciteCheck];
}
