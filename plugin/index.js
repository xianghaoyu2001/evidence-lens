/**
 * Evidence Lens — DSH host plugin.
 *
 * It registers four tools on the current DSH profile. It reads original
 * DOCX/PDF documents directly (OOXML / pdfjs text layer), and uses the
 * configured DSH LLM route (pi-ai adapter in this profile) for summarisation
 * and evidence-sufficiency auditing. No API key is embedded in this package.
 */
import { buildEvidenceLensTools } from "./lib/tools.mjs";
import { bundledSkillRegistrations } from "./lib/skills.mjs";

export const name = "evidence-lens";
export const inject = ["tools"];

export function apply(ctx, config = {}) {
  const disposers = [];
  const tools = buildEvidenceLensTools(ctx, config);
  for (const tool of tools) disposers.push(ctx.tools.register(tool));
  const skills = typeof ctx.get === "function" ? ctx.get("skills") : undefined;
  if (skills && typeof skills.register === "function") {
    for (const skill of bundledSkillRegistrations()) disposers.push(skills.register(skill));
  }
  if (typeof ctx.on === "function") {
    ctx.on("dispose", () => {
      for (const dispose of disposers) {
        try { dispose(); } catch { /* disposal is best effort */ }
      }
    });
  }
}

export { buildEvidenceLensTools } from "./lib/tools.mjs";
export { parseDocx } from "./lib/docx.mjs";
export { parsePdf } from "./lib/pdf.mjs";
export { postProcessAudit, splitSummary, statusCounts } from "./lib/audit.mjs";
