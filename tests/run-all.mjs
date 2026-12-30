#!/usr/bin/env node
/**
 * Starts an isolated app server + mock provider on test ports, runs the smoke
 * suite, then tears both down. No real API key or external network is needed.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const APP_PORT = 4273;
const MOCK_PORT = 4299;
const node = process.execPath;

const children = [];
async function waitFor(url, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function start(file, env) {
  const child = spawn(node, [file], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"]
  });
  children.push(child);
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  return child;
}

function stopAll() {
  for (const child of children) {
    if (!child.killed) child.kill();
  }
}

process.on("SIGINT", () => {
  stopAll();
  process.exit(130);
});
process.on("SIGTERM", () => {
  stopAll();
  process.exit(143);
});

try {
  const agentHome = path.join(root, "test-results", "agent-home-" + process.pid);
  rmSync(agentHome, { recursive: true, force: true });
  const server = start("server.mjs", {
    PORT: String(APP_PORT),
    EVIDENCE_LENS_DSH_BIN: path.join(root, "tests", "fake-dsh-headless.mjs"),
    EVIDENCE_LENS_AGENT_HOME: agentHome
  });
  const mock = start("tests/mock-openai.mjs", { MOCK_PORT: String(MOCK_PORT) });
  await Promise.all([
    waitFor(`http://127.0.0.1:${APP_PORT}/api/health`),
    waitFor(`http://127.0.0.1:${MOCK_PORT}/health`)
  ]);

  const test = spawn(node, ["tests/smoke.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      BASE_URL: `http://127.0.0.1:${APP_PORT}`,
      MOCK_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`
    },
    stdio: "inherit"
  });
  const code = await new Promise((resolve) => test.on("exit", resolve));
  stopAll();
  process.exitCode = code ?? 1;
} catch (error) {
  console.error(error);
  stopAll();
  process.exitCode = 1;
}
