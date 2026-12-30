import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { existsSync } from "node:fs";
import { mkdir, writeFile, readFile, symlink, lstat } from "node:fs/promises";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_DIR = path.join(ROOT, "plugin");
const require = createRequire(import.meta.url);
const DSH_PACKAGE = require.resolve("@deepseek-ai/dsh/package.json");
export const DSH_BIN = path.join(path.dirname(DSH_PACKAGE), "lib", "bin.js");
export const DSH_VERSION = JSON.parse(await readFile(DSH_PACKAGE, "utf8")).version;
export const PROFILE = "evidence-lens-agent";

export function agentHomePath() {
  return path.resolve(process.env.EVIDENCE_LENS_AGENT_HOME || path.join(ROOT, ".agent-home"));
}

function runCli(args, { cwd = ROOT, env = {}, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [DSH_BIN, ...args], {
      cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
    });
    let stdout = "", stderr = "", done = false;
    const timer = setTimeout(() => { if (!done) { child.kill(); reject(new Error("DSH setup timed out")); } }, timeoutMs);
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => stdout += d); child.stderr.on("data", (d) => stderr += d);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { done = true; clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

const PROFILE_PATCH = `# Local headless profile for the standalone Evidence Lens agent.
# Tool surface: the bundled Evidence Lens tools and Agent Skills only. General shell/file/web tools are disabled.
- id: permission
  config:
    defaultPreset: workspace-write
- id: evidence-lens
  config:
    provider: deepseek-official
    model: deepseek-flash
- id: tool-bash
  disabled: true
- id: tool-pwsh
  disabled: true
- id: tool-jobs
  disabled: true
- id: tool-fs
  disabled: true
- id: tool-fs-search
  disabled: true
- id: tool-agent-team
  disabled: true
- id: tool-subagent-control
  disabled: true
- id: tool-subagent
  disabled: true
- id: tool-subagent-fork
  disabled: true
- id: tool-workflow
  disabled: true
- id: tool-todo
  disabled: true
- id: tool-goal
  disabled: true
- id: tool-web
  disabled: true
`;

/**
 * Build a private DSH_HOME inside this project. It does not read or modify the
 * user's installed DeepSeek Harness profile. The DSH kernel itself is imported
 * from this package's node_modules; the Evidence Lens plugin is linked into
 * that isolated profile as its only added bundle.
 */
export async function ensureAgentProfile(home = agentHomePath()) {
  await mkdir(home, { recursive: true });
  const profileDir = path.join(home, "profiles", PROFILE);
  if (!existsSync(path.join(profileDir, "package.json"))) {
    const init = await runCli(["--profile", PROFILE, "--from-default-profile", "headless", "--help"], { env: { DSH_HOME: home } });
    if (init.code !== 0 || !existsSync(path.join(profileDir, "package.json"))) {
      throw new Error(`无法初始化内嵌 DSH profile：${(init.stderr || init.stdout).slice(0, 800)}`);
    }
  }
  const pkgFile = path.join(profileDir, "package.json");
  const pkg = JSON.parse(await readFile(pkgFile, "utf8"));
  pkg.name = `dsh-profile-${PROFILE}`;
  pkg.dependencies = { ...(pkg.dependencies || {}), "dsh-evidence-lens": `link:${PLUGIN_DIR.replaceAll("\\", "/")}` };
  pkg.dsh.profile.bundles = [...new Set([...(pkg.dsh.profile.bundles || []), "dsh-evidence-lens"])];
  await writeFile(pkgFile, JSON.stringify(pkg, null, 2) + "\n", "utf8");

  const link = path.join(profileDir, "node_modules", "dsh-evidence-lens");
  let linked = false;
  try { linked = Boolean(await lstat(link)); } catch { /* not created yet */ }
  if (!linked) {
    await mkdir(path.dirname(link), { recursive: true });
    await symlink(PLUGIN_DIR, link, process.platform === "win32" ? "junction" : "dir");
  }
  await writeFile(path.join(profileDir, "cordis.patch.yml"), PROFILE_PATCH, "utf8");
  return { home, profileDir };
}

/** Normalize the ordinary OpenAI-looking DeepSeek base to the Messages root DSH's official adapter uses. */
export function dshBaseUrl(baseUrl) {
  const raw = String(baseUrl || "").trim();
  if (!raw) return "";
  let url;
  try { url = new URL(raw); } catch { return ""; }
  if (url.hostname === "api.deepseek.com") {
    const p = url.pathname.replace(/\/+$/, "");
    return `${url.origin}${p === "" || p === "/v1" ? "/anthropic" : p}`;
  }
  return raw.replace(/\/+$/, "");
}

/**
 * Run one headless DSH turn. stdout is newline-delimited JSON events from
 * @deepseek-ai/dsh-headless; those are the multi-turn tool calls we project.
 */
export function runDshTurn({ home = agentHomePath(), profile = PROFILE, sessionId = null, prompt, cwd, apiKey = "", baseUrl = "", model = "", timeoutMs = 480000, signal, extraEnv = {} }) {
  const bin = process.env.EVIDENCE_LENS_DSH_BIN || DSH_BIN;
  const args = ["--profile", profile, "--json"];
  if (sessionId) args.push("--session-id", sessionId);
  args.push(prompt);
  const env = { ...process.env, DSH_HOME: home, ...extraEnv };
  if (apiKey) env.DEEPSEEK_API_KEY = apiKey;
  if (model) env.EVIDENCE_LENS_AGENT_MODEL = model;
  const base = dshBaseUrl(baseUrl);
  if (base) env.DEEPSEEK_BASE_URL = base;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "", stderr = "", finished = false, timer;
    const abort = () => { if (!finished) child.kill(); };
    if (signal) signal.addEventListener("abort", abort, { once: true });
    timer = setTimeout(abort, timeoutMs);
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => stdout += d); child.stderr.on("data", (d) => stderr += d);
    child.on("error", (e) => { clearTimeout(timer); if (signal) signal.removeEventListener("abort", abort); reject(e); });
    child.on("close", (code) => {
      finished = true; clearTimeout(timer); if (signal) signal.removeEventListener("abort", abort);
      const events = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        try { const ev = JSON.parse(trimmed); if (ev && typeof ev.type === "string") events.push(ev); } catch { /* diagnostic line */ }
      }
      const final = events.findLast((e) => e.type === "final") || null;
      const session = events.find((e) => e.type === "session")?.sessionId || null;
      const toolCalls = [];
      for (const ev of events) {
        if (ev.type === "tool_call") toolCalls.push({ callId: ev.callId, tool: ev.tool, status: "running" });
        if (ev.type === "tool_result") {
          const hit = toolCalls.find((t) => t.callId === ev.callId);
          if (hit) hit.status = ev.status === "error" ? "error" : "completed";
        }
      }
      const errorEvent = events.find((e) => e.type === "error");
      const ended = final?.reason?.kind === "completed";
      resolve({
        ok: ended && Boolean(final),
        code,
        sessionId: session,
        final,
        text: final?.text ?? "",
        toolCalls,
        usage: events.filter((e) => e.type === "status" && e.phase === "step_end").reduce((sum, e) => sum + (e.usage?.totalTokens || 0), 0),
        events,
        error: ended ? null : (final?.reason?.error?.message || errorEvent?.message || stderr.slice(-1800) || `DSH exited with ${code}`),
        stderr: stderr.slice(-4000)
      });
    });
  });
}

export function defaultAgentHomeInfo() {
  return { home: agentHomePath(), profile: PROFILE, bin: DSH_BIN, version: DSH_VERSION, platform: process.platform };
}
