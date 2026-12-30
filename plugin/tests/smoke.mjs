import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { buildEvidenceLensTools } from "../index.js";
import { bundledSkillRegistrations } from "../lib/skills.mjs";
import { parseDocx } from "../lib/docx.mjs";
import { postProcessAudit, splitSummary, statusCounts } from "../lib/audit.mjs";

function xmlEscape(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function run(text, opts = {}) {
  const rpr = opts.sup ? '<w:rPr><w:b w:val="0"/><w:vertAlign w:val="superscript"/></w:rPr>' : opts.bold ? '<w:rPr><w:b/></w:rPr>' : "";
  return `<w:r>${rpr}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
}
function paragraph(runs, opts = {}) {
  return `<w:p>${opts.style ? `<w:pPr><w:pStyle w:val="${opts.style}"/></w:pPr>` : ""}${runs.join("")}</w:p>`;
}

async function makeDocx(filePath) {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${paragraph([run("ARTICLE")])}
${paragraph([run("Synthetic Sleep Trial for Direct Evidence Lens Reader", { bold: true })])}
${paragraph([run("Abstract", { bold: true })], { style: "Heading1" })}
${paragraph([run("This randomized trial included 120 adults. Sleep improved more with the walking program than with usual care.")])}
${paragraph([run("Introduction", { bold: true })], { style: "Heading1" })}
${paragraph([run("Prior work on sleep and walking is mixed"), run("1", { sup: true }), run(".")])}
${paragraph([run("Results", { bold: true })], { style: "Heading1" })}
${paragraph([run("The walking program improved sleep by 2 points"), run("2", { sup: true }), run(".")])}
${paragraph([run("References", { bold: true })], { style: "Heading1" })}
${paragraph([run("1. Alpha, A. Prior work on sleep. Demo Journal. 2020.")])}
${paragraph([run("2. Beta, B. Walking and sleep. Demo Journal. 2021.")])}
${paragraph([run("Acknowledgements", { bold: true })], { style: "Heading1" })}
${paragraph([run("Thanks to nobody; this is a synthetic fixture.")])}
</w:body></w:document>`;
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file("word/document.xml", xml);
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  await writeFile(filePath, bytes);
  return bytes;
}

const tmp = await mkdtemp(path.join(os.tmpdir(), "evidence-lens-plugin-test-"));
try {
  const bundledSkills = bundledSkillRegistrations();
  assert.deepEqual(bundledSkills.map((s) => s.name), ["ref-check", "chi-review"]);
  assert.match(bundledSkills[0].content, /Crossref/);
  assert.match(bundledSkills[1].content, /CHI 审稿全流程/);
  assert.ok(bundledSkills[0].resourceBase.path.endsWith("ref-check\\") || bundledSkills[0].resourceBase.path.endsWith("ref-check/"));
  console.log("  ✓ bundled DSH skills: ref-check + chi-review registered resources resolve");

  const docx = path.join(tmp, "synthetic.docx");
  const bytes = await makeDocx(docx);
  const parsed = await parseDocx(bytes, "synthetic.docx");
  assert.equal(parsed.title, "Synthetic Sleep Trial for Direct Evidence Lens Reader");
  assert.match(parsed.abstract, /randomized trial included 120 adults/);
  assert.equal(parsed.references.length, 2);
  assert.equal(parsed.citationSummary.inTextMarkerCount, 2);
  assert.deepEqual(parsed.citationSummary.unresolvedCitationNumbers, []);
  assert.equal(parsed.citations[0].numbers[0], 1);
  assert.match(parsed.citations[0].context, /Prior work on sleep/);
  console.log("  ✓ DOCX direct read: title, abstract, superscript citations → references");

  const summary = "本研究纳入了120名成人。步行项目比常规护理更能改善睡眠。";
  assert.equal(splitSummary(summary).length, 2);
  const raw = {
    overall: "测试",
    claims: [
      {
        index: 1, status: "SUPPORTED", headline: "样本数一致", explanation: "原文说 120 adults。",
        atoms: [{ label: "样本", value: "120 名成人", state: "ok" }],
        evidence: [{ location: "Abstract", quote: "This randomized trial included 120 adults." }], rewrite: "可保留。"
      },
      {
        index: 2, status: "SUPPORTED", headline: "编造的引文", explanation: "此处故意给不存在的原文。",
        atoms: [{ label: "结果", value: "步行改善睡眠", state: "ok" }],
        evidence: [{ location: "Results", quote: "Walking reduced mortality by half in all older adults." }], rewrite: "可保留。"
      }
    ]
  };
  const audit = postProcessAudit(raw, summary, parsed.fullText);
  assert.equal(audit.claims[0].status, "supported");
  assert.equal(audit.claims[1].status, "uncertain");
  assert.equal(audit.claims[1].was_downgraded, true);
  assert.match(audit.claims[1].warning, /自动校验未通过/);
  assert.equal(statusCounts(audit.claims).verifiedQuotes, 1);
  console.log("  ✓ quote verification: real quote kept, fabricated quote downgraded to uncertain");

  let call = 0;
  const fakeLlm = {
    async *stream(options) {
      call += 1;
      assert.equal(options.provider, "fake-provider");
      assert.equal(options.model, "fake-model");
      assert.equal(options.maxTokens, 999);
      assert.ok(Array.isArray(options.messages));
      if (call === 1) {
        for (const part of ["本研究纳入120名成人。", "步行项目比常规护理更能改善睡眠。"]) {
          yield { type: "text-delta", index: 0, text: part };
        }
        yield { type: "usage", usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } };
        yield { type: "finish", reason: { kind: "stop" } };
      } else {
        const content = JSON.stringify({
          overall: "两条测试。",
          claims: [
            { index: 1, status: "SUPPORTED", headline: "样本一致", explanation: "原文为 120 adults。", atoms: [{ label: "样本", value: "120 名成人", state: "ok" }], evidence: [{ location: "Abstract", quote: "This randomized trial included 120 adults." }], rewrite: "可保留。" },
            { index: 2, status: "SUPPORTED", headline: "引文校验", explanation: "给出不存在的结果引文。", atoms: [{ label: "结果", value: "睡眠改善", state: "ok" }], evidence: [{ location: "Results", quote: "Walking reduced mortality by half in all older adults." }], rewrite: "应改写。" }
          ]
        });
        yield { type: "text-delta", index: 0, text: content };
        yield { type: "usage", usage: { inputTokens: 20, outputTokens: 30, totalTokens: 50 } };
        yield { type: "finish", reason: { kind: "stop" } };
      }
    }
  };
  const tools = buildEvidenceLensTools({ get: (name) => (name === "llm" ? fakeLlm : undefined) }, {
    provider: "fake-provider", model: "fake-model", summaryMaxTokens: 999, auditMaxTokens: 999
  });
  assert.deepEqual(tools.map((t) => t.name), [
    "evidence_lens_read_document", "evidence_lens_extract_citations",
    "evidence_lens_summarize_document", "evidence_lens_audit_document", "evidence_lens_ref_check", "evidence_lens_claimcite_check"
  ]);
  const exec = { agent: { session: { header: { cwd: tmp } } } };
  const summaryResult = await tools[2].execute({ file: "synthetic.docx" }, exec);
  assert.equal(summaryResult.sentenceCount, 2);
  assert.match(summaryResult.summary, /120名成人/);
  const auditResult = await tools[3].execute({ file: "synthetic.docx", summary, output_dir: "out" }, exec);
  assert.equal(auditResult.counts.total, 2);
  assert.equal(auditResult.counts.direct, 1);
  assert.equal(auditResult.counts.unclear, 1);
  assert.match(auditResult.flagged[0].headline, /缺少可定位的原文依据/);
  const md = await readFile(auditResult.reportMarkdown, "utf8");
  assert.match(md, /证据镜核查报告/);
  assert.match(md, /自动校验未通过|模型结论缺少可定位/);
  const json = JSON.parse(await readFile(auditResult.reportJson, "utf8"));
  assert.equal(json.document.citationSummary.referenceCount, 2);
  assert.equal(json.document.citations.length, 2);
  console.log("  ✓ tool pipeline: generated summary, validated audit, JSON + Markdown reports");
  console.log("\nAll plugin smoke checks passed.");
} finally {
  await rm(tmp, { recursive: true, force: true });
}
