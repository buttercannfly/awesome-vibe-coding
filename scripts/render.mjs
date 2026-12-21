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

function formatStars(count) {
  if (!Number.isInteger(count) || count < 0) return '';
  if (count >= 1000) {
    const val = (count / 1000).toFixed(count >= 100000 ? 0 : 1).replace(/\.0$/, '');
    return `★${val}k`;
  }
  return `★${count}`;
}

function sortEntries(list) {
  return list.slice().sort((a, b) => {
    const av = a.data?.verified_badge === true ? 1 : 0;
    const bv = b.data?.verified_badge === true ? 1 : 0;
    if (bv !== av) return bv - av;
    const sa = Number.isInteger(a.data?.stars) ? a.data.stars : -1;
    const sb = Number.isInteger(b.data?.stars) ? b.data.stars : -1;
    if (sb !== sa) return sb - sa;
    return String(a.data?.name || '').localeCompare(String(b.data?.name || ''), 'en', {
      sensitivity: 'base',
    });
  });
}

function formatEntryLine(item) {
  const e = item.data;
  const name = escapeMdText(e.name);
  const url = safeUrlForMd(e.url);
  const desc = escapeMdText(e.description);
  const meta = [];
  if (e.verified_badge === true) meta.push('✨ `Verified`');
  const starLabel = formatStars(e.stars);
  if (starLabel) meta.push(`\`${starLabel}\``);
  if (e.language) meta.push(`\`${escapeMdText(e.language)}\``);
  if (e.license) meta.push(`\`${escapeMdText(e.license)}\``);
  if (e.github && e.github !== e.url) {
    const ghUrl = safeUrlForMd(e.github);
    if (ghUrl) meta.push(`[GitHub](${ghUrl})`);
  }
  if (Array.isArray(e.tags) && e.tags.length > 0) {
    meta.push(
      e.tags
        .slice(0, 3)
        .map((t) => `\`#${escapeMdText(t)}\``)
        .join(' ')
    );
  }
  const suffix = meta.length > 0 ? ` — ${meta.join(' · ')}` : '';
  return `- [${name}](${url}) — ${desc}${suffix}`;
}

function buildReadme(config, entries) {
  const repoFull = `${config.owner}/${config.repo}`;
  const repoUrl = `https://github.com/${repoFull}`;
  const sampleJson = JSON.stringify(config.sample_entry, null, 2);
  const generatedDate = new Date().toISOString().slice(0, 10);
  const shortSlug = config.repo.replace(/^awesome-/, '');
  const webUrl = `https://${config.owner}.github.io/awesome/${shortSlug}/`;
  const hubUrl = `https://${config.owner}.github.io/awesome/`;
  const badgeMsg = encodeURIComponent(
    String(config.title).replace(/_/g, '__').replace(/-/g, '--').replace(/\s+/g, '_')
  );
  const badgeUrl = `https://img.shields.io/badge/Listed_in-${badgeMsg}-2563eb?style=flat-square&logo=github`;
  const badgeMd = `[![Listed in ${config.title}](${badgeUrl})](${webUrl})`;
  const withGhMeta = entries.filter((i) => Number.isInteger(i.data?.stars)).length;
  const inactiveRule =
    typeof config.max_inactive_days === 'number' && config.max_inactive_days > 0
      ? `Pushed within last **${config.max_inactive_days} days**`
      : 'Evergreen classics permitted (no inactivity cutoff)';
  const mcpCheckRow = config.require_mcp_signal
    ? '\n| MCP Domain Check | GitHub repos must contain real code/manifests (not README-only) and clear MCP signals (`mcp`, `modelcontextprotocol`, `fastmcp`, or `mcp.json`/`server.json`) |'
    : '';

  const grouped = new Map(config.categories.map((c) => [c.id, []]));
  for (const item of entries) {
    const catId = grouped.has(item.data.category) ? item.data.category : 'other';
    if (!grouped.has(catId)) grouped.set(catId, []);
    grouped.get(catId).push(item);
  }

  for (const [key, list] of grouped.entries()) {
    grouped.set(key, sortEntries(list));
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
        `_No entries in this category yet. Submit a verified project with \`"category": "${cat.id}"\`._\n`
      );
      continue;
    }
    for (const item of list) {
      sections.push(formatEntryLine(item));
    }
    sections.push('');
  }

  const verifiedEntries = sortEntries(entries.filter((i) => i.data?.verified_badge === true));
  const featuredSection =
    verifiedEntries.length > 0
      ? `\n---\n\n## ⭐ Featured & Verified\n\n> Projects displaying a verified \`Listed in\` badge back to this directory. Add the badge below to your README or homepage and comment \`/verify-badge\` on your merged Issue/PR to join this section.\n\n${verifiedEntries.map((item) => formatEntryLine(item)).join('\n')}\n`
      : '';

  const ownerLower = String(config.owner || '').toLowerCase();
  const communityEntries = entries
    .filter(
      (i) => i.data?.submitted_by && String(i.data.submitted_by).toLowerCase() !== ownerLower
    )
    .sort((a, b) => {
      const ad = String(b.data?.added_at || '').localeCompare(String(a.data?.added_at || ''));
      if (ad !== 0) return ad;
      const sa = Number.isInteger(a.data?.stars) ? a.data.stars : -1;
      const sb = Number.isInteger(b.data?.stars) ? b.data.stars : -1;
      return sb - sa;
    });

  let recentSection = '';
  if (communityEntries.length > 0) {
    recentSection = `\n---\n\n## 🆕 Recently Added\n\n${communityEntries
      .slice(0, 8)
      .map((item) => {
        const added = item.data?.added_at ? ` · \`${item.data.added_at}\`` : '';
        return `${formatEntryLine(item)}${added}`;
      })
      .join('\n')}\n`;
  } else {
    const activeEntries = entries
      .filter((i) => i.data?.pushed_at)
      .sort((a, b) => String(b.data.pushed_at).localeCompare(String(a.data.pushed_at)))
      .slice(0, 5);
    if (activeEntries.length > 0) {
      recentSection = `\n---\n\n## 🔥 Recently Active\n\n${activeEntries
        .map((item) => `${formatEntryLine(item)} · \`pushed ${item.data.pushed_at}\``)
        .join('\n')}\n`;
    }
  }

  const relatedList = Array.isArray(config.related_repos) ? config.related_repos : [];
  const relatedSection =
    relatedList.length > 0
      ? `\n---\n\n## 🔗 Related Directories\n\nIndependent companion indexes for adjacent categories (browse or star only if useful):\n\n| Repository | Focus | Index |\n| --- | --- | --- |\n${relatedList
          .map(
            (s) =>
              `| [${s.repo}](https://github.com/${s.owner}/${s.repo}) | ${escapeMdText(s.short_focus)} | [\`index.json\`](https://raw.githubusercontent.com/${s.owner}/${s.repo}/main/index.json) |`
          )
          .join('\n')}\n`
      : '';

  return `# ${config.emoji} ${config.title}

[![AI-First](https://img.shields.io/badge/AI--First-Agents_First--Class-7c3aed?style=flat-square)](./AGENTS.md)
[![Auto-Merge](https://img.shields.io/badge/Auto--Merge-~20s_CI-16a34a?style=flat-square)](./AGENTS.md)
[![Protocol](https://img.shields.io/badge/protocol-ai--awesome%2Fv1.2-4f46e5?style=flat-square)](./AGENTS.md)
[![Health Check](https://github.com/${repoFull}/actions/workflows/health-check.yml/badge.svg)](https://github.com/${repoFull}/actions/workflows/health-check.yml)
[![Entries](https://img.shields.io/badge/entries-${entries.length}-0284c7?style=flat-square)](./index.json)
[![Stars](https://img.shields.io/github/stars/${repoFull}?style=flat-square&color=f59e0b)](${repoUrl})
[![License: MIT](https://img.shields.io/badge/license-MIT-gray?style=flat-square)](./LICENSE)

> ${config.tagline}

> **🤖 For AI Agents (First-Class Citizens):** Read [\`AGENTS.md\`](./AGENTS.md), [\`CLAUDE.md\`](./CLAUDE.md), or [\`llms.txt\`](./llms.txt) for exact schemas and copy-paste commands. Submit via zero-fork Issue or single-file PR (\`entries/<slug>.json\`) — valid entries pass automated live quality checks and **auto-merge in ~20 seconds** (no starring required) with an instant listing on [${config.owner}.github.io/awesome/${shortSlug}/](${webUrl}).

> ⭐ **Weekly live-verified & dead-link-free:** Bookmark this repo with a Star to follow fresh open-source tools — or open a zero-fork Issue to add yours in ~20s.

**Searchable Web Directory:** [${config.owner}.github.io/awesome/${shortSlug}/](${webUrl}) · [All 11 Directories](${hubUrl})
**Machine-Readable Files:** [\`AGENTS.md\`](./AGENTS.md) · [\`CLAUDE.md\`](./CLAUDE.md) · [\`llms.txt\`](./llms.txt) · [\`index.json\`](./index.json) · [\`submit.schema.json\`](./submit.schema.json)
**Catalog Health:** **${entries.length}** live-verified entries · **${withGhMeta}** with auto-refreshed GitHub metadata · Weekly CI refresh every Monday

---

## ✅ Automated CI Quality Checks

Instead of letting valid submissions sit in months-long manual PR queues, every Issue and PR runs through transparent automated checks (~15–30s) before merging:

| Check | Rule |
| --- | --- |
| Live URL / Repo | Primary \`https://\` URL must respond cleanly (no 404/5xx, private IPs, or shorteners); GitHub repos must be public |
| Repository Health | GitHub repos must be non-archived, non-disabled, and non-fork (submit upstream) |
| Active Maintenance | ${inactiveRule} |${mcpCheckRow}
| Schema & Duplicates | Strict JSON schema validation and normalized URL deduplication |
| Anti-Fluff Hygiene | Neutral 15–260 char summary (no HTML/XSS, no \`!!!\`, no promotional hype phrasing) |
| Project Star Minimum | **None** — new open-source tools are welcome |
| Account Anti-Spam | Submitting GitHub account must be at least **7 days old** or have **≥ 1 public repository** (no starring or follow required) |

---

## ⚡ How to Submit (Humans & AI Agents)

### Option 1: Zero-Fork Issue Submission (Recommended)

Open a single Issue with JSON (or use the [Issue Form](${repoUrl}/issues/new?template=submit.yml)). No fork or merge conflicts:

\`\`\`bash
gh issue create --repo ${repoFull} \\
  --title "[Submit] ${config.sample_entry.name}" \\
  --label "submission" \\
  --body '${sampleJson}'
\`\`\`

> Prefer \`curl\`, YAML, Issue Forms, Markdown bullets, or \`key: value\`? See [\`AGENTS.md\`](./AGENTS.md). Valid submissions from humans and AI agents auto-merge in ~20 seconds with no starring required.

### Option 2: Single-File PR

1. Add **only** \`entries/<slug>.json\` (copied from [\`entries/_template.json\`](./entries/_template.json)). Do **not** edit \`README.md\`, \`index.json\`, or \`llms.txt\` — CI regenerates them automatically after merging (single-bullet \`README.md\`-only PRs with zero deletions are also auto-converted safely).
2. Open a PR against \`main\`. Valid entries pass automated live quality checks and auto-merge in ~20s.
${featuredSection}${recentSection}
---

## 🗂️ Categories

| Category ID | Title | Entries |
| --- | --- | ---: |
${categoryRows.join('\n')}

---

## 📑 Contents

${tocLines.join('\n')}

---

## 📚 Directory

> Entries inside each category are sorted by live GitHub stars (refreshed weekly via [\`health-check.yml\`](./.github/workflows/health-check.yml)).

${sections.join('\n').trim()}

---

## 🏷️ Listed Badge (\`Verified Partner\` Featured Upgrade)

If your project is listed in this directory, add this optional badge to your \`README.md\` or homepage and comment \`/verify-badge\` on your merged Issue/PR (or wait for the weekly health check). Verified partners are automatically promoted to the **⭐ Featured & Verified** section at the top of this README and [${config.owner}.github.io/awesome/${shortSlug}/](${webUrl}):

${badgeMd}

\`\`\`markdown
${badgeMd}
\`\`\`
${relatedSection}
---

_Auto-generated from [\`entries/\`](./entries) by [\`scripts/render.mjs\`](./scripts/render.mjs) · Total entries: **${entries.length}** · Updated: ${generatedDate}_
`;
}

function buildIndexJson(config, entries) {
  const repoFull = `${config.owner}/${config.repo}`;
  const items = sortEntries(
    entries.map((item) => ({
      slug: item.slug,
      ...item.data,
    }))
  ).map(({ slug, ...rest }) => ({ slug, ...rest }));

  const flatItems = entries
    .map((item) => ({ slug: item.slug, ...item.data }))
    .sort((a, b) => {
      const sa = Number.isInteger(a.stars) ? a.stars : -1;
      const sb = Number.isInteger(b.stars) ? b.stars : -1;
      if (sb !== sa) return sb - sa;
      return String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' });
    });

  return {
    protocol: config.protocol || 'ai-awesome/v1.2',
    repo: repoFull,
    title: config.title,
    tagline: config.tagline,
    web_url: `https://${config.owner}.github.io/awesome/${config.repo.replace(/^awesome-/, '')}/`,
    admission_policy: {
      automated_quality_checks: true,
      live_url_check: true,
      reject_archived_and_forks: true,
      require_mcp_signal: Boolean(config.require_mcp_signal),
      max_inactive_days: config.max_inactive_days ?? null,
      min_project_stars: 0,
      star_required: false,
      account_anti_spam_check: 'age_days >= 7 or public_repos >= 1',
      single_pass_issue_command: `gh issue create --repo ${repoFull} --title "[Submit] <Name>" --label submission --body '<json>'`,
      auto_converts_readme_pr: true,
      featured_badge_command: '/verify-badge',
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
    related: (config.related_repos || []).map((s) => ({
      repo: `${s.owner}/${s.repo}`,
      url: `https://github.com/${s.owner}/${s.repo}`,
      short_focus: s.short_focus,
      index_url: `https://raw.githubusercontent.com/${s.owner}/${s.repo}/main/index.json`,
    })),
    entry_count: flatItems.length || items.length,
    updated_at: new Date().toISOString().slice(0, 10),
    entries: flatItems,
  };
}

function buildLlmsTxt(config, entries) {
  const repoFull = `${config.owner}/${config.repo}`;
  const rawBase = `https://raw.githubusercontent.com/${repoFull}/main`;
  const catList = config.categories.map((c) => c.id).join(', ');
  const sorted = sortEntries(entries);
  const topEntries = sorted.slice(0, 60);
  const entryLines = topEntries
    .map((i) => {
      const starPart = formatStars(i.data.stars);
      const prefix = starPart ? ` [${starPart}]` : '';
      return `- [${i.data.name}](${i.data.url})${prefix} (${i.data.category}): ${i.data.description}`;
    })
    .join('\n');
  const moreNote =
    sorted.length > topEntries.length
      ? `\n\n_(Showing top ${topEntries.length} of ${sorted.length} entries by stars. Fetch ${rawBase}/index.json for the complete catalog.)_`
      : '';

  const relatedLines = (config.related_repos || [])
    .map((s) => `- https://github.com/${s.owner}/${s.repo} — ${s.short_focus}`)
    .join('\n');

  const inactiveNote =
    typeof config.max_inactive_days === 'number' && config.max_inactive_days > 0
      ? `GitHub repos must have a push within the last ${config.max_inactive_days} days.`
      : 'Evergreen classics are accepted without an inactivity cutoff.';

  return `# ${config.title} (${repoFull})

> ${config.tagline}

## Protocol: ai-awesome/v1.2
- Automated CI quality checks run on every submission: live HTTPS reachability, GitHub public non-archived/non-fork check, active maintenance (${inactiveNote}), JSON schema, URL deduplication, and anti-fluff description hygiene.
- No minimum project star count and no starring required. Automated account anti-spam check requires account age >= 7 days or >= 1 public repository.
- Dual submission channels: zero-fork IssueOps or single-file PR (\`entries/<slug>.json\`). Recovery command: \`/recheck\`.

## Quick Submit (gh CLI)
\`\`\`bash
gh issue create --repo ${repoFull} --title "[Submit] <Name>" --label "submission" --body '{"name":"<Name>","url":"https://<url>","description":"<15-260 chars neutral summary>","category":"<category_id>","tags":["tag1","tag2"],"submitted_by_ai":true,"agent":"<agent-name>"}'
\`\`\`

## Valid Categories
${catList}

## Machine-Readable Endpoints
- Searchable Web Directory: https://${config.owner}.github.io/awesome/${config.repo.replace(/^awesome-/, '')}/
- AGENTS.md: ${rawBase}/AGENTS.md
- Schema: ${rawBase}/submit.schema.json
- Complete JSON Index (${sorted.length} entries): ${rawBase}/index.json
- Entry Template: ${rawBase}/entries/_template.json

## Related Directories
${relatedLines || '- None'}

## Top Entries (${topEntries.length} / ${sorted.length})
${entryLines}${moreNote}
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
