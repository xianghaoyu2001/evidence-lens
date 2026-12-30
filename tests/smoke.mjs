import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BASE = process.env.BASE_URL || "http://127.0.0.1:4173";
const LEGACY = `${BASE}/classic.html`;
const MOCK_BASE = process.env.MOCK_BASE_URL || "http://127.0.0.1:4199/v1";
const OUT = path.resolve("test-results");
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  acceptDownloads: true,
  permissions: ["clipboard-read", "clipboard-write"]
});
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text());
});
page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));

const report = { checks: [], screenshots: [] };
function ok(name) {
  report.checks.push(name);
  console.log("  ✓ " + name);
}

try {
  // -------------------------------------------------------------------------
  // 1. Built-in reader, filters, inspector, source modal, feedback
  // -------------------------------------------------------------------------
  await page.goto(LEGACY, { waitUntil: "networkidle" });
  assert.equal(await page.locator(".claim").count(), 5, "demo should have 5 claims");
  assert.equal(await page.locator(".claim--supported").count(), 2);
  assert.equal(await page.locator(".claim--weak").count(), 3);
  assert.match(await page.locator("#claimCountLabel").innerText(), /5 条可核查主张.*2 条有直接证据.*3 条需核对原文/);
  assert.equal(await page.locator("#triage .triage-chip").count(), 3, "triage should surface the three claims needing verification");
  assert.match(await page.locator("#triage").innerText(), /3 句先别直接抄/);
  assert.match(await page.locator(".scope-assurance").innerText(), /未标记 ≠ 已核实/);
  assert.match(await page.locator(".scope-assurance").innerText(), /不评价论文质量/);
  assert.match(await page.locator("#modeLabel").innerText(), /内置演示数据/);
  assert.match(await page.locator("#inspector .band-title").innerText(), /原文未报告 6 个月随访/);
  ok("内置示例：5 条主张、2 条直接支持、3 条需核对原文，默认定位第 3 条");
  ok("读前先看：3 条需核对项可直接跳转；核查范围与“未标记 ≠ 已核实”常驻可见");

  await page.locator("#focusToggle").click();
  assert.equal(await page.locator("#focusToggle").getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#claims").evaluate((el) => el.classList.contains("is-focused")), true);
  await page.locator("#showAllInline").click();
  assert.equal(await page.locator("#focusToggle").getAttribute("aria-pressed"), "false");
  ok("只看需核对 / 查看完整摘要切换");

  await page.locator('.claim[data-claim="c4"]').click();
  assert.match(await page.locator("#inspector .band-title").innerText(), /结论被放大/);
  assert.match(await page.locator("#inspector .claim-quote").innerText(), /一线非药物干预/);
  assert.match(await page.locator("#inspector .quote-check").innerText(), /原文确有这句/);
  assert.match(await page.locator("#inspector .source-caveat").innerText(), /出处命中 ≠ 整句被证实/);
  const rewritten = await page.locator("#inspector .rewrite-text").innerText();
  await page.locator('#inspector [data-action="copy-rewrite"]').click();
  await page.waitForFunction(() => document.querySelector("#toast").textContent.includes("已复制这条改写"));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), rewritten);
  await page.screenshot({ path: path.join(OUT, "reader-c4.png"), fullPage: false });
  ok("点击主张可切换证据详情；原文命中与整句支持分开；复制改写可用");

  await page.locator('#inspector [data-action="open-source"]').click();
  await page.locator("#sourceModal").waitFor({ state: "visible" });
  assert.equal(await page.locator("#sourceModal .source-quote-card").count(), 2);
  assert.match(await page.locator("#sourceModalBody").innerText(), /原文确有这句（逐字命中）/);
  await page.screenshot({ path: path.join(OUT, "source-modal.png"), fullPage: false });
  await page.keyboard.press("Escape");
  await page.locator("#sourceModal").waitFor({ state: "hidden" });
  ok("原文上下文弹层：展示 2 条原文线索，可用 Esc 关闭");

  await page.locator('#inspector .verdict-btn[data-verdict="partial"]').click();
  assert.match(await page.locator("#verdictResult").innerText(), /已记录：部分支持/);
  const storedVerdicts = await page.evaluate(() => JSON.parse(localStorage.getItem("evidence-lens-verdicts-v1") || "{}"));
  assert.equal(storedVerdicts["demo-v1"].c4, "partial");
  ok("读者核对结果可记录到本机 localStorage");

  // -------------------------------------------------------------------------
  // 2. Evaluation blueprint view
  // -------------------------------------------------------------------------
  await page.locator('[data-view="eval"]').click();
  await page.locator("#view-eval").waitFor({ state: "visible" });
  assert.equal(await page.locator("#view-reader").isHidden(), true);
  assert.equal(await page.locator(".eval-stage").count(), 3);
  assert.match(await page.locator("#stage-reader").innerText(), /弱证据检出率/);
  assert.match(await page.locator("#stage-reader").innerText(), /强证据误报率/);
  assert.match(await page.locator("#stage-offline").innerText(), /弱证据召回率/);
  await page.screenshot({ path: path.join(OUT, "eval-top.png"), fullPage: false });
  ok("评估视图：离线金标 → 读者随机实验 → 上线监测三层齐全");

  await page.locator('[data-view="reader"]').click();
  await page.locator("#view-reader").waitFor({ state: "visible" });

  // -------------------------------------------------------------------------
  // 3. API configuration and error path
  // -------------------------------------------------------------------------
  await page.locator("#openAiButton").click();
  await page.locator("#aiModal").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#transportBadge").textContent.includes("本地代理已就绪"));
  assert.equal(await page.locator("#apiBase").inputValue(), "");
  assert.ok((await page.locator("#sourceText").inputValue()).includes("虚构研究"));
  assert.ok((await page.locator("#summaryText").inputValue()).includes("停止干预 6 个月后"));
  await page.locator('[data-provider="deepseek"]').click();
  assert.equal(await page.locator("#apiBase").inputValue(), "https://api.deepseek.com");
  assert.equal(await page.locator("#apiModel").inputValue(), "deepseek-chat");
  ok("AI 核查台：服务商预设、演示文本预填、本地代理状态检测");

  await page.locator("#apiBase").fill(MOCK_BASE);
  await page.locator("#apiModel").fill("mock-good");
  await page.locator("#apiKey").fill("wrong-key");
  await page.locator("#runAuditButton").click();
  await page.locator("#runError").waitFor({ state: "visible" });
  assert.match(await page.locator("#runError").innerText(), /401/);
  assert.match(await page.locator("#runError").innerText(), /API Key 无效/);
  assert.equal(await page.locator("#aiModal").isVisible(), true);
  ok("错误路径：错误密钥得到可读的 401 提示，表单和输入保留");

  // -------------------------------------------------------------------------
  // 4. Real API-shaped call through local proxy
  // -------------------------------------------------------------------------
  await page.locator("#apiKey").fill("test-key");
  await page.locator("#runAuditButton").click();
  await page.waitForFunction(() => document.querySelector("#modeLabel").textContent.includes("真实模型结果"), null, {
    timeout: 15000
  });
  await page.locator("#aiModal").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".claim").count(), 5);
  assert.equal(await page.locator(".claim--supported").count(), 2);
  assert.equal(await page.locator(".claim--weak").count(), 3);
  assert.match(await page.locator("#modeDetail").innerText(), /mock-good/);
  assert.match(await page.locator("#modeDetail").innerText(), /tokens/);
  assert.match(await page.locator("#paperTitle").innerText(), /你的 AI 摘要/);
  assert.match(await page.locator("#overallNote").innerText(), /模型初筛/);
  assert.equal(await page.locator("#restoreDemoButton").isVisible(), true);
  await page.screenshot({ path: path.join(OUT, "reader-live-mock.png"), fullPage: false });
  ok("真实调用链：浏览器 → 本地代理 → OpenAI 兼容接口 → 逐句结构化渲染");

  // Check that verification really uses the MODEL's returned quotes, not demo text.
  await page.locator('.claim[data-claim="c1"]').click();
  assert.match(await page.locator("#inspector .source-loc").innerText(), /Results 3.1/);
  assert.match(await page.locator("#inspector .explain-copy").innerText(), /Results/);
  ok("真实结果使用模型返回的理由与引文位置，并重新逐字匹配成功");

  await page.locator('#inspector .verdict-btn[data-verdict="supported"]').click();
  assert.match(await page.locator("#verdictResult").innerText(), /已记录：原文支持/);

  // -------------------------------------------------------------------------
  // 5. Export JSON does not leak API key
  // -------------------------------------------------------------------------
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#exportButton").click();
  const download = await downloadPromise;
  const exportPath = path.join(OUT, "export-check.json");
  await download.saveAs(exportPath);
  const exported = JSON.parse(await readFile(exportPath, "utf8"));
  assert.equal(exported.run.model, "mock-good");
  assert.equal(exported.result.claims.length, 5);
  assert.equal(exported.userVerdicts.c1, "supported");
  assert.equal(JSON.stringify(exported).includes("test-key"), false);
  assert.equal(JSON.stringify(exported).includes("wrong-key"), false);
  assert.equal("apiKey" in exported.run, false);
  ok("导出 JSON 包含结构化结果与用户判断，且不含 API Key");

  // -------------------------------------------------------------------------
  // 6. Automatic parameter fallback for providers without response_format
  // -------------------------------------------------------------------------
  await page.locator("#openAiButton").click();
  await page.locator("#aiModal").waitFor({ state: "visible" });
  assert.equal(await page.locator("#apiKey").inputValue(), "test-key");
  assert.equal(await page.locator("#apiBase").inputValue(), MOCK_BASE);
  await page.locator("#apiModel").fill("mock-no-json-mode");
  await page.locator("#runAuditButton").click();
  await page.waitForFunction(
    () => document.querySelector("#modeDetail").textContent.includes("mock-no-json-mode"),
    null,
    { timeout: 15000 }
  );
  assert.equal(await page.locator("#runError").isHidden(), true);
  ok("兼容性回退：接口拒绝 response_format 时自动去掉该参数并重试成功");

  // -------------------------------------------------------------------------
  // 7. Unverifiable model quote is downgraded, not trusted
  // -------------------------------------------------------------------------
  await page.locator("#openAiButton").click();
  await page.locator("#aiModal").waitFor({ state: "visible" });
  await page.locator("#apiModel").fill("mock-bad-quote");
  await page.locator("#runAuditButton").click();
  await page.waitForFunction(
    () => document.querySelector("#modeDetail").textContent.includes("mock-bad-quote"),
    null,
    { timeout: 15000 }
  );
  assert.equal(await page.locator(".claim--uncertain").count(), 1);
  assert.match(await page.locator("#modeDetail").innerText(), /引文 \d+\/\d+ 逐字命中/);
  await page.locator('.claim[data-claim="c1"]').click();
  assert.match(await page.locator("#inspector .band-title").innerText(), /缺少可定位的原文依据/);
  assert.match(await page.locator("#inspector .inspector-warning").innerText(), /自动校验未通过/);
  assert.match(await page.locator("#inspector .quote-check").innerText(), /未逐字命中原文/);
  await page.screenshot({ path: path.join(OUT, "reader-unverified-quote.png"), fullPage: false });
  ok("反幻觉护栏：模型给出无法在原文逐字找到的引文时，自动降级为「暂时无法判断」");

  // -------------------------------------------------------------------------
  // 8. Restore built-in demo and mobile layout screenshot
  // -------------------------------------------------------------------------
  await page.locator("#restoreDemoButton").click();
  assert.match(await page.locator("#modeLabel").innerText(), /内置演示数据/);
  assert.equal(await page.locator(".claim").count(), 5);
  ok("可一键恢复内置示例，真实结果不会覆盖示例文件");

  // -------------------------------------------------------------------------
  // 9. Direct-from-browser path (no local /api/health proxy), like GitHub Pages
  // -------------------------------------------------------------------------
  const directContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const directPage = await directContext.newPage();
  await directPage.route("**/api/health", (route) => route.fulfill({ status: 404, body: "not found" }));
  await directPage.goto(LEGACY, { waitUntil: "networkidle" });
  await directPage.locator("#openAiButton").click();
  await directPage.locator("#aiModal").waitFor({ state: "visible" });
  await directPage.waitForFunction(() => document.querySelector("#transportBadge").textContent.includes("浏览器直连"));
  await directPage.locator("#apiBase").fill(MOCK_BASE);
  await directPage.locator("#apiModel").fill("mock-direct");
  await directPage.locator("#apiKey").fill("test-key");
  await directPage.locator("#runAuditButton").click();
  await directPage.waitForFunction(
    () => document.querySelector("#modeDetail").textContent.includes("mock-direct"),
    null,
    { timeout: 15000 }
  );
  assert.equal(await directPage.locator("#runError").isHidden(), true);
  assert.match(await directPage.locator("#modeDetail").innerText(), /mock-direct/);
  await directContext.close();
  ok("浏览器直连路径（模拟 GitHub Pages）：跨域 mock 接口可完成真实核查");

  const researchPage = await context.newPage();
  await researchPage.goto(`${BASE}/research.html`, { waitUntil: "networkidle" });
  assert.match(await researchPage.locator("h1").innerText(), /不是先做提醒/);
  assert.equal(await researchPage.locator(".finding").count(), 4);
  assert.equal(await researchPage.locator(".change-card").count(), 6);
  assert.match(await researchPage.locator(".research-disclaimer").innerText(), /合成材料/);
  assert.equal((await researchPage.locator("body").innerText()).includes("\u8fb9\u754c"), false, "banned wording must not be visible");
  assert.ok((await researchPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
  await researchPage.screenshot({ path: path.join(OUT, "research-desktop.png"), fullPage: true });
  ok("用户研究页：公开来源 → 合成方法 → 4 个主题 → 6 条原型改动，明确标注非真实数据");
  await researchPage.setViewportSize({ width: 390, height: 844 });
  await researchPage.reload({ waitUntil: "networkidle" });
  assert.ok((await researchPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
  await researchPage.close();
  ok("用户研究页移动端 390px：无横向溢出");

  // -------------------------------------------------------------------------
  // 6. New studio front door: visual anchor, drag-in text, DOCX upload, real API-shaped audit
  // -------------------------------------------------------------------------
  const studioContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    permissions: ["clipboard-read", "clipboard-write"]
  });
  const studio = await studioContext.newPage();
  studio.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
  studio.on("pageerror", (error) => consoleErrors.push(`studio pageerror: ${error.message}`));
  await studio.goto(BASE, { waitUntil: "networkidle" });
  assert.match(await studio.title(), /拖进来/);
  assert.equal(await studio.locator(".evidence-anchor").count(), 1);
  assert.equal(await studio.locator(".wordmark-track").count(), 1);
  assert.equal(await studio.locator("#composerForm").isVisible(), true);
  assert.equal(await studio.locator("#roleSummary").getAttribute("aria-selected"), "true");
  assert.equal(await studio.locator(".s-nav").count(), 0);
  assert.equal(await studio.locator(".how").count(), 0);
  assert.equal((await studio.locator("body").innerText()).includes("\u8fb9\u754c"), false);
  ok("新首页：只保留字标/透镜锚点、一句标题、单一对话框与图标按钮");

  await studio.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "本研究纳入120名成人。睡眠改善了2分。");
    document.querySelector("#composerForm").dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  assert.equal(await studio.locator("#composerForm").evaluate((el) => el.classList.contains("is-dragging")), true);
  await studio.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "本研究纳入120名成人。睡眠改善了2分。");
    document.querySelector("#composerForm").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await studio.waitForFunction(() => !document.querySelector("#intakeLine").hidden);
  assert.match(await studio.locator("#intakeLine").innerText(), /摘要\s*2 句 · 20 字/);
  assert.equal((await studio.locator("#roleHint").innerText()).trim(), "还缺原文");
  ok("拖入短文本：自动归入摘要，单行抓取 2 句 / 20 字，只提示“还缺原文”");

  const sourceText = "Abstract\nThis randomized trial included 120 adults.\nMethods\nWe did a trial.\nResults\nSleep improved by 2 points.\nReferences\n1. Alpha, A. A paper. Demo J. 2020.\n2. Beta, B. Another. Demo J. 2021.";
  await studio.evaluate((text) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    document.querySelector("#composerForm").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, sourceText);
  await studio.waitForFunction(() => document.querySelector("#roleHint").textContent.trim() === "就绪");
  assert.match(await studio.locator("#intakeLine").innerText(), /原文\s*193 字 · 2 文献 · 4 节/);
  assert.equal(await studio.locator("#roleSource").getAttribute("aria-selected"), "true");
  await studio.locator("#roleSummary").click();
  assert.match(await studio.locator("#composerText").inputValue(), /纳入120名成人/);
  await studio.screenshot({ path: path.join(OUT, "studio-dropped.png"), fullPage: false });
  ok("拖入长文：识别为原文证据；摘要/原文档位互不覆盖，两份材料齐后可核对");

  await studio.locator("#exampleBtn").click();
  await studio.waitForFunction(() => !document.querySelector("#report").hidden && document.querySelectorAll("#reportList .r-claim").length === 5);
  assert.equal((await studio.locator("#reportTitle").innerText()).trim(), "3 处需核对");
  assert.equal(await studio.locator("#reportList .r-claim.tone-ok").count(), 2);
  assert.equal(await studio.locator("#reportList .r-claim.tone-warn").count(), 3);
  assert.equal(await studio.locator("#reportList .r-claim[open]").count(), 0);
  assert.match(await studio.locator("#reportMeta").innerText(), /示例 · 5 句 · 引文 6\/6/);
  await studio.locator('.r-claim[data-claim-id="c3"] summary').click();
  await studio.locator('#reportList [data-copy-rewrite="c3"]').click();
  await studio.waitForFunction(() => document.querySelector("#toast").textContent.includes("已复制这条改写"));
  assert.ok((await studio.locator("#reportList").innerText()).includes("原文确有这句"));
  await studio.screenshot({ path: path.join(OUT, "studio-report.png"), fullPage: false });
  ok("虚构示例：极简报告，3 处需核对；5 条默认折叠，展开后看原因/原文/改写与复制");

  await studio.locator("#fileInput").setInputFiles(path.resolve("tests/fixtures/synthetic-sleep.docx"));
  await studio.waitForFunction(() => document.querySelector("#intakeLine").innerText.includes("384 字") && document.querySelector("#roleSource").getAttribute("aria-selected") === "true");
  await studio.waitForTimeout(150);
  assert.match(await studio.locator("#intakeLine").innerText(), /原文\s*384 字 · 2 文献 · 2 引文/);
  ok("本地 /api/extract：拖入合成 DOCX，JSZip 直读 OOXML 上标引文 → 2 条参考文献 / 2 个引文标记");

  // Load the five-sentence fictional demo; touching the textarea clears the built-in result,
  // then the same draft goes through the real API-shaped path.
  await studio.locator("#exampleBtn").click();
  await studio.waitForFunction(() => !document.querySelector("#report").hidden && document.querySelector("#reportMeta").textContent.includes("示例"));
  await studio.locator("#roleSummary").click();
  const demoSummaryValue = await studio.locator("#composerText").inputValue();
  await studio.locator("#composerText").fill(`${demoSummaryValue} `);
  await studio.locator("#composerText").fill(demoSummaryValue);
  assert.equal(await studio.locator("#report").isHidden(), true);
  await studio.locator("#settingsBtn").click();
  assert.equal(await studio.locator("#settingsModal").isVisible(), true);
  // Local standalone agent path: DSH official Messages adapter owns the route; the test double receives the prompt.
  await studio.locator("#settingsBase").fill("https://api.deepseek.com");
  await studio.locator("#settingsModel").fill("mock-good");
  await studio.locator("#settingsKey").fill("test-key");
  await studio.locator("#settingsForm button[type=submit]").click();
  assert.equal(await studio.locator("#settingsModal").isHidden(), true);
  assert.equal(await studio.locator("#modelStatus").innerText(), "mock-good");
  await studio.locator("#sendBtn").click();
  await studio.waitForFunction(() => !document.querySelector("#report").hidden && document.querySelector("#reportMeta").textContent.includes("mock-good"), null, { timeout: 20000 });
  assert.equal(await studio.locator("#reportList .r-claim").count(), 5);
  assert.equal(await studio.locator("#reportList .r-claim.tone-ok").count(), 2);
  assert.equal(await studio.locator("#reportList .r-claim.tone-warn").count(), 3);
  assert.match(await studio.locator("#reportMeta").innerText(), /mock-good · .*s · 引文 6\/6/);
  assert.equal((await studio.locator("#reportTitle").innerText()).trim(), "3 处需核对");
  assert.equal(await studio.locator("#agentZone").isVisible(), true);
  assert.match(await studio.locator("#agentTraceSummary").innerText(), /Agent · 2 次工具调用/);
  await studio.locator("#agentTraceSummary").click();
  assert.equal(await studio.locator("#agentTraceList li").count(), 2);
  assert.match(await studio.locator("#agentTraceList").innerText(), /evidence_lens_audit_document/);
  await studio.locator("#agentFollowInput").fill("请再谨慎一点");
  await studio.locator("#agentFollowBtn").click();
  await studio.waitForFunction(() => [...document.querySelectorAll(".agent-msg.is-agent")].some((el) => el.textContent.includes("FAKE_DIALOGUE_OK:")));
  assert.match(await studio.locator(".agent-thread .agent-msg.is-user").innerText(), /请再谨慎一点/);
  assert.match(await studio.locator("#agentTraceSummary").innerText(), /Agent · 3 次工具调用/);
  ok("独立 Agent：内嵌 DSH 内核经多轮会话调用证据镜工具，写出报告，并支持同一会话继续追问");

  await studio.reload({ waitUntil: "networkidle" });
  await studio.locator("#fileInput").setInputFiles(path.resolve("tests/fixtures/synthetic-sleep.docx"));
  await studio.waitForFunction(() => document.querySelector("#roleSummary").getAttribute("aria-selected") === "true" && document.querySelector("#intakeLine").innerText.includes("摘要 2 句"));
  assert.equal((await studio.locator("#roleHint").innerText()).trim(), "就绪");
  assert.match(await studio.locator("#composerText").inputValue(), /This randomized trial included 120 adults/);
  assert.match(await studio.locator("#intakeLine").innerText(), /原文\s+287 字 · 2 文献 · 2 引文/);
  await studio.locator("#roleSource").click();
  assert.equal((await studio.locator("#composerText").inputValue()).includes("Sleep improved by 2 points with the walking program."), false);
  await studio.locator("#sendBtn").click();
  await studio.waitForFunction(() => !document.querySelector("#report").hidden && document.querySelector("#reportMeta").textContent.includes("mock-good"), null, { timeout: 20000 });
  assert.equal((await studio.locator("#composerError").innerText()).includes("还缺摘要"), false);
  ok("拖入论文 DOCX：自动取 Abstract 为待核查摘要，并将摘要从原文证据去掉后直接核查，不再报还缺摘要");
  await studioContext.close();

  const studioMobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const studioMobile = await studioMobileContext.newPage();
  await studioMobile.goto(BASE, { waitUntil: "networkidle" });
  assert.equal(await studioMobile.locator(".evidence-anchor").isVisible(), true);
  assert.ok((await studioMobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
  await studioMobile.screenshot({ path: path.join(OUT, "studio-mobile.png"), fullPage: false });
  await studioMobileContext.close();
  ok("新首页移动端 390px：视觉锚点与对话框可见，无横向溢出");

  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.goto(LEGACY, { waitUntil: "networkidle" });
  await mobile.screenshot({ path: path.join(OUT, "mobile-reader.png"), fullPage: true });
  const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `mobile layout should not overflow horizontally, got ${overflow}px`);
  ok("移动端 390px：无横向溢出，单列阅读");
  await mobile.close();

  const expectedNetworkLogs = consoleErrors.filter(
    (line) =>
      line.includes("Failed to load resource: the server responded with a status of 401") ||
      line.includes("Failed to load resource: the server responded with a status of 400")
  );
  const unexpectedConsoleErrors = consoleErrors.filter((line) => !expectedNetworkLogs.includes(line));
  assert.deepEqual(unexpectedConsoleErrors, [], "no unexpected browser console errors expected");
  ok("整个流程无 JS 异常；仅记录测试中故意触发的 401/400 网络日志");

  await writeFile(
    path.join(OUT, "report.json"),
    JSON.stringify(
      {
        browser: "Chrome",
        base: BASE,
        ...report,
        expectedNetworkConsoleLogs: expectedNetworkLogs,
        unexpectedConsoleErrors
      },
      null,
      2
    )
  );
  console.log(`\nAll ${report.checks.length} checks passed. Report saved to test-results/report.json`);
} catch (error) {
  report.failure = error.message;
  await page.screenshot({ path: path.join(OUT, "failure.png"), fullPage: true }).catch(() => {});
  console.error("\nTEST FAILED:", error);
  console.error("consoleErrors:", consoleErrors);
  await writeFile(path.join(OUT, "report.json"), JSON.stringify({ ...report, consoleErrors }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
