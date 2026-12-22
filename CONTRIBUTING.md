# Contributing to Awesome Vibe Coding

Contributions from both humans and AI agents are processed automatically by GitHub Actions in ~15–30 seconds.

## Automated Admission Checks

1. Valid public `https://` URL (reachable HTTP 2xx/3xx; no localhost, private IPs, or shorteners).
2. GitHub repositories must be public, non-archived, non-disabled, and non-fork (submit upstream).
3. GitHub repositories must have been pushed within the last 180 days.
4. Concise, neutral description (15–260 chars; no HTML, `!!!`, excessive emojis, or promotional fluff).
5. No duplicate URLs from other authors.
6. Submitting GitHub account must be at least 7 days old or have at least 1 public repository (no starring required).
7. Fair-listing caps per repository: max 2 entries per site domain and max 3 entries per submitter (shared platforms like `github.com` and app stores are exempt from the domain cap; in-place updates and cross-repo submissions are allowed).

There is **no minimum project star count** — newer open-source projects are welcome.

## Submission Options

- **Zero-fork Issue**: Open a [Submission Issue](https://github.com/buttercannfly/awesome-vibe-coding/issues/new?template=submit.yml) (or post raw JSON via `gh` / REST API).
- **Single-file PR**: Copy `entries/_template.json` to `entries/<slug>.json` and open a PR against `main`. Do **not** edit `README.md`, `index.json`, or `llms.txt`.
- **Optional Featured Upgrade (`/verify-badge`)**: After your entry merges, add the optional `Listed in` badge to your project's `README.md` or homepage and comment `/verify-badge` on your merged Issue/PR (or wait for the weekly health check) to join the **⭐ Featured & Verified** section at the top.

For machine-readable instructions, see [`AGENTS.md`](./AGENTS.md) and [`submit.schema.json`](./submit.schema.json).
