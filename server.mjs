#!/usr/bin/env node
/**
 * Evidence Lens — local host + embedded DSH agent + optional OpenAI-compatible proxy.
 *
 *   node server.mjs                  → http://127.0.0.1:4173
 *   PORT=5000 node server.mjs        → custom port
 *
 * The proxy exists only for providers that do not allow browser CORS. It binds
 * to loopback, forwards the user's Authorization header to the endpoint chosen
 * in the browser, and never logs request bodies or credentials.
 */

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { agentHealth, AgentError, startAgentConversation, continueAgentConversation } from "./agent/service.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 4173);
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 45 * 1024 * 1024;
const PROXY_TIMEOUT_MS = 195000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

const BLOCKED_TOP_LEVEL = new Set([".git", "node_modules", "tests", "agent"]);
const BLOCKED_FILES = new Set(["server.mjs", "package.json", "package-lock.json", "start-local.bat"]);

function sendJson(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(raw),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(raw);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(text);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const error = new Error("request body too large");
      error.code = "BODY_TOO_LARGE";
      throw error;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error("invalid JSON body");
    error.code = "BAD_JSON";
    throw error;
  }
}

async function readRawBody(req, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) {
      const error = new Error("upload too large");
      error.code = "BODY_TOO_LARGE";
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Directly parse a browser-uploaded file. Bytes never touch disk here; no
 * LibreOffice, Pandoc, OCR, or cloud converter is involved. .docx is read as
 * OOXML; .pdf is read from its text layer by pdfjs-dist (inside ./plugin).
 */
async function extractDocument(req, res, url) {
  if (!isAllowedOrigin(req.headers.origin)) {
    sendJson(res, 403, { error: { message: "Origin not allowed for local document parsing." } });
    return;
  }
  const requestedName = url.searchParams.get("name") || "upload";
  const name = path.basename(requestedName).slice(0, 180) || "upload";
  const ext = path.extname(name).toLowerCase();
  if (![".docx", ".pdf"].includes(ext)) {
    sendJson(res, 415, { error: { message: "Only .docx and .pdf are parsed by this endpoint." } });
    return;
  }
  let buffer;
  try {
    buffer = await readRawBody(req, MAX_UPLOAD_BYTES);
  } catch (error) {
    if (error.code === "BODY_TOO_LARGE") {
      sendJson(res, 413, { error: { message: "File is larger than 45 MB." } });
      return;
    }
    throw error;
  }
  if (!buffer.length) {
    sendJson(res, 400, { error: { message: "The uploaded file is empty." } });
    return;
  }
  try {
    const { parseDocx } = await import("./plugin/lib/docx.mjs");
    const { parsePdf } = await import("./plugin/lib/pdf.mjs");
    const doc = ext === ".docx" ? await parseDocx(buffer, name) : await parsePdf(buffer, name);
    sendJson(res, 200, {
      ok: true,
      parser: ext === ".docx" ? "JSZip → OOXML word/document.xml / superscript runs → [n]" : "pdfjs-dist → text layer / coordinate lines / superscript numeric markers",
      file: {
        name,
        format: ext.slice(1),
        bytes: buffer.length,
        sha256: createHash("sha256").update(buffer).digest("hex")
      },
      document: doc
    });
  } catch (error) {
    sendJson(res, 422, { error: { message: error?.message || "The document could not be parsed." } });
  }
}

function isAllowedOrigin(origin) {
  if (!origin) return true; // non-browser local client (curl, test, etc.)
  return (
    origin === `http://127.0.0.1:${PORT}` ||
    origin === `http://localhost:${PORT}` ||
    origin === `http://[::1]:${PORT}`
  );
}

async function proxyChat(req, res) {
  if (!isAllowedOrigin(req.headers.origin)) {
    sendJson(res, 403, { error: { message: "Origin not allowed for this local proxy." } });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    if (error.code === "BODY_TOO_LARGE") sendJson(res, 413, { error: { message: "Request body too large." } });
    else sendJson(res, 400, { error: { message: "Request body must be valid JSON." } });
    return;
  }

  const endpoint = body?.endpoint;
  const payload = body?.payload;
  if (typeof endpoint !== "string" || !payload || typeof payload !== "object") {
    sendJson(res, 400, { error: { message: "Expected { endpoint, payload }." } });
    return;
  }

  let url;
  try {
    url = new URL(endpoint);
    if (!["https:", "http:"].includes(url.protocol)) throw new Error("unsupported protocol");
  } catch {
    sendJson(res, 400, { error: { message: "endpoint must be a valid http(s) URL." } });
    return;
  }

  const headers = { "Content-Type": "application/json" };
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
  try {
    const upstream = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: "error"
    });
    const buffer = Buffer.from(await upstream.arrayBuffer());
    const contentType = upstream.headers.get("content-type") || "application/json; charset=utf-8";
    res.writeHead(upstream.status, {
      "Content-Type": contentType,
      "Content-Length": buffer.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(buffer);
  } catch (error) {
    const timedOut = error?.name === "AbortError";
    const status = timedOut ? 504 : 502;
    sendJson(res, status, {
      error: {
        message: timedOut
          ? "The upstream model provider timed out."
          : "The local proxy could not reach the upstream model provider. Check the endpoint URL and your network."
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function serveStatic(req, res, pathname) {
  if (!["GET", "HEAD"].includes(req.method || "")) {
    sendText(res, 405, "Method not allowed");
    return;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, "Bad request");
    return;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) {
    sendText(res, 400, "Bad request");
    return;
  }

  let relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const segments = relative.split("/").filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === ".." || segment.startsWith(".")) ||
    BLOCKED_TOP_LEVEL.has(segments[0]) ||
    (segments.length === 1 && BLOCKED_FILES.has(segments[0]))
  ) {
    sendText(res, 404, "Not found");
    return;
  }

  const filePath = path.resolve(ROOT, ...segments);
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("not a file");
    const data = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=60",
      "X-Content-Type-Options": "nosniff"
    });
    if (req.method === "HEAD") res.end();
    else res.end(data);
  } catch {
    sendText(res, 404, "Not found");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || `${HOST}:${PORT}`}`);
    if (url.pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, service: "evidence-lens-proxy", version: 1 });
      return;
    }
    if (url.pathname === "/api/llm") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: { message: "Use POST for /api/llm." } });
        return;
      }
      await proxyChat(req, res);
      return;
    }
    if (url.pathname === "/api/agent/health" && req.method === "GET") {
      try {
        sendJson(res, 200, await agentHealth());
      } catch (error) {
        sendJson(res, 503, { ok: false, error: { message: error?.message || "内嵌 DSH 内核没有就绪。" } });
      }
      return;
    }
    if (url.pathname === "/api/agent") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: { message: "Use POST for /api/agent." } });
        return;
      }
      if (!isAllowedOrigin(req.headers.origin)) {
        sendJson(res, 403, { error: { message: "Origin not allowed for the local agent." } });
        return;
      }
      let body;
      try { body = await readJsonBody(req); }
      catch (error) {
        sendJson(res, error.code === "BODY_TOO_LARGE" ? 413 : 400, { error: { message: error.code === "BODY_TOO_LARGE" ? "材料太大，超过 2 MB。" : "请求不是合法 JSON。" } });
        return;
      }
      try {
        const result = body?.conversationId
          ? await continueAgentConversation(body)
          : await startAgentConversation(body);
        sendJson(res, 200, result);
      } catch (error) {
        sendJson(res, Number.isInteger(error?.status) ? error.status : 500, {
          error: { message: error?.message || "独立 Agent 运行失败。", code: error?.code || "AGENT" }
        });
      }
      return;
    }
    if (url.pathname === "/api/extract") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: { message: "Use POST with the raw file bytes for /api/extract." } });
        return;
      }
      await extractDocument(req, res, url);
      return;
    }
    await serveStatic(req, res, url.pathname);
  } catch {
    if (!res.headersSent) sendJson(res, 500, { error: { message: "Local server error." } });
    else res.end();
  }
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Try another port: set PORT=4174 && node server.mjs`);
  } else {
    console.error("Could not start local server:", error.message);
  }
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log("");
  console.log("  证据镜 Evidence Lens  →  http://127.0.0.1:" + PORT);
  console.log("  本地代理与内嵌 DSH Agent 已就绪；按 Ctrl+C 停止。");
  console.log("  密钥不会写入服务器日志。请勿在共享电脑上保存密钥。");
  console.log("");
});
