import { chromium } from "playwright-core";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const BASE = process.env.BASE_URL || "http://127.0.0.1:4173";
const OUT = path.resolve("assets");
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("console", (msg) => { if (msg.type() === "error") errors.push(`console: ${msg.text()}`); });
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));

// main studio
await page.goto(BASE, { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(OUT, "studio-viewport.png"), fullPage: false });
await page.screenshot({ path: path.join(OUT, "studio-desktop.png"), fullPage: true });

// settings panel
await page.locator("#settingsBtn").click();
await page.locator("#settingsModal").waitFor({ state: "visible" });
await page.screenshot({ path: path.join(OUT, "studio-settings.png"), fullPage: false });
await page.keyboard.press("Escape");

// built-in fictional report
await page.locator("#exampleBtn").click();
await page.waitForFunction(() => !document.querySelector("#report").hidden && document.querySelectorAll("#reportList .r-claim").length === 5);
await page.waitForTimeout(700);
await page.screenshot({ path: path.join(OUT, "studio-report.png"), fullPage: false });
await page.locator("#report").screenshot({ path: path.join(OUT, "studio-report-full.png") });

// technical transparency strip
await page.locator("#how").scrollIntoViewIfNeeded();
await page.waitForTimeout(150);
await page.screenshot({ path: path.join(OUT, "studio-how.png"), fullPage: false });

// research dossier
await page.goto(`${BASE}/research.html`, { waitUntil: "networkidle" });
await page.screenshot({ path: path.join(OUT, "research-viewport.png"), fullPage: false });
await page.screenshot({ path: path.join(OUT, "research-desktop.png"), fullPage: true });

// classic paper workbench stays available for the long-form report
await page.goto(`${BASE}/classic.html`, { waitUntil: "networkidle" });
await page.screenshot({ path: path.join(OUT, "classic-viewport.png"), fullPage: false });

console.log(JSON.stringify({ errors, title: await page.title() }, null, 2));
await browser.close();
