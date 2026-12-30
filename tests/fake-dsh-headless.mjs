// Test double for the embedded @deepseek-ai/dsh headless runner. It emits the
// same NDJSON events used by the real kernel and writes a real Evidence Lens
// report shape. Set EVIDENCE_LENS_DSH_BIN to this file in isolated tests only.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { postProcessAudit, statusCounts } from "../plugin/lib/audit.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const sidIndex = args.indexOf("--session-id");
const sessionId = sidIndex >= 0 ? args[sidIndex + 1] : `session-fake-${Date.now()}`;
const prompt = args.at(-1) || "";
const cwd = process.cwd();
const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const status = (phase, extra = {}) => emit({ type: "status", phase, ...extra });

emit({ type: "session", sessionId, cwd });
status("turn_start", { turn: sidIndex >= 0 ? 2 : 1 });

if (prompt.includes("请务必调用 evidence_lens_audit_document")) {
  status("step_start", { turn: 1, step: 1 });
  emit({ type: "tool_call", callId: "fake-read", tool: "evidence_lens_read_document", input: { file: path.join(cwd, "source.txt") } });
  emit({ type: "tool_result", callId: "fake-read", status: "completed", result: "已直接读取 source.txt。" });
  emit({ type: "tool_call", callId: "fake-audit", tool: "evidence_lens_audit_document", input: { file: path.join(cwd, "source.txt"), summary_file: path.join(cwd, "summary.txt"), output_dir: path.join(cwd, "report") } });
  const demo = JSON.parse(await readFile(path.join(here, "..", "studio-demo.json"), "utf8"));
  const result = postProcessAudit(demo.DEMO_RAW, demo.DEMO_SUMMARY, demo.DEMO_SOURCE);
  const counts = statusCounts(result.claims);
  await mkdir(path.join(cwd, "report"), { recursive: true });
  await writeFile(path.join(cwd, "report", "fake.evidence.json"), JSON.stringify({
    schemaVersion: "evidence-lens-dsh/1.0", createdAt: new Date().toISOString(),
    run: { provider: "test-double", model: process.env.EVIDENCE_LENS_AGENT_MODEL || "fake-dsh", elapsedMs: 42, usage: { totalTokens: 321 } },
    summary: demo.DEMO_SUMMARY, result
  }, null, 2));
  emit({ type: "tool_result", callId: "fake-audit", status: "completed", result: "evidence_lens_audit_document 已完成并写出 JSON+Markdown 报告。" });
  status("step_end", { turn: 1, step: 1, usage: { totalTokens: 321 } });
  emit({ type: "text", text: `核查完成：${counts.needs + counts.unclear} 处需核对。报告已写入 report。` });
  status("turn_end", { turn: 1, reason: { kind: "completed" } });
  emit({ type: "final", sessionId, reason: { kind: "completed" }, text: `核查完成：${counts.needs + counts.unclear} 处需核对。报告已写入 report。` });
} else {
  status("step_start", { turn: 2, step: 1 });
  emit({ type: "tool_call", callId: "fake-follow", tool: "evidence_lens_ref_check", input: { max_references: 2 } });
  emit({ type: "tool_result", callId: "fake-follow", status: "completed", result: "OK 2" });
  status("step_end", { turn: 2, step: 1, usage: { totalTokens: 17 } });
  const text = `FAKE_DIALOGUE_OK: ${prompt}`;
  emit({ type: "text", text });
  status("turn_end", { turn: 2, reason: { kind: "completed" } });
  emit({ type: "final", sessionId, reason: { kind: "completed" }, text });
}
