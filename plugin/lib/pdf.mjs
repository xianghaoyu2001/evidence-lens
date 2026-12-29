/**
 * Direct PDF reader using pdfjs-dist's PDF text layer.
 *
 * The original PDF stays untouched. No screenshot OCR or external converter is
 * involved. Text PDFs work best; scanned/image-only PDFs throw a clear error.
 * Superscript numeric citations are detected from smaller raised text items
 * and serialized as [n], so the citation mapper can resolve them.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { normalizeDocumentStructure } from "./structure.mjs";

const require = createRequire(import.meta.url);
let pdfjsPromise;

async function loadPdfjs() {
  if (!pdfjsPromise) {
    // The package exposes ESM from this path. Resolve through Node so the
    // plugin works regardless of where it is linked on disk.
    const entry = require.resolve("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjsPromise = import(pathToFileURL(entry).href);
  }
  return pdfjsPromise;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function lineFromItems(items) {
  const nonEmpty = items.filter((item) => item.str && item.str.trim());
  if (!nonEmpty.length) return null;
  const heights = nonEmpty.map((item) => item.height || 10);
  const baseHeight = median(heights);
  // Weight y by text length so a tiny superscript cannot move the baseline.
  const weightedY = [];
  for (const item of nonEmpty) {
    const n = Math.max(1, item.str.trim().length);
    for (let i = 0; i < Math.min(n, 4); i += 1) weightedY.push(item.transform?.[5] || 0);
  }
  const baseY = median(weightedY);
  const sorted = [...nonEmpty].sort((a, b) => (a.transform?.[4] || 0) - (b.transform?.[4] || 0));

  const tokens = [];
  for (const item of sorted) {
    const y = item.transform?.[5] || 0;
    const h = item.height || baseHeight;
    const isSup = h < baseHeight * 0.76 && y > baseY + 0.5;
    const text = item.str;
    const last = tokens[tokens.length - 1];
    if (last && last.sup === isSup) last.text += text;
    else tokens.push({ text, sup: isSup });
  }

  let text = "";
  for (const token of tokens) {
    if (token.sup && /^\s*\d+(?:\s*[–—\-−,，]\s*\d+)*\s*$/.test(token.text)) {
      text += "[" + token.text.trim() + "]";
    } else {
      text += token.text;
    }
  }
  text = text.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
  if (!text) return null;
  return { text, height: baseHeight, y: baseY, minY: Math.min(...nonEmpty.map((i) => i.transform?.[5] || 0)) };
}

/**
 * @param {Buffer|Uint8Array} buffer Original PDF bytes.
 * @param {string} fileName Original file name.
 */
export async function parsePdf(buffer, fileName) {
  const pdfjs = await loadPdfjs();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0
  });
  let pdf;
  try {
    pdf = await loadingTask.promise;
  } catch (error) {
    throw new Error("PDF 无法读取：" + (error?.message || "文件损坏或被加密") + "。");
  }

  const pageCount = pdf.numPages;
  const pages = [];
  let textItemCount = 0;

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent({ disableCombineTextItems: true });
    const rawItems = content.items
      .filter((item) => typeof item.str === "string" && item.transform)
      .map((item) => ({
        str: item.str,
        height: item.height || 0,
        transform: item.transform,
        fontName: item.fontName,
        hasEOL: item.hasEOL
      }));
    textItemCount += rawItems.filter((i) => i.str.trim()).length;

    const sorted = [...rawItems].sort(
      (a, b) => (b.transform[5] || 0) - (a.transform[5] || 0) || (a.transform[4] || 0) - (b.transform[4] || 0)
    );
    const clusters = [];
    for (const item of sorted) {
      if (!item.str || !item.str.trim()) continue;
      const y = item.transform[5] || 0;
      let cluster = clusters.find((line) => Math.abs(line.y - y) <= 5.5);
      if (!cluster) {
        cluster = { y, items: [] };
        clusters.push(cluster);
      }
      cluster.items.push(item);
    }
    clusters.sort((a, b) => b.y - a.y);
    const lines = clusters.map((cluster) => lineFromItems(cluster.items)).filter(Boolean);
    pages.push({ pageNumber, lines });
    page.cleanup?.();
  }
  await pdf.destroy?.();

  if (textItemCount < 20) {
    throw new Error("这个 PDF 几乎没有可读取的文字层（可能是扫描件）。当前工具只直接读取文本型 PDF，不把 OCR 猜出的内容当作原文证据。");
  }

  // Remove repeated running headers/footers and isolated page numbers.
  const frequency = new Map();
  for (const page of pages) {
    for (const line of new Set(page.lines.map((x) => x.text))) {
      frequency.set(line, (frequency.get(line) || 0) + 1);
    }
  }
  const repeatedThreshold = Math.max(2, Math.ceil(pageCount * 0.45));
  const cleanPages = pages.map((page) => ({
    ...page,
    lines: page.lines.filter((line) => {
      const text = line.text.trim();
      if (/^\d{1,3}$/.test(text) || /^page\s+\d+(?:\s+of\s+\d+)?$/i.test(text)) return false;
      if (text.length < 220 && (frequency.get(text) || 0) >= repeatedThreshold) return false;
      return true;
    })
  }));

  const allLines = cleanPages.flatMap((p) => p.lines.map((line) => ({ ...line, page: p.pageNumber })));
  const bodyHeight = median(allLines.map((line) => line.height).filter((h) => h > 0));
  const rawParagraphs = allLines.map((line) => {
    const looksLikeHeading =
      line.text.length <= 160 &&
      !/[.!?。！？]\s*$/.test(line.text) &&
      (line.height >= bodyHeight * 1.1 || /^(abstract|introduction|results|discussion|methods|references|acknowledgements)$/i.test(line.text.trim()));
    return {
      text: line.text,
      isHeading: looksLikeHeading,
      headingLevel: looksLikeHeading ? 2 : 0,
      style: "",
      page: line.page,
      noHeadingHeuristic: true
    };
  });

  const abstractAt = rawParagraphs.findIndex((p) => /^abstract\b/i.test(p.text.trim()));
  let titleOverride = "";
  if (abstractAt > 0) {
    const titleLines = rawParagraphs
      .slice(0, abstractAt)
      .map((p) => p.text.trim())
      .filter((t) => !/^(article|authors?:|affiliations?:|correspondence:)/i.test(t));
    titleOverride = titleLines.join(" ").replace(/\s+/g, " ").trim();
    if (titleOverride.length > 500) titleOverride = "";
  }

  return normalizeDocumentStructure({
    format: "pdf",
    fileName,
    titleOverride,
    rawParagraphs,
    pageCount,
    sourceMeta: {
      reader: "Direct PDF text layer via pdfjs-dist",
      textItemCount,
      note: "Original PDF bytes preserved; layout reconstructed from text-layer positions. Superscript numeric citations are serialized as [n]."
    }
  });
}
