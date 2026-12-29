/**
 * Direct OOXML reader for Evidence Lens.
 *
 * Reads word/document.xml from the original .docx ZIP. It does not call
 * LibreOffice/antiword/Pandoc and never rewrites the source file. Research
 * citations stored as Word superscript runs are kept as [n] in the canonical
 * text so the downstream model can see them and the citation extractor can map
 * them back to the reference list.
 */
import JSZip from "jszip";
import { normalizeDocumentStructure } from "./structure.mjs";

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'"
};

export function decodeXml(value) {
  return String(value ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function collectRunText(runXml) {
  // Preserve order of w:t, tabs and breaks inside a run.
  const parts = [];
  const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g;
  let match;
  while ((match = tokenRe.exec(runXml)) !== null) {
    if (match[0].startsWith("<w:t")) parts.push(decodeXml(match[1]));
    else if (match[0].startsWith("<w:tab")) parts.push("\t");
    else parts.push("\n");
  }
  return parts.join("");
}

function parseRun(runXml) {
  const rPrMatch = runXml.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/);
  const rPr = rPrMatch ? rPrMatch[1] : "";
  const va = rPr.match(/<w:vertAlign\b[^>]*w:val="([^"]+)"/);
  return {
    text: collectRunText(runXml),
    superscript: Boolean(va && va[1] === "superscript"),
    subscript: Boolean(va && va[1] === "subscript"),
    bold: /<w:b\b(?![^>]*w:val="(?:0|false)")/.test(rPr),
    italic: /<w:i\b(?![^>]*w:val="(?:0|false)")/.test(rPr)
  };
}

function parseParagraph(pXml) {
  const paragraphOpen = pXml.match(/^<w:p\b[^>]*>/)?.[0] || "";
  const style = paragraphOpen.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/)?.[1] || "";
  const runs = [];
  const runRe = /<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g;
  let match;
  while ((match = runRe.exec(pXml)) !== null) {
    const run = parseRun(match[1]);
    if (run.text) runs.push(run);
  }

  let text = "";
  let citationRunCount = 0;
  for (const run of runs) {
    const value = run.text;
    if (run.superscript && /^\s*\d+(?:\s*[–—\-–,，]\s*\d+)*\s*$/.test(value)) {
      text += "[" + value.trim() + "]";
      run.citationRunCount += 1;
      citationRunCount += 1;
    } else {
      text += value;
    }
  }
  text = text.replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").trim();
  const meaningful = runs.filter((r) => r.text.trim());
  const boldRatio =
    meaningful.length > 0 ? meaningful.filter((r) => r.bold).length / meaningful.length : 0;
  return {
    text,
    style,
    boldRatio,
    citationRunCount,
    // Kept for structure heuristics / future diagnostics; not returned by default.
    runs
  };
}

/**
 * @param {Buffer|Uint8Array} buffer Original DOCX bytes.
 * @param {string} fileName Original file name.
 */
export async function parseDocx(buffer, fileName) {
  const zip = await JSZip.loadAsync(buffer);
  const documentEntry = zip.file("word/document.xml");
  if (!documentEntry) {
    throw new Error("这个 Word 文件里找不到 word/document.xml，无法按 DOCX 直接读取。");
  }
  const xml = await documentEntry.async("string");
  const rawParagraphs = [];
  const pRe = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  let match;
  while ((match = pRe.exec(xml)) !== null) {
    const paragraph = parseParagraph(match[0]);
    if (paragraph.text.trim()) rawParagraphs.push(paragraph);
  }

  const doc = normalizeDocumentStructure({
    format: "docx",
    fileName,
    rawParagraphs,
    sourceMeta: {
      reader: "Direct OOXML (word/document.xml) via JSZip",
      note: "Original .docx bytes preserved; superscript numeric citation runs are displayed as [n] in canonical text."
    }
  });
  return doc;
}
