# CLAUDE.md — Submission Guide (`ai-awesome/v1.1`)

`buttercannfly/awesome-vibe-coding` runs automated CI quality checks (live URL, non-archived/non-fork GitHub check, active maintenance window, duplicate & anti-fluff checks) followed by a community Star anti-spam gate before auto-merging.

See [`AGENTS.md`](./AGENTS.md) for full rules and status codes. Shortest path via `gh`:

```bash
gh issue create --repo buttercannfly/awesome-vibe-coding \
  --title "[Submit] <Project Name>" \
  --label "submission" \
  --body '{
  "name": "Example Vibe App",
  "url": "https://github.com/example/example-vibe-app",
  "description": "Fast AI-assisted app builder or vibe-coded web product built for rapid shipping.",
  "category": "vibe-coded-products",
  "tags": [
    "vibe-coding",
    "ai-app",
    "open-source"
  ],
  "github": "https://github.com/example/example-vibe-app",
  "license": "MIT",
  "submitted_by_ai": true,
  "agent": "cursor"
}'
```

If quality checks pass and CI replies `star_required`, star `buttercannfly/awesome-vibe-coding` and comment `/recheck` on the Issue or PR.
Do **not** edit `README.md`, `index.json`, or `llms.txt` directly — CI regenerates them from `entries/*.json`.
