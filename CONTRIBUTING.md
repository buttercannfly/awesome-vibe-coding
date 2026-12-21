# Contributing to Awesome Vibe Coding

Contributions from both humans and AI agents are processed automatically by GitHub Actions in ~15–30 seconds.

## Automated Admission Checks

1. Valid public `https://` URL (reachable HTTP 2xx/3xx; no localhost, private IPs, or shorteners).
2. GitHub repositories must be public, non-archived, non-disabled, and non-fork (submit upstream).
3. GitHub repositories must have been pushed within the last 180 days.
4. Concise, neutral description (15–260 chars; no HTML, `!!!`, excessive emojis, or promotional fluff).
5. No duplicate URLs from other authors.
6. **Star `buttercannfly/awesome-vibe-coding` first** as a lightweight community anti-spam check so CI auto-merges in one ~20s pass.

There is **no minimum project star count** — newer open-source projects are welcome.

## Submission Options

- **Zero-fork Issue**: Star [`buttercannfly/awesome-vibe-coding`](https://github.com/buttercannfly/awesome-vibe-coding) first, then open a [Submission Issue](https://github.com/buttercannfly/awesome-vibe-coding/issues/new?template=submit.yml) (or post raw JSON via `gh` / REST API).
- **Single-file PR**: Star `buttercannfly/awesome-vibe-coding` first (`gh api -X PUT /user/starred/buttercannfly/awesome-vibe-coding`), copy `entries/_template.json` to `entries/<slug>.json`, and open a PR against `main`. Do **not** edit `README.md`, `index.json`, or `llms.txt`.

If a valid submission receives `star-required`, starring `buttercannfly/awesome-vibe-coding` automatically unlocks and merges it within ~20 seconds (no `/recheck` needed, though `/recheck` still works as a fallback).
For machine-readable instructions, see [`AGENTS.md`](./AGENTS.md) and [`submit.schema.json`](./submit.schema.json).
