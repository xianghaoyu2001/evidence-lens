// Offline kernel check: boot the project-local DSH package with its private
// profile and the Evidence Lens bundle, without using the installed DSH app
// or calling a real model. `npm test` uses a fake CLI for fast UI coverage.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureAgentProfile, runDshTurn, DSH_VERSION } from "../agent/runtime.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = path.join(root, "test-results", "agent-kernel-home");
const ready = await ensureAgentProfile(home);
if (!ready.profileDir.endsWith("evidence-lens-agent")) throw new Error("agent profile was not created");
const turn = await runDshTurn({
  home, cwd: home, prompt: "Reply with OK only.", timeoutMs: 120000,
  extraEnv: { DEEPSEEK_API_KEY: "" }
});
if (!turn.sessionId) throw new Error("embedded DSH kernel did not emit a session id");
if (turn.ok) throw new Error("expected no credential in this offline check");
if (!/MISSING_CREDENTIAL|no API key/i.test(turn.error || "")) throw new Error(`unexpected kernel error: ${turn.error}`);
console.log(`Embedded @deepseek-ai/dsh ${DSH_VERSION} booted its isolated profile and Evidence Lens bundle.`);
console.log("Model call stopped at the expected missing-API-key gate (no external request made).");
