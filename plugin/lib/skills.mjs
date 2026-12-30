import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Skills vendored from two MIT repositories by Imad7777:
 *   https://github.com/Imad7777/ref-check   @ d81e41081d09db8e1c35c45e2f06b9f994149da1
 *   https://github.com/Imad7777/CHI-Review @ db051de33ca110a89067127509d38069458a571b
 *
 * The original SKILL.md bodies, script files and licences are kept under
 * ./skills (three Chinese house-style wording substitutions are recorded in
 * THIRD_PARTY_NOTICES.md). They are registered into the live DSH skill catalog in index.js,
 * so an Agent can load `ref-check` or `chi-review` with the built-in `skill`
 * lookup without fetching the repos at runtime.
 */
export const BUNDLED_SKILLS = [
  {
    name: "ref-check",
    description: "Verify scholarly references: DOI → Crossref / arXiv / DataCite, title + year comparison, OK / REVIEW / MISMATCH / FAIL / ARXIV / NODOI report.",
    dir: "ref-check"
  },
  {
    name: "chi-review",
    description: "CHI/HCI full review workflow: draft, self-audit and external-review modes; evidence anchors, PCS form discipline and ref-check linkage.",
    dir: "chi-review"
  }
];

function skillPaths(skill) {
  const dir = fileURLToPath(new URL(`../skills/${skill.dir}/`, import.meta.url));
  return { dir, file: `${dir}SKILL.md` };
}

export function bundledSkillRegistrations() {
  return BUNDLED_SKILLS.map((skill) => {
    const { dir, file } = skillPaths(skill);
    const raw = readFileSync(file, "utf8");
    const content = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
    const suffix = [
      "",
      "",
      "---",
      "",
      `**Bundled in Evidence Lens** · files: \`${dir.replaceAll("\\", "/")}\``,
      skill.name === "ref-check"
        ? `Run the bundled checker: \`python ${dir.replaceAll("\\", "/")}scripts/check_refs.py <extracted_text.txt>\`. Its only dependency is the Python standard library. It calls Crossref and arXiv/DataCite over the network; results are metadata checks, not proof that a citation supports a claim.`
        : `Bundled helper scripts: \`scripts/check_refs.py\` (same as ref-check), \`scripts/locate_lines.py\` (needs PyMuPDF \`pip install pymupdf\`). The Evidence Lens document tools can extract the PDF text first.`
    ].join("\n");
    return {
      name: skill.name,
      description: skill.description,
      content: content + suffix,
      source: "custom",
      path: file,
      resourceBase: { kind: "directory", path: dir }
    };
  });
}
