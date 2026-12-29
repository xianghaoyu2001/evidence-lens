/**
 * Shared structure layer for DOCX and PDF evidence-lens readers.
 * Finds the title, abstract, headings, reference list, in-text numeric
 * citations and the mapping between citations and references.
 */
import crypto from "node:crypto";

const MAJOR_HEADINGS = new Map([
  ["abstract", "abstract"],
  ["summary", "abstract"],
  ["摘要", "abstract"],
  ["introduction", "introduction"],
  ["引言", "introduction"],
  ["前言", "introduction"],
  ["results", "results"],
  ["结果", "results"],
  ["discussion", "discussion"],
  ["讨论", "discussion"],
  ["methods", "methods"],
  ["materials and methods", "methods"],
  ["methods and materials", "methods"],
  ["online methods", "methods"],
  ["方法", "methods"],
  ["材料与方法", "methods"],
  ["references", "references"],
  ["reference list", "references"],
  ["bibliography", "references"],
  ["literature cited", "references"],
  ["参考文献", "references"],
  ["acknowledgements", "backmatter"],
  ["acknowledgments", "backmatter"],
  ["acknowledgement", "backmatter"],
  ["author contributions", "backmatter"],
  ["competing interests", "backmatter"],
  ["conflict of interest", "backmatter"],
  ["conflicts of interest", "backmatter"],
  ["data availability", "backmatter"],
  ["code availability", "backmatter"],
  ["tables", "backmatter"],
  ["figures", "backmatter"],
  ["figure legends", "backmatter"],
  ["supplementary information", "backmatter"],
  ["appendix", "backmatter"],
  ["致谢", "backmatter"],
  ["作者贡献", "backmatter"],
  ["利益冲突", "backmatter"],
  ["数据可用性", "backmatter"],
  ["代码可用性", "backmatter"],
  ["参考文献", "references"]
]);

function cleanInline(text) {
  return String(text ?? "")
    .replace(/\u00ad/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

function canonicalHeading(text) {
  const cleaned = cleanInline(text)
    .replace(/^[#\s]+/, "")
    .replace(/[\s.:：]+$/, "")
    .toLowerCase();
  return MAJOR_HEADINGS.get(cleaned) || null;
}

function isHeadingLike(paragraph) {
  const text = cleanInline(paragraph.text);
  if (!text) return false;
  const heading = canonicalHeading(text);
  if (heading) return { isHeading: true, headingType: heading, level: heading === "backmatter" ? 1 : 1 };
  if (paragraph.isHeading) return { isHeading: true, headingType: "section", level: paragraph.headingLevel || 2 };
  if (paragraph.style && /^(Heading|Title|Subtitle)/i.test(paragraph.style)) {
    return { isHeading: true, headingType: "section", level: /Heading2|Subtitle/i.test(paragraph.style) ? 2 : 1 };
  }
  // Manually formatted DOCX headings usually have bold runs and no sentence punctuation.
  if (
    !paragraph.noHeadingHeuristic &&
    paragraph.boldRatio !== undefined &&
    paragraph.boldRatio >= 0.65 &&
    text.length <= 150 &&
    !/[.!?。！？]$/.test(text) &&
    (text.match(/[A-Za-z\u4e00-\u9fff]+/g) || []).length <= 20
  ) {
    return { isHeading: true, headingType: "section", level: 2 };
  }
  return { isHeading: false, headingType: null, level: 0 };
}

function expandCitationNumbers(raw) {
  const numbers = [];
  const pieces = String(raw).split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean);
  for (const piece of pieces) {
    const range = piece.match(/^(\d+)\s*[–—\-−]\s*(\d+)$/);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (Number.isSafeInteger(from) && Number.isSafeInteger(to) && from <= to && to - from <= 80) {
        for (let n = from; n <= to; n += 1) numbers.push(n);
        continue;
      }
    }
    for (const part of piece.split(/\s+/)) {
      if (/^\d+$/.test(part)) numbers.push(Number(part));
    }
  }
  return [...new Set(numbers)];
}

function sentenceWindow(text, index, length) {
  const before = text.slice(0, index);
  const after = text.slice(index + length);
  const leftBreak = Math.max(
    before.lastIndexOf(". "),
    before.lastIndexOf("。"),
    before.lastIndexOf("? "),
    before.lastIndexOf("？"),
    before.lastIndexOf("! "),
    before.lastIndexOf("！"),
    before.lastIndexOf("\n")
  );
  let rightCandidates = [after.indexOf(". "), after.indexOf("。"), after.indexOf("? "), after.indexOf("？"), after.indexOf("! "), after.indexOf("！"), after.indexOf("\n")].filter((x) => x >= 0);
  rightCandidates.sort((a, b) => a - b);
  const rightRel = rightCandidates.length ? rightCandidates[0] + 1 : Math.min(after.length, 320);
  let context = (before.slice(leftBreak + 1) + text.slice(index, index + length) + after.slice(0, rightRel)).trim();
  context = context.replace(/^[)\]]+/, "").replace(/\s+/g, " ").trim();
  if (context.length > 500) context = context.slice(Math.max(0, context.indexOf(text.slice(index, index + length)) - 220), context.indexOf(text.slice(index, index + length)) + 280);
  return context.trim();
}

function refMeta(entry, number) {
  const raw = cleanInline(entry);
  const doiMatch = raw.match(/\b(10\.\d{4,9}\/[^\s,;]+)/i);
  let doi = doiMatch ? doiMatch[1].replace(/[.)]+$/, "") : null;
  if (doi) doi = doi.replace(/[}>]+$/, "");
  const yearMatch = raw.match(/\((?:19|20)\d{2}[a-z]?\)|\b(?:19|20)\d{2}\b/);
  const year = yearMatch ? (yearMatch[0].match(/(?:19|20)\d{2}/) || [null])[0] : null;
  const body = raw.replace(/^\s*(?:\[\d+\]|\d+[.)])\s*/, "");
  const firstSentence = body.split(/\.\s/)[0];
  const firstAuthor = firstSentence ? `${firstSentence}.`.slice(0, 80) : null;
  return { number, raw, doi, year, firstAuthor };
}

function extractReferenceList(paragraphs, startIndex, endIndex) {
  const refs = [];
  let current = null;
  for (let i = startIndex + 1; i < endIndex; i += 1) {
    const paragraph = paragraphs[i];
    if (paragraph.isHeading) continue;
    const text = cleanInline(paragraph.text);
    if (!text) continue;
    const numMatch = text.match(/^\s*(?:\[(\d+)\]|(\d+)[.)])\s+(.+)$/);
    if (numMatch) {
      if (current) refs.push(current);
      current = { number: Number(numMatch[1] || numMatch[2]), raw: numMatch[3].trim(), paragraphIndex: paragraph.index };
    } else if (current) {
      current.raw += " " + text;
    } else {
      // Author-year or unnumbered styles: one paragraph per reference.
      current = { number: null, raw: text, paragraphIndex: paragraph.index };
      refs.push(current);
      current = null;
    }
  }
  if (current) refs.push(current);
  return refs.map((ref, idx) => ({ ...refMeta(ref.raw, ref.number ?? idx + 1), paragraphIndex: ref.paragraphIndex }));
}

/**
 * @param {object} input
 * @param {"docx"|"pdf"} input.format
 * @param {string} input.fileName
 * @param {Array<{text:string,style?:string,boldRatio?:number,isHeading?:boolean}>} input.rawParagraphs
 * @param {number} [input.pageCount]
 * @param {object} [input.sourceMeta]
 */
export function normalizeDocumentStructure(input) {
  const { format, fileName, rawParagraphs = [], pageCount = null, sourceMeta = {} } = input;
  const paragraphs = [];
  for (const raw of rawParagraphs) {
    const text = cleanInline(raw.text);
    if (!text) continue;
    paragraphs.push({
      index: paragraphs.length,
      text,
      style: raw.style || "",
      boldRatio: raw.boldRatio,
      noHeadingHeuristic: Boolean(raw.noHeadingHeuristic),
      page: raw.page ?? null,
      ...isHeadingLike(raw)
    });
  }

  // Assign the nearest heading to each paragraph.
  let currentHeading = "front matter";
  for (const p of paragraphs) {
    if (p.isHeading) currentHeading = p.text.replace(/^#+\s*/, "");
    p.section = currentHeading;
  }
  let charCursor = 0;
  for (const p of paragraphs) {
    p.charStart = charCursor;
    charCursor += p.text.length + 2;
  }

  const headingRows = paragraphs.filter((p) => p.isHeading);
  const abstractHead = paragraphs.find((p) => p.headingType === "abstract");
  let abstract = "";
  if (abstractHead) {
    const pieces = [];
    for (let i = abstractHead.index + 1; i < paragraphs.length; i += 1) {
      if (paragraphs[i].isHeading) break;
      pieces.push(paragraphs[i].text);
    }
    abstract = pieces.join(format === "docx" ? "\n\n" : " ").trim();
  }
  if (!abstract) {
    // Some layouts put "Abstract" and the text in one paragraph.
    const inline = paragraphs.find((p) => /^abstract\b[.:：\s-]/i.test(p.text) || /^摘要[：:\s]/.test(p.text));
    if (inline) abstract = inline.text.replace(/^abstract\b[.:：\s-]*/i, "").replace(/^摘要[：:\s]*/, "").trim();
  }

  const refsHead = paragraphs.find((p) => p.headingType === "references");
  let refsEnd = paragraphs.length;
  if (refsHead) {
    for (let i = refsHead.index + 1; i < paragraphs.length; i += 1) {
      if (paragraphs[i].headingType === "backmatter" || paragraphs[i].isHeading) {
        refsEnd = i;
        break;
      }
    }
  }
  const references = refsHead ? extractReferenceList(paragraphs, refsHead.index, refsEnd) : [];
  const referenceNumbers = new Set(references.map((r) => r.number).filter((n) => n !== null));

  // Numeric citation markers from superscript runs or bracketed references.
  const citations = [];
  const markerRe = /\[(\d+(?:\s*[–—\-−,，、]\s*\d+)*)\]/g;
  for (const p of paragraphs) {
    if (refsHead && p.index > refsHead.index) continue;
    markerRe.lastIndex = 0;
    let m;
    while ((m = markerRe.exec(p.text)) !== null) {
      const numbers = expandCitationNumbers(m[1]);
      if (numbers.length === 0) continue;
      citations.push({
        id: `cit_${String(citations.length + 1).padStart(4, "0")}`,
        marker: m[0],
        raw: m[1],
        numbers,
        paragraphIndex: p.index,
        section: p.section,
        context: sentenceWindow(p.text, m.index, m[0].length),
        charOffset: p.charStart + m.index
      });
    }
  }

  const citedNumbers = new Set(citations.flatMap((c) => c.numbers));
  const unresolvedCitationNumbers = [...citedNumbers].filter((n) => !referenceNumbers.has(n)).sort((a, b) => a - b);
  const uncitedReferenceNumbers = [...referenceNumbers].filter((n) => !citedNumbers.has(n)).sort((a, b) => a - b);

  const frontMatter = paragraphs.slice(0, abstractHead ? abstractHead.index : Math.min(paragraphs.length, 8));
  const titleCandidate = frontMatter
    .filter((p) => !/^(article|authors?:|affiliations?:|correspondence:)/i.test(p.text))
    .filter((p) => p.text.replace(/[^A-Za-z\u4e00-\u9fff]/g, "").length >= 10)
    .sort((a, b) => b.text.length - a.text.length)[0];
  const title = titleCandidate ? titleCandidate.text : fileName.replace(/\.[^.]+$/, "");

  // Keep the whole readable document available to the model, including
  // references and figure captions. Nothing from the original is truncated.
  const paragraphSeparator = format === "pdf" ? "\n" : "\n\n";
  const fullText = paragraphs.map((p) => p.text).join(paragraphSeparator);
  let textHash = "";
  for (const p of paragraphs) textHash += `${p.index}|${p.isHeading ? "H" : "P"}|${p.text}\n`;

  return {
    format,
    fileName,
    title: input.titleOverride || title,
    abstract,
    paragraphs: paragraphs.map(({ text, index, section, isHeading, headingType, level, page }) => ({
      index,
      text,
      section,
      isHeading: Boolean(isHeading),
      headingType: headingType || null,
      level: level || 0,
      page: page ?? null
    })),
    sections: headingRows.map((p) => ({ text: p.text, type: p.headingType, level: p.level, paragraphIndex: p.index })),
    references,
    citations,
    citationSummary: {
      inTextMarkerCount: citations.length,
      citedReferenceCount: citedNumbers.size,
      referenceCount: references.length,
      unresolvedCitationNumbers,
      uncitedReferenceNumbers
    },
    referenceSection: refsHead ? { startParagraph: refsHead.index, endParagraph: refsEnd } : null,
    abstractFound: Boolean(abstract),
    pageCount,
    fullText,
    charCount: fullText.length,
    canonicalTextHash: crypto.createHash("sha256").update(textHash, "utf8").digest("hex"),
    sourceMeta
  };
}

export { canonicalHeading, expandCitationNumbers };
