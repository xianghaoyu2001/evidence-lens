#!/usr/bin/env node
/**
 * Tiny OpenAI-compatible test double for deterministic E2E tests.
 * It is not used by the product UI; the real app always talks to the user's API.
 */
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 4199);
let requestCount = 0;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  });
  res.end(raw);
}

function parseSummary(payload) {
  const all = (payload.messages || []).map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
  const match = all.match(/<<<SUMMARY>>>\s*([\s\S]*?)\s*<<<END SUMMARY>>>/);
  if (!match) return [];
  return match[1]
    .split("\n")
    .map((line) => line.match(/^\[S(\d+)\]\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ index: Number(m[1]), text: m[2] }));
}

function buildResult(payload) {
  const sentences = parseSummary(payload);
  const n = sentences.length;
  if (n !== 5) {
    return {
      overall: "测试替身仅对五句演示摘要提供确定性结果。",
      claims: sentences.map((s) => ({
        index: s.index,
        status: "UNCERTAIN",
        headline: "测试替身未配置这句",
        explanation: "这是一条测试替身生成的占位结果。",
        atoms: [{ label: "测试", value: "占位", state: "warn" }],
        evidence: [],
        rewrite: "请人工核查。"
      }))
    };
  }
  return {
    overall: "模型初筛：2 条有直接证据，3 条需要读者核查。这是给定材料内的证据检查，不是对科学真理的终审。",
    claims: [
      {
        index: 1,
        status: "SUPPORTED",
        headline: "原文直接报告了步行组的组内变化",
        explanation: "原文 Results 报告步行组在第 12 周的 PSQI 较基线平均下降 2.2 分，与摘要一致。",
        atoms: [
          { label: "研究对象", value: "128 名 60–74 岁社区老年人", state: "ok" },
          { label: "结局", value: "步行组 PSQI 下降 2.2 分", state: "ok" },
          { label: "注意边界", value: "这是组内变化，不是组间差值", state: "warn" }
        ],
        evidence: [
          {
            location: "Results 3.1 主要结局",
            quote: "第 12 周时，步行组 PSQI 较基线平均下降 2.2 分，常规护理组下降 0.9 分。"
          }
        ],
        rewrite: "可以保留，并同时说明这是步行组相对基线的变化。"
      },
      {
        index: 2,
        status: "SUPPORTED",
        headline: "组间校正差值及区间与原文一致",
        explanation: "原文报告的校正组间差值为 1.3 分，95% CI 为 0.5–2.1，摘要转述准确。",
        atoms: [
          { label: "对照", value: "步行组 vs 常规护理组", state: "ok" },
          { label: "效应量", value: "组间校正差值 1.3 分", state: "ok" },
          { label: "不确定性", value: "95% CI 0.5–2.1", state: "ok" }
        ],
        evidence: [
          {
            location: "Results 3.1 主要结局",
            quote: "校正基线评分后，组间差值为 1.3 分（95% CI 0.5–2.1，P=0.002）。"
          }
        ],
        rewrite: "可以保留，但避免把 1.3 分描述为“大幅改善”。"
      },
      {
        index: 3,
        status: "NOT_REPORTED",
        headline: "原文未报告 6 个月后的睡眠结局",
        explanation: "原文只随访到第 16 周且只做安全性电话随访，未再次测量 PSQI，也没有 6 个月随访。",
        atoms: [
          { label: "结局", value: "睡眠改善持续", state: "gap" },
          { label: "时间窗", value: "停止干预 6 个月后未测量", state: "gap" }
        ],
        evidence: [
          {
            location: "Methods 2.4 随访",
            quote: "参与者在第 12 周完成主要结局评估，第 16 周仅接受安全性电话随访，未再次评估 PSQI。本研究未设 6 个月随访。"
          }
        ],
        rewrite: "干预结束时步行组的睡眠质量有所改善；6 个月后效果是否持续，原文未报告。"
      },
      {
        index: 4,
        status: "PARTIAL",
        headline: "从短期辅助外推为所有老年人的一线治疗",
        explanation: "原文仅纳入 60–74 岁社区老年人并排除行动障碍者，作者将其定位为短期辅助措施，且未与 CBT-I 比较。",
        atoms: [
          { label: "人群", value: "“所有老年人”超出研究样本", state: "gap" },
          { label: "推荐强度", value: "“一线干预”未被研究", state: "gap" }
        ],
        evidence: [
          {
            location: "Discussion 4.2 局限",
            quote: "样本限于 60–74 岁社区老年人，结果不能直接推广至所有老年人或长期使用；步行与失眠一线治疗（如 CBT-I）的相对效果尚无比较。"
          },
          {
            location: "Abstract 结论",
            quote: "结论：12 周有监督步行可作为社区老年人睡眠的短期辅助措施。"
          }
        ],
        rewrite: "对 60–74 岁有轻度睡眠主诉的社区老年人，12 周步行可作为短期辅助措施；与一线治疗相比效果未知。"
      },
      {
        index: 5,
        status: "NOT_REPORTED",
        headline: "褪黑素机制不是这项试验的结果",
        explanation: "原文明确说未采集褪黑素等生物标志物，不能检验步行改善睡眠的作用机制。",
        atoms: [
          { label: "机制", value: "褪黑素分泌增加：未测量", state: "gap" },
          { label: "推断强度", value: "不能从该试验得出机制结论", state: "gap" }
        ],
        evidence: [
          {
            location: "Methods 2.5 生物标志物",
            quote: "本研究未采集褪黑素、皮质醇或其他生物标志物，不能检验步行改善睡眠的作用机制。"
          }
        ],
        rewrite: "步行改善睡眠的机制尚不清楚，本研究没有检测褪黑素。"
      }
    ]
  };
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS"
      });
      res.end();
      return;
    }
    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, { ok: true, requests: requestCount });
      return;
    }
    if (req.method !== "POST" || !/\/chat\/completions$/.test(req.url || "")) {
      sendJson(res, 404, { error: { message: "not found" } });
      return;
    }
    requestCount += 1;
    if (req.headers.authorization !== "Bearer test-key") {
      sendJson(res, 401, { error: { message: "Invalid API key for this mock provider." } });
      return;
    }
    const body = await readBody(req);
    if (body.model === "mock-no-json-mode" && body.response_format) {
      sendJson(res, 400, { error: { message: "response_format is not supported by this model" } });
      return;
    }
    const result = buildResult(body);
    if (body.model === "mock-bad-quote") {
      result.claims[0].evidence[0].quote = "一项长期随访证明，步行可以把睡眠改善维持六年，并显著降低全因死亡率。";
    }
    const content = JSON.stringify(result);
    setTimeout(() => {
      sendJson(res, 200, {
        id: "chatcmpl-evidence-lens-test",
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1024, completion_tokens: 512, total_tokens: 1536 }
      });
    }, 180);
  } catch (error) {
    sendJson(res, 400, { error: { message: `mock error: ${error.message}` } });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Mock OpenAI-compatible provider listening on http://127.0.0.1:${PORT}/v1`);
});
