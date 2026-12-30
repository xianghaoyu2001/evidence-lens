import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { parseDocx } from "./docx.mjs";
import { parsePdf } from "./pdf.mjs";
import { parsePlainText } from "./plaintext.mjs";

const cache = new Map();
const MAX_CACHE = 12;

function expandHome(value) {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(os.homedir(), value.slice(2));
  return value;
}

export function resolveFilePath(filePath, cwd = process.cwd()) {
  if (typeof filePath !== "string" || !filePath.trim()) throw new Error("请提供待核查文档的文件路径（PDF 或 DOCX）。");
  return path.resolve(cwd || process.cwd(), expandHome(filePath.trim()));
}

export function makeSnippet(text, max = 260) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
}

/**
 * Read the original PDF/DOCX directly. No intermediate user conversion.
 * @returns {Promise<{doc: object, fileInfo: object}>}
 */
export async function ingestDocument(filePath, cwd = process.cwd()) {
  const requested = resolveFilePath(filePath, cwd);
  let info;
  try {
    info = await stat(requested);
  } catch {
    throw new Error(`找不到文件：${requested}`);
  }
  if (!info.isFile()) throw new Error(`路径不是文件：${requested}`);
  const resolved = await realpath(requested).catch(() => requested);
  const ext = path.extname(resolved).toLowerCase();
  if (![".docx", ".pdf", ".txt", ".md"].includes(ext)) {
    throw new Error(`暂不支持 ${ext || "该类型"}。本工具直接读取 .docx、含文本层的 .pdf、以及 .txt/.md 纯文本。`);
  }
  const cacheKey = `${resolved}:${info.size}:${info.mtimeMs}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const buffer = await readFile(resolved);
  if (buffer.length > 80 * 1024 * 1024) throw new Error("文件超过 80 MB 的原型上限，请确认是否为单个手稿文件。");
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const doc = ext === ".docx"
    ? await parseDocx(buffer, path.basename(resolved))
    : ext === ".pdf"
      ? await parsePdf(buffer, path.basename(resolved))
      : parsePlainText(buffer, path.basename(resolved));
  const result = {
    doc,
    fileInfo: {
      path: resolved,
      name: path.basename(resolved),
      format: ext.slice(1),
      bytes: buffer.length,
      sha256,
      modifiedAt: new Date(info.mtimeMs).toISOString()
    }
  };
  cache.set(cacheKey, result);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  return result;
}

export function summarizeDocumentForTool(record) {
  const { doc, fileInfo } = record;
  return {
    ok: true,
    file: {
      name: fileInfo.name,
      format: fileInfo.format,
      bytes: fileInfo.bytes,
      sha256: fileInfo.sha256
    },
    document: {
      title: doc.title,
      abstractFound: doc.abstractFound,
      abstract: doc.abstract,
      abstractChars: doc.abstract.length,
      pageCount: doc.pageCount,
      paragraphCount: doc.paragraphs.length,
      fullTextChars: doc.charCount,
      reader: doc.sourceMeta?.reader
    },
    sections: doc.sections.slice(0, 80).map((s) => ({ text: s.text, type: s.type })),
    references: doc.citationSummary.referenceCount,
    inTextCitations: doc.citationSummary.inTextMarkerCount,
    citedReferences: doc.citationSummary.citedReferenceCount,
    unresolvedCitationNumbers: doc.citationSummary.unresolvedCitationNumbers,
    uncitedReferenceNumbers: doc.citationSummary.uncitedReferenceNumbers,
    note: "文档已直接解析到插件内存；原文件未改写、未上传到本工具服务器。后续 audit 将把原文发送给已配置的 DSH 模型路由。"
  };
}
