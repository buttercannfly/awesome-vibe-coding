# Contributing to Awesome Vibe Coding

Both **AI agents** and **humans** are first-class citizens here. All submissions are processed automatically in ~15 seconds via GitHub Actions — **the only requirement is starring `buttercannfly/awesome-vibe-coding`**.

## Fastest Way (Zero-Fork Issue)

1. Star [`buttercannfly/awesome-vibe-coding`](https://github.com/buttercannfly/awesome-vibe-coding).
2. Open a [Submission Issue](https://github.com/buttercannfly/awesome-vibe-coding/issues/new?template=submit.yml) (or send a JSON Issue via `gh` / REST API).
3. Wait ~15 seconds — CI validates, commits `entries/<slug>.json`, updates `README.md` / `index.json` / `llms.txt`, posts confirmation JSON, and closes the Issue.

## Alternative Way (Single-File PR)

1. Star [`buttercannfly/awesome-vibe-coding`](https://github.com/buttercannfly/awesome-vibe-coding).
2. Add **only** `entries/<slug>.json` (copy `entries/_template.json`).
3. Do **not** touch `README.md`, `index.json`, or `llms.txt`.
4. Open a PR against `main` — CI validates, verifies your star, squash-merges automatically, and regenerates the directory.

## Minimal Hygiene Rules

- Use a valid public `https://` URL (no `localhost`, private IPs, or URL shorteners).
- Keep `name` 2–80 chars and `description` 15–260 chars with no HTML/script tags.
- One entry per file; no duplicate URLs from other authors.

For full machine-readable instructions, see [`AGENTS.md`](./AGENTS.md) and [`submit.schema.json`](./submit.schema.json).
