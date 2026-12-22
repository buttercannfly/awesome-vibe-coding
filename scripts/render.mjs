import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadExistingEntries } from './validate.mjs';

const DEFAULT_REMOTE_MCP_URL = 'https://awesome-directory-mcp.aipexassistant.workers.dev/mcp';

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

function isRemoteMcpEntry(data) {
  const url = String(data?.url || '').trim();
  if (/^https:\/\/github\.com\//i.test(url)) return false;
  if (/\/(mcp|sse)(\/|$)/i.test(url)) return true;
  return data?.category === 'remote-mcp' && Boolean(url);
}

function makeAnchor(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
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

function formatEntryLine(item, extraMeta = []) {
  const e = item.data;
  const name = escapeMdText(e.name);
  const url = safeUrlForMd(e.url);
  const desc = escapeMdText(e.description);
  const meta = [];
  if (e.verified_badge === true) meta.push('✨ `Verified`');
  if (isRemoteMcpEntry(e)) meta.push('`Remote MCP`');
  const starLabel = formatStars(e.stars);
  if (starLabel) meta.push(`\`${starLabel}\``);
  if (Number.isInteger(e.stars_delta_7d) && e.stars_delta_7d > 0) {
    meta.push(`\`+${e.stars_delta_7d} ★/7d\``);
  }
  if (e.language) meta.push(`\`${escapeMdText(e.language)}\``);
  if (e.license) meta.push(`\`${escapeMdText(e.license)}\``);
  if (e.github && e.github !== e.url) {
    const ghUrl = safeUrlForMd(e.github);
    if (ghUrl) meta.push(`[GitHub](${ghUrl})`);
  }
  for (const m of extraMeta) {
    if (m) meta.push(m);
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
  const feedUrl = `${hubUrl}${shortSlug}/feed.xml`;
  const remoteMcpUrl = config.remote_mcp_url || DEFAULT_REMOTE_MCP_URL;
  const heroTagline = config.consumer_tagline || config.tagline;

  const badgeMsg = encodeURIComponent(
    String(config.title).replace(/_/g, '__').replace(/-/g, '--').replace(/\s+/g, '_')
  );
  const badgeUrl = `https://img.shields.io/badge/Live_Verified-${badgeMsg}-16a34a?style=flat-square&logo=github`;
  const badgeMd = `[![Live-Verified in ${config.title}](${badgeUrl})](${webUrl})`;

  const activeEntries = entries.filter((i) => i.data?.health_status !== 'stale');
  const staleEntries = entries.filter((i) => i.data?.health_status === 'stale');
  const withGhMeta = activeEntries.filter((i) => Number.isInteger(i.data?.stars)).length;

  const inactiveRule =
    typeof config.max_inactive_days === 'number' && config.max_inactive_days > 0
      ? `Pushed within last **${config.max_inactive_days} days**`
      : 'Evergreen classics permitted (no inactivity cutoff)';
  const mcpCheckRow = config.require_mcp_signal
    ? '\n| MCP Domain Check | GitHub repos must contain real code/manifests and clear MCP signals (`mcp`, `modelcontextprotocol`, `fastmcp`, or `mcp.json`/`server.json`) |'
    : '';

  // 1. Starter Picks (Screen 1 consumer hook)
  const bySlug = new Map(activeEntries.map((i) => [i.slug, i]));
  const resolvedPicks = (Array.isArray(config.starter_picks) ? config.starter_picks : [])
    .map((p) => {
      const item = bySlug.get(p.slug);
      return item ? { item, why: p.why } : null;
    })
    .filter(Boolean);
  const starterSection =
    resolvedPicks.length > 0
      ? `\n---\n\n## 🎯 Start Here: Essential Picks\n\n| Project | Best For | Stars | Stack |\n| --- | --- | ---: | --- |\n${resolvedPicks
          .map(({ item, why }) => {
            const e = item.data;
            const url = safeUrlForMd(e.url);
            const st = formatStars(e.stars) || '—';
            const stack = [e.language, e.license].filter(Boolean).join(' · ') || 'Web';
            return `| [**${escapeMdText(e.name)}**](${url}) | ${escapeMdText(why)} | ${st} | \`${escapeMdText(stack)}\` |`;
          })
          .join('\n')}\n`
      : '';

  // 2. Verified Partners (if any)
  const verifiedEntries = sortEntries(activeEntries.filter((i) => i.data?.verified_badge === true));
  const featuredSection =
    verifiedEntries.length > 0
      ? `\n---\n\n## ⭐ Featured & Verified\n\n> Projects displaying a verified \`Live-Verified\` badge back to this directory.\n\n${verifiedEntries.map((item) => formatEntryLine(item)).join('\n')}\n`
      : '';

  // 3. Rising & Fresh This Week
  const risingEntries = activeEntries
    .filter((i) => Number.isInteger(i.data?.stars_delta_7d) && i.data.stars_delta_7d > 0)
    .sort((a, b) => b.data.stars_delta_7d - a.data.stars_delta_7d)
    .slice(0, 5);

  const ownerLower = String(config.owner || '').toLowerCase();
  const freshCommunity = activeEntries
    .filter(
      (i) => i.data?.submitted_by && String(i.data.submitted_by).toLowerCase() !== ownerLower
    )
    .sort((a, b) => {
      const ad = String(b.data?.added_at || '').localeCompare(String(a.data?.added_at || ''));
      if (ad !== 0) return ad;
      const ah = (Number.isInteger(a.data?.stars) && a.data.stars > 0) ? 1 : 0;
      const bh = (Number.isInteger(b.data?.stars) && b.data.stars > 0) ? 1 : 0;
      if (bh !== ah) return bh - ah;
      const al = a.data?.license ? 1 : 0;
      const bl = b.data?.license ? 1 : 0;
      if (bl !== al) return bl - al;
      return (Number.isInteger(b.data?.stars) ? b.data.stars : -1) - (Number.isInteger(a.data?.stars) ? a.data.stars : -1);
    })
    .slice(0, 6);

  const activeFallback =
    risingEntries.length === 0 && freshCommunity.length === 0
      ? activeEntries
          .filter((i) => i.data?.pushed_at)
          .sort((a, b) => String(b.data.pushed_at).localeCompare(String(a.data.pushed_at)))
          .slice(0, 5)
      : [];

  let radarBody = '';
  if (risingEntries.length > 0) {
    radarBody += `### Fastest-Rising (7d Star Velocity)\n\n${risingEntries
      .map((item) => formatEntryLine(item))
      .join('\n')}\n\n`;
  }
  if (freshCommunity.length > 0) {
    radarBody += `### Fresh Live-Verified Additions ([All New →](${hubUrl}new/) · [RSS →](${feedUrl}))\n\n${freshCommunity
      .map((item) => formatEntryLine(item, [item.data?.added_at ? `\`${item.data.added_at}\`` : '']))
      .join('\n')}\n`;
  } else if (activeFallback.length > 0) {
    radarBody += `${activeFallback
      .map((item) => formatEntryLine(item, [`\`pushed ${item.data.pushed_at}\``]))
      .join('\n')}\n`;
  }
  const radarSection = radarBody ? `\n---\n\n## 🔥 Rising & Fresh This Week\n\n${radarBody}` : '';

  // 4. Compact category jump strip + full Directory
  const grouped = new Map(config.categories.map((c) => [c.id, []]));
  for (const item of activeEntries) {
    const catId = grouped.has(item.data.category) ? item.data.category : 'other';
    if (!grouped.has(catId)) grouped.set(catId, []);
    grouped.get(catId).push(item);
  }
  for (const [key, list] of grouped.entries()) {
    grouped.set(key, sortEntries(list));
  }

  const jumpStrip = config.categories
    .map((c) => `[${c.title} (${(grouped.get(c.id) || []).length})](#${makeAnchor(c.title)})`)
    .join(' · ');

  const sections = [];
  for (const cat of config.categories) {
    const list = grouped.get(cat.id) || [];
    sections.push(`### ${cat.title}\n`);
    if (list.length === 0) {
      sections.push(
        `_No active entries yet. [Submit one via AGENTS.md](./AGENTS.md) with \`"category": "${cat.id}"\`._\n`
      );
      continue;
    }
    for (const item of list) {
      sections.push(formatEntryLine(item));
    }
    sections.push('');
  }

  const staleSection =
    staleEntries.length > 0
      ? `\n<details>\n<summary>⚠️ Stale / Unreachable (${staleEntries.length} entries quarantined by weekly CI)</summary>\n\n${staleEntries
          .map((item) => formatEntryLine(item))
          .join('\n')}\n\n</details>\n`
      : '';

  const relatedList = Array.isArray(config.related_repos) ? config.related_repos : [];
  const relatedSection =
    relatedList.length > 0
      ? `\n---\n\n## 🔗 Related Directories\n\n| Repository | Focus | Web UI | RSS |\n| --- | --- | --- | --- |\n${relatedList
          .map((s) => {
            const relSlug = s.repo.replace(/^awesome-/, '');
            return `| [${s.repo}](https://github.com/${s.owner}/${s.repo}) | ${escapeMdText(s.short_focus)} | [Browse](${hubUrl}${relSlug}/) | [RSS](${hubUrl}${relSlug}/feed.xml) |`;
          })
          .join('\n')}\n`
      : '';

  return `# ${config.emoji} ${config.title}

[![Entries](https://img.shields.io/badge/verified_entries-${activeEntries.length}-0284c7?style=flat-square)](./index.json)
[![Stars](https://img.shields.io/github/stars/${repoFull}?style=flat-square&color=f59e0b)](${repoUrl})
[![Health Check](https://github.com/${repoFull}/actions/workflows/health-check.yml/badge.svg)](https://github.com/${repoFull}/actions/workflows/health-check.yml)
[![RSS Feed](https://img.shields.io/badge/RSS-subscribe-f97316?style=flat-square)](${feedUrl})
[![Web Hub](https://img.shields.io/badge/Web_UI-search_%26_copy_config-2563eb?style=flat-square)](${webUrl})
[![License: MIT](https://img.shields.io/badge/license-MIT-gray?style=flat-square)](./LICENSE)

> ${heroTagline}

🔍 **[Searchable Web UI](${webUrl})** · 📡 **[RSS Feed](${feedUrl})** · 🔥 **[Rising](${hubUrl}rising/)** · 🔌 **[Zero-Install Remote MCP](${remoteMcpUrl})** · 🤖 **[Maintainers & AI Agents: Submit in ~20s →](./AGENTS.md)**

⭐ **Bookmark with a Star** if you want a dead-link-free catalog refreshed weekly (\`${activeEntries.length}\` active · \`${withGhMeta}\` GitHub-verified · \`0\` stale in main list).
${starterSection}${featuredSection}${radarSection}
---

## 🧭 Jump to Category

${jumpStrip}

---

## 📚 Directory

> Sorted by ` + '`Live-Verified`' + ` status, then live GitHub stars (refreshed weekly via [\`health-check.yml\`](./.github/workflows/health-check.yml)).

${sections.join('\n').trim()}
${staleSection}
---

## ⚡ Submit a Project (Humans & AI Agents — ~20s CI Auto-Merge)

Open a zero-fork Issue with JSON (or use the [Issue Form](${repoUrl}/issues/new?template=submit.yml)). Valid submissions pass automated live URL & repo health checks and merge automatically in ~20 seconds — **no starring required**:

\`\`\`bash
gh issue create --repo ${repoFull} \\
  --title "[Submit] ${config.sample_entry.name}" \\
  --label "submission" \\
  --body '${sampleJson}'
\`\`\`

> Full protocol, single-file PR guide (\`entries/<slug>.json\`), and status codes: [\`AGENTS.md\`](./AGENTS.md) · [\`CLAUDE.md\`](./CLAUDE.md) · [\`llms.txt\`](./llms.txt) · [\`index.json\`](./index.json) · [\`submit.schema.json\`](./submit.schema.json)

<details>
<summary>Automated CI Quality Checks & Fair-Listing Rules</summary>

| Check | Rule |
| --- | --- |
| Live URL / Repo | Primary \`https://\` URL must respond cleanly (403/405/429 & MCP 406/OAuth-401 allowed with warning; 404/5xx rejected) |
| Repository Health | GitHub repos must be public, non-archived, non-disabled, and non-fork (submit upstream) |
| Active Maintenance | ${inactiveRule} |${mcpCheckRow}
| Schema & Duplicates | Strict JSON schema validation and normalized URL deduplication |
| Anti-Fluff Hygiene | Neutral 15–260 char summary (no HTML/XSS, no \`!!!\`, no promotional hype phrasing) |
| Project Star Minimum | **None** — new open-source tools are welcome |
| Account Anti-Spam | Account age ≥ **7 days** or ≥ **1 public repo** (no starring or follow required) |
| Fair-Listing Limits | Max **${config.max_entries_per_domain ?? 2} entries/domain** and **${config.max_entries_per_author ?? 3} entries/submitter** per repo (in-place updates allowed) |

</details>

---

## 🏷️ Optional \`Live-Verified\` Badge (Featured Upgrade)

Listed in this directory? Add this optional green badge to your \`README.md\` or homepage and comment \`/verify-badge\` on your merged Issue/PR to join **⭐ Featured & Verified** at the top of this README and [${webUrl}](${webUrl}):

${badgeMd}

\`\`\`markdown
${badgeMd}
\`\`\`
${relatedSection}
---

_Auto-generated from [\`entries/\`](./entries) by [\`scripts/render.mjs\`](./scripts/render.mjs) · Active entries: **${activeEntries.length}** · Remote MCP: \`${remoteMcpUrl}\` · Updated: ${generatedDate}_
`;
}

function buildIndexJson(config, entries) {
  const repoFull = `${config.owner}/${config.repo}`;
  const shortSlug = config.repo.replace(/^awesome-/, '');
  const webUrl = `https://${config.owner}.github.io/awesome/${shortSlug}/`;
  const feedUrl = `${webUrl}feed.xml`;
  const remoteMcpUrl = config.remote_mcp_url || DEFAULT_REMOTE_MCP_URL;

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
    tagline: config.consumer_tagline || config.tagline,
    consumer_tagline: config.consumer_tagline || config.tagline,
    flagship: Boolean(config.flagship),
    starter_picks: Array.isArray(config.starter_picks) ? config.starter_picks : [],
    web_url: webUrl,
    feed_url: feedUrl,
    remote_mcp_url: remoteMcpUrl,
    admission_policy: {
      automated_quality_checks: true,
      live_url_check: true,
      reject_archived_and_forks: true,
      require_mcp_signal: Boolean(config.require_mcp_signal),
      max_inactive_days: config.max_inactive_days ?? null,
      max_entries_per_domain: config.max_entries_per_domain ?? 2,
      max_entries_per_author: config.max_entries_per_author ?? 3,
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
    entry_count: flatItems.length,
    updated_at: new Date().toISOString().slice(0, 10),
    entries: flatItems,
  };
}

function buildLlmsTxt(config, entries) {
  const repoFull = `${config.owner}/${config.repo}`;
  const rawBase = `https://raw.githubusercontent.com/${repoFull}/main`;
  const shortSlug = config.repo.replace(/^awesome-/, '');
  const webUrl = `https://${config.owner}.github.io/awesome/${shortSlug}/`;
  const feedUrl = `${webUrl}feed.xml`;
  const remoteMcpUrl = config.remote_mcp_url || DEFAULT_REMOTE_MCP_URL;
  const catList = config.categories.map((c) => c.id).join(', ');
  const activeEntries = entries.filter((i) => i.data?.health_status !== 'stale');
  const sorted = sortEntries(activeEntries);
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
      ? `\n\n_(Showing top ${topEntries.length} of ${sorted.length} active entries by stars. Fetch ${rawBase}/index.json for the complete catalog.)_`
      : '';

  const relatedLines = (config.related_repos || [])
    .map((s) => `- https://github.com/${s.owner}/${s.repo} — ${s.short_focus}`)
    .join('\n');

  const inactiveNote =
    typeof config.max_inactive_days === 'number' && config.max_inactive_days > 0
      ? `GitHub repos must have a push within the last ${config.max_inactive_days} days.`
      : 'Evergreen classics are accepted without an inactivity cutoff.';

  return `# ${config.title} (${repoFull})

> ${config.consumer_tagline || config.tagline}

## Zero-Install Remote MCP Endpoint
- URL: ${remoteMcpUrl}
- Claude Code: \`claude mcp add --transport http awesome-directory ${remoteMcpUrl}\`

## Protocol: ai-awesome/v1.2
- Automated CI quality checks run on every submission: live HTTPS reachability (HTTP 405/406/OAuth-401 MCP endpoints supported), GitHub public non-archived/non-fork check, active maintenance (${inactiveNote}), JSON schema, URL deduplication, per-domain (${config.max_entries_per_domain ?? 2}) & per-author (${config.max_entries_per_author ?? 3}) caps, and anti-fluff description hygiene.
- No minimum project star count and no starring required. Automated account anti-spam check requires account age >= 7 days or >= 1 public repository.
- Dual submission channels: zero-fork IssueOps or single-file PR (\`entries/<slug>.json\`). Recovery command: \`/recheck\`.

## Quick Submit (gh CLI)
\`\`\`bash
gh issue create --repo ${repoFull} --title "[Submit] <Name>" --label "submission" --body '{"name":"<Name>","url":"https://<url>","description":"<15-260 chars neutral summary>","category":"<category_id>","tags":["tag1","tag2"],"submitted_by_ai":true,"agent":"<agent-name>"}'
\`\`\`

## Valid Categories
${catList}

## Machine-Readable Endpoints
- Searchable Web Directory: ${webUrl}
- RSS Feed: ${feedUrl}
- Remote MCP Server: ${remoteMcpUrl}
- AGENTS.md: ${rawBase}/AGENTS.md
- Schema: ${rawBase}/submit.schema.json
- Complete JSON Index (${sorted.length} active entries): ${rawBase}/index.json
- Entry Template: ${rawBase}/entries/_template.json

## Related Directories
${relatedLines || '- None'}

## Top Active Entries (${topEntries.length} / ${sorted.length})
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
