import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { resolvePython } from "./refcheck.mjs";

const execFileAsync = promisify(execFile);
const VENDOR_ROOT = fileURLToPath(new URL("../vendor/claimcite/", import.meta.url));

export const CLAIMCITE_ATTRIBUTION = {
  source: "https://github.com/wasabihu/claimcite",
  commit: "f9c57ee7a0022d2c701b3907e09e2156bd3b28d5",
  version: "0.11.1",
  license: "MIT"
};

/**
 * Run the vendored claimcite 0.11.1 standard-library CLI. It is deterministic:
 * DOI/PMID/arXiv existence, retraction markers, metadata cross-checks and
 * quoted-text lookup. It does not use an LLM and does not check paraphrase.
 */
export async function runClaimcite(file, options = {}) {
  const python = resolvePython(options.python || "");
  const args = ["-m", "claimcite", "check", file, "--format", "json", "--lang", "zh", "--fail-on", "never", "--no-web"];
  if (!options.searchMissing) args.push("--no-search");
  if (options.timeoutMs === undefined) args.push("--no-cache");
  const env = { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1" };
  env.PYTHONPATH = VENDOR_ROOT + (env.PYTHONPATH ? ";" + env.PYTHONPATH : "");
  try {
    const { stdout, stderr } = await execFileAsync(python, args, {
      encoding: "utf8", windowsHide: true, timeout: options.timeoutMs || 300000, maxBuffer: 32 * 1024 * 1024,
      signal: options.signal, env
    });
    const data = JSON.parse(stdout);
    const findings = (data.findings || []).map((f) => ({
      kind: f.kind, id: f.id, line: f.line, label: f.label, status: f.status, codes: f.codes,
      exists: f.exists, retracted: f.retracted, stated: f.stated,
      registry: f.registry ? {
        source: f.registry.source, title: f.registry.title, year: f.registry.year,
        doi: f.registry.doi, pmid: f.registry.pmid, arxiv: f.registry.arxiv, retracted: f.registry.retracted
      } : null,
      title_match: f.title_match, year_match: f.year_match, author_match: f.author_match,
      quotes: f.quotes, quote_checks: f.quote_checks, source_status: f.source_status,
      fulltext_checked: f.fulltext_checked, note: f.note, error: f.error
    }));
    return { ok: true, summary: data.summary, coverage: data.coverage, findings, stderr: String(stderr || "").trim().slice(0, 1200), attribution: CLAIMCITE_ATTRIBUTION };
  } catch (error) {
    // claimcite can exit 1 when it finds an error even with --fail-on never on older callers.
    if (error?.stdout) {
      try {
        const data = JSON.parse(error.stdout);
        return { ok: true, summary: data.summary, coverage: data.coverage, findings: data.findings || [], stderr: String(error.stderr || "").slice(0, 1200), attribution: CLAIMCITE_ATTRIBUTION };
      } catch { /* fall through */ }
    }
    throw new Error(`claimcite 执行失败：${String(error?.stderr || error?.message || error).slice(0, 1600)}`);
  }
}
