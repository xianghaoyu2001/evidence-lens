import { normalizeDocumentStructure } from "./structure.mjs";

/** Parse a plain UTF-8 text/markdown draft that was supplied directly in the agent workspace. */
export function parsePlainText(buffer, fileName) {
  let text = buffer.toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (text.includes("\u0000")) throw new Error("文本文件包含二进制空字节，拒绝按纯文本解析。");
  const lines = text.split("\n");
  // Markdown ATX headings are explicit; plain headings like "Abstract" and "References" are recognized by canonicalHeading().
  const rawParagraphs = lines.map((line) => {
    const markdown = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (markdown) return { text: markdown[1], isHeading: true, headingLevel: 1 };
    return { text: line.trim(), style: "", noHeadingHeuristic: true };
  }).filter((p) => p.text);
  return normalizeDocumentStructure({
    format: "txt",
    fileName,
    rawParagraphs,
    pageCount: null,
    sourceMeta: { reader: "Plain UTF-8 text read directly from the submitted text file" }
  });
}
