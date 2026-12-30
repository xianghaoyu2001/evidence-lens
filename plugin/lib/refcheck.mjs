import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("../skills/ref-check/scripts/check_refs.py", import.meta.url));

export const REF_CHECK_ATTRIBUTION = {
  source: "https://github.com/Imad7777/ref-check",
  commit: "d81e41081d09db8e1c35c45e2f06b9f994149da1",
  license: "MIT"
};

/** Resolve a usable Python. The DSH bundled runtime is preferred on Windows. */
export function resolvePython(configuredPath = "") {
  if (configuredPath) return configuredPath;
  if (process.env.EVIDENCE_LENS_PYTHON) return process.env.EVIDENCE_LENS_PYTHON;
  const home = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  const bundled = path.join(home, "dsh-runtimes", "dsh-primary-runtime", "dependencies", "python", process.platform === "win32" ? "python.exe" : "bin/python");
  if (existsSync(bundled)) return bundled;
  return process.platform === "win32" ? "python" : "python3";
}

/**
 * Run the bundled ref-check skill against the references already extracted
 * from a document. Only the reference strings go to Crossref/arXiv/DataCite;
 * the complete manuscript never leaves this function.
 */
export async function runRefCheck(record, options = {}) {
  const doc = record.doc;
  const references = (doc.references || [])
    .filter((r) => Number.isInteger(r.number) && typeof r.raw === "string" && r.raw.trim())
    .sort((a, b) => a.number - b.number);
  if (references.length === 0) {
    throw new Error("未识别到带编号的参考文献表。ref-check 当前需要形如 [1] … 的编号条目；作者–年份式或扫描 PDF 请先人工整理。");
  }
  const limit = Number.isInteger(options.maxReferences) && options.maxReferences > 0
    ? Math.min(options.maxReferences, 300)
    : references.length;
  const selected = references.slice(0, limit);
  const text = selected.map((r) => `[${r.number}] ${r.raw.replace(/\s+/g, " ").trim()}`).join("\n") + "\n";
  const dir = await mkdtemp(path.join(os.tmpdir(), "evidence-lens-refcheck-"));
  const tmpFile = path.join(dir, "references.txt");
  await writeFile(tmpFile, text, "utf8");
  const python = resolvePython(options.python || "");
  try {
    const { stdout, stderr } = await execFileAsync(
      python,
      [SCRIPT, tmpFile, "--start", "\\[\\d+\\]\\s", "--end", "(?!)"],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: options.timeoutMs || 600000,
        maxBuffer: 12 * 1024 * 1024,
        signal: options.signal,
        env: { ...process.env, PYTHONIOENCODING: "utf-8" }
      }
    );
    const raw = String(stdout || "").trim();
    const lines = raw.split(/\r?\n/);
    const rows = lines.filter((line) => line.includes(" | ")).map((line) => {
      const parts = line.split(" | ");
      return {
        number: Number(parts[0]),
        identifier: parts[1],
        titleScore: parts[2] ? Number(parts[2]) : null,
        claimed: parts[3],
        officialTitle: parts[4],
        year: parts[5],
        venue: parts[6],
        status: parts[7]
      };
    });
    const counts = {};
    for (const row of rows) counts[row.status] = (counts[row.status] || 0) + 1;
    const verdict = lines.find((line) => line.startsWith("verdict:")) || "";
    return {
      ok: true,
      checked: selected.length,
      totalReferences: references.length,
      truncated: selected.length < references.length,
      counts,
      verdict,
      rows,
      raw,
      stderr: String(stderr || "").trim().slice(0, 2000),
      python,
      skill: REF_CHECK_ATTRIBUTION
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
