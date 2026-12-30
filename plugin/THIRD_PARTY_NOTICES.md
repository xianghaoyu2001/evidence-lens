# Third-party skills bundled in dsh-evidence-lens

Two Agent Skills are vendored for offline availability and registered in the live DSH skill catalog by `lib/skills.mjs`.

## ref-check

- Repository: https://github.com/Imad7777/ref-check
- Pinned commit: `d81e41081d09db8e1c35c45e2f06b9f994149da1`
- Bundled files: `skills/ref-check/SKILL.md`, `skills/ref-check/scripts/check_refs.py`, `requirements.txt`, `LICENSE`, `UPSTREAM_README.md`
- Copyright (c) 2026 Imad7777, MIT License (full text in `skills/ref-check/LICENSE`).
- Use here: `evidence_lens_ref_check` runs the original `check_refs.py` against the reference entries extracted from the source document. We add only the host wrapper (`lib/refcheck.mjs`) and this provenance note. The skill body also gets a short footer with its bundled path.

## CHI-Review / chi-review

- Repository: https://github.com/Imad7777/CHI-Review
- Pinned commit: `db051de33ca110a89067127509d38069458a571b`
- Bundled files: `skills/chi-review/SKILL.md`, `scripts/check_refs.py`, `scripts/locate_lines.py`, `requirements.txt`, `LICENSE`, `UPSTREAM_README.md`
- Copyright (c) 2026 Imad7777, MIT License (full text in `skills/chi-review/LICENSE`).
- Use here: registered as the `chi-review` Agent Skill with a footer naming the bundled directory and script path. For this project's Chinese house style, three occurrences of previously forbidden wording were replaced with equivalent terms ("上限"/"适用范围说明"); instruction meaning is unchanged. One matching wording in the upstream README was also changed. `locate_lines.py` requires `pymupdf>=1.24`; `check_refs.py` uses only the Python standard library.

The upstream skill text and scripts remain the work of their author. Evidence Lens's additions are the runtime registration and the `evidence_lens_ref_check` adapter.
