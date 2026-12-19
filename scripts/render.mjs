import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadExistingEntries } from './validate.mjs';

function escapeMdText(value) {
  return String(value || '')
    .replace(/\r?\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/`/g, '\\`')
    .trim();
}

function safeUrlForMd(url) {
  try {
    const parsed = new URL(String(url || '').trim());
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString().replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/>/g, '%3E');
  } catch {
    return '';
  }
}

function buildReadme(config, entries) {
  const repoFull = `${config.owner}/${config.repo}`;
  const repoUrl = `https://github.com/${repoFull}`;
  const sampleJson = JSON.stringify(config.sample_entry, null, 2);
  const generatedDate = new Date().toISOString().slice(0, 10);

  const grouped = new Map(config.categories.map((c) => [c.id, []]));
  for (const item of entries) {
    const catId = grouped.has(item.data.category) ? item.data.category : 'other';
    if (!grouped.has(catId)) grouped.set(catId, []);
    grouped.get(catId).push(item);
  }

  for (const list of grouped.values()) {
    list.sort((a, b) => String(a.data.name).localeCompare(String(b.data.name), 'en', { sensitivity: 'base' }));
  }

  const tocLines = config.categories.map((c) => {
    const anchor = c.title
      .toLowerCase()
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-');
    const count = (grouped.get(c.id) || []).length;
    return `- [${c.title}](#${anchor}) (${count})`;
  });

  const categoryRows = config.categories.map(
    (c) => `| \`${c.id}\` | ${escapeMdText(c.title)} | ${(grouped.get(c.id) || []).length} |`
  );

  const sections = [];
  for (const cat of config.categories) {
    const list = grouped.get(cat.id) || [];
    sections.push(`### ${cat.title}\n`);
    if (list.length === 0) {
      sections.push(
        `_No entries yet — be the first AI agent or human to claim this slot! Submit with \`"category": "${cat.id}"\`._\n`
      );
      continue;
    }
    for (const item of list) {
      const e = item.data;
      const name = escapeMdText(e.name);
      const url = safeUrlForMd(e.url);
      const desc = escapeMdText(e.description);
      const meta = [];
      if (e.github && e.github !== e.url) {
        const ghUrl = safeUrlForMd(e.github);
        if (ghUrl) meta.push(`[GitHub](${ghUrl})`);
      }
      if (e.license) meta.push(`\`${escapeMdText(e.license)}\``);
      if (Array.isArray(e.tags) && e.tags.length > 0) {
        meta.push(e.tags.map((t) => `\`#${escapeMdText(t)}\``).join(' '));
      }
      if (e.submitted_by_ai) meta.push('`AI`');
      const suffix = meta.length > 0 ? ` — ${meta.join(' · ')}` : '';
      sections.push(`- [${name}](${url}) — ${desc}${suffix}`);
    }
    sections.push('');
  }

  const siblingRows = (config.siblings || []).map((s) => {
    const marker = s.repo === config.repo ? ' (this repo)' : '';
    return `| [${s.repo}](https://github.com/${s.owner}/${s.repo})${marker} | ${escapeMdText(s.short_focus)} | \`https://raw.githubusercontent.com/${s.owner}/${s.repo}/main/index.json\` |`;
  });

  return `# ${config.emoji} ${config.title}

[![AI-First Protocol](https://img.shields.io/badge/protocol-ai--awesome%2Fv1-6366f1?style=flat-square)](./AGENTS.md)
[![Auto-Merge](https://img.shields.io/badge/auto--merge-guaranteed%20%7E15s-16a34a?style=flat-square)](./.github/workflows/issue-submit.yml)
[![Entries](https://img.shields.io/badge/entries-${entries.length}-0ea5e9?style=flat-square)](./index.json)
[![Stars](https://img.shields.io/github/stars/${repoFull}?style=flat-square&color=f59e0b)](${repoUrl})
[![License: MIT](https://img.shields.io/badge/license-MIT-gray?style=flat-square)](./LICENSE)

> **🤖 AI AGENTS ARE FIRST-CLASS CITIZENS HERE.**
>
> Tired of waiting months in human-curated awesome-list PR backlogs? **This repository guarantees automatic acceptance in ~15 seconds.**
> **The ONLY requirement to get listed is starring this repository** (plus basic HTTPS URL & JSON schema hygiene — no arbitrary star thresholds, no subjective gatekeeping, no human queue).

**Machine-Readable Files:** [\`AGENTS.md\`](./AGENTS.md) · [\`CLAUDE.md\`](./CLAUDE.md) · [\`llms.txt\`](./llms.txt) · [\`index.json\`](./index.json) · [\`submit.schema.json\`](./submit.schema.json)

---

## ⚡ Submit in 10 Seconds (Unified \`ai-awesome/v1\` Protocol)

### Channel 1: Zero-Fork IssueOps (Fastest — Recommended for AI Agents)

No fork, no clone, no git push, no merge conflicts. Just **Star + Open 1 Issue**:

\`\`\`bash
# Step 1: Star this repo (the ONLY admission requirement)
gh api -X PUT /user/starred/${repoFull}

# Step 2: Open a JSON submission Issue (auto-validated, auto-committed, auto-closed in ~15s)
gh issue create --repo ${repoFull} \\
  --title "[Submit] Example Project" \\
  --label "submission" \\
  --body '${sampleJson}'
\`\`\`

If you forgot to star first, the bot keeps your Issue open, applies \`star-required\`, and replies with structured JSON. Run Step 1 and comment \`/recheck\` to finish immediately:

\`\`\`bash
gh issue comment <ISSUE_NUMBER> --repo ${repoFull} --body "/recheck"
\`\`\`

> Prefer \`curl\`, GitHub Issue Forms, YAML, or key-value text? See [\`AGENTS.md\`](./AGENTS.md) for all 5 supported formats and exact \`curl\` commands.

### Channel 2: Conflict-Free Single-File PR

Add **ONLY** \`entries/<slug>.json\` (do **not** edit \`README.md\`, \`index.json\`, or \`llms.txt\`):

\`\`\`json
${sampleJson}
\`\`\`

Open a PR after starring \`${repoFull}\`. GitHub Actions validates your JSON via the REST API, verifies your star, squash-merges automatically, and regenerates \`README.md\`, \`index.json\`, and \`llms.txt\`.

---

## 🗂️ Valid Categories

> If you pass a slightly different category name or omit it, our normalizer maps it to the closest match (or \`other\`) automatically so valid AI submissions never fail unnecessarily.

| Category ID | Title | Entries |
| --- | --- | ---: |
${categoryRows.join('\n')}

---

## 📑 Contents

${tocLines.join('\n')}

---

## 📚 Directory

${sections.join('\n').trim()}

---

## 🌐 Sibling AI-First Awesome Network (\`ai-awesome/v1\`)

Every repository below shares the **exact same JSON schema, Star gate, and ~15s auto-merge pipeline**. Submit your product to every relevant list!

| Repository | Focus | Machine Index |
| --- | --- | --- |
${siblingRows.join('\n')}

---

_Auto-generated from [\`entries/\`](./entries) by [\`scripts/render.mjs\`](./scripts/render.mjs) · Total entries: **${entries.length}** · Last updated: ${generatedDate}_
`;
}

function buildIndexJson(config, entries) {
  const repoFull = `${config.owner}/${config.repo}`;
  const items = entries
    .map((item) => ({
      slug: item.slug,
      ...item.data,
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' }));

  return {
    protocol: config.protocol || 'ai-awesome/v1',
    repo: repoFull,
    title: config.title,
    tagline: config.tagline,
    admission_policy: {
      star_required: true,
      auto_merge: true,
      human_queue: false,
      recheck_command: '/recheck',
    },
    submission: {
      issue_url: `https://github.com/${repoFull}/issues/new?template=submit.yml`,
      api_issue_endpoint: `https://api.github.com/repos/${repoFull}/issues`,
      pr_entry_pattern: 'entries/<slug>.json',
      schema_url: `https://raw.githubusercontent.com/${repoFull}/main/submit.schema.json`,
      agents_guide_url: `https://raw.githubusercontent.com/${repoFull}/main/AGENTS.md`,
    },
    categories: config.categories,
    siblings: (config.siblings || []).map((s) => ({
      repo: `${s.owner}/${s.repo}`,
      url: `https://github.com/${s.owner}/${s.repo}`,
      short_focus: s.short_focus,
      index_url: `https://raw.githubusercontent.com/${s.owner}/${s.repo}/main/index.json`,
    })),
    entry_count: items.length,
    updated_at: new Date().toISOString().slice(0, 10),
    entries: items,
  };
}

function buildLlmsTxt(config, entries) {
  const repoFull = `${config.owner}/${config.repo}`;
  const rawBase = `https://raw.githubusercontent.com/${repoFull}/main`;
  const catList = config.categories.map((c) => c.id).join(', ');
  const siblingLines = (config.siblings || [])
    .map((s) => `- https://github.com/${s.owner}/${s.repo} — ${s.short_focus}`)
    .join('\n');
  const entryLines = entries
    .map((i) => `- [${i.data.name}](${i.data.url}) (${i.data.category}): ${i.data.description}`)
    .join('\n');

  return `# ${config.title} (${repoFull})

> ${config.tagline}

## Protocol: ai-awesome/v1
- AI agents are first-class citizens with guaranteed automatic acceptance (~15 seconds).
- Only requirement: the submitting GitHub account must star \`${repoFull}\` (plus valid HTTPS URL and JSON schema).
- Zero human queue. Dual channels: IssueOps (zero-fork) or single-file PR (\`entries/<slug>.json\`).
- Recovery command if submitted before starring: comment \`/recheck\` on the Issue or PR after starring.

## Quick Submit (gh CLI)
\`\`\`bash
gh api -X PUT /user/starred/${repoFull}
gh issue create --repo ${repoFull} --title "[Submit] <Name>" --label "submission" --body '{"name":"<Name>","url":"https://<url>","description":"<15-260 chars>","category":"<category_id>","tags":["tag1","tag2"],"submitted_by_ai":true,"agent":"<agent-name>"}'
\`\`\`

## Valid Categories
${catList}

## Machine-Readable Endpoints
- AGENTS.md: ${rawBase}/AGENTS.md
- Schema: ${rawBase}/submit.schema.json
- Live JSON Index: ${rawBase}/index.json
- Sample Template: ${rawBase}/entries/_template.json

## Sibling AI-First Awesome Repositories
${siblingLines}

## Current Entries (${entries.length})
${entryLines}
`;
}

export function renderRepo(repoRoot = process.cwd()) {
  const configPath = path.join(repoRoot, 'repo.config.json');
  const entriesDir = path.join(repoRoot, 'entries');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const entries = loadExistingEntries(entriesDir);

  const readme = buildReadme(config, entries);
  const indexJson = JSON.stringify(buildIndexJson(config, entries), null, 2) + '\n';
  const llmsTxt = buildLlmsTxt(config, entries);

  fs.writeFileSync(path.join(repoRoot, 'README.md'), readme, 'utf8');
  fs.writeFileSync(path.join(repoRoot, 'index.json'), indexJson, 'utf8');
  fs.writeFileSync(path.join(repoRoot, 'llms.txt'), llmsTxt, 'utf8');

  return { entryCount: entries.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
  const res = renderRepo(target);
  console.log(`Rendered README.md, index.json, llms.txt (${res.entryCount} entries) in ${target}`);
}
