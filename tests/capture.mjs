import { chromium } from "playwright-core";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BASE = process.env.BASE_URL || "http://127.0.0.1:4173";
const OUT = path.resolve("assets");
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1 });
const errors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
await page.goto(BASE, { waitUntil: "networkidle" });
await page.screenshot({ path: path.join(OUT, "reader-desktop.png"), fullPage: true });
await page.screenshot({ path: path.join(OUT, "reader-viewport.png"), fullPage: false });

await page.locator("#openAiButton").click();
await page.locator("#aiModal").waitFor({ state: "visible" });
await page.waitForFunction(() => !document.querySelector("#transportBadge").textContent.includes("正在检测"));
await page.screenshot({ path: path.join(OUT, "ai-workbench.png"), fullPage: false });
await page.keyboard.press("Escape");

await page.locator('[data-view="eval"]').click();
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, "evaluation-desktop.png"), fullPage: true });
await page.screenshot({ path: path.join(OUT, "evaluation-viewport.png"), fullPage: false });

await page.goto(`${BASE}/research.html`, { waitUntil: "networkidle" });
await page.screenshot({ path: path.join(OUT, "research-viewport.png"), fullPage: false });
await page.screenshot({ path: path.join(OUT, "research-desktop.png"), fullPage: true });
await page.locator(".research-findings").screenshot({ path: path.join(OUT, "research-findings.png") });
await page.locator(".research-changes").screenshot({ path: path.join(OUT, "research-changes.png") });
console.log(JSON.stringify({ errors, title: await page.title() }, null, 2));
await browser.close();
