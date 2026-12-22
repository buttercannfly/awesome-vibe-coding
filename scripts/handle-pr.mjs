import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  validateEntry,
  enrichShortDescriptionFromGithub,
  verifyAuthorReputation,
  verifyReciprocalBadge,
  verifyLiveEntry,
  loadExistingEntries,
  slugify,
  resolveUniqueSlug,
} from './validate.mjs';
import { renderRepo } from './render.mjs';

const API_BASE = 'https://api.github.com';
const ENTRY_FILE_RE = /^entries\/[a-z0-9][a-z0-9-]{1,63}\.json$/;

async function ghApi(token, method, apiPath, body = null) {
  const res = await fetch(`${API_BASE}${apiPath}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ai-awesome-ci/1.2',
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`GitHub API ${method} ${apiPath} -> ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}

async function safeAddLabels(token, repoFull, prNumber, labels) {
  if (!labels.length) return;
  try {
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/labels`, { labels });
  } catch (err) {
    console.warn('Warning adding labels:', err.message);
  }
}

async function safeRemoveLabel(token, repoFull, prNumber, label) {
  try {
    await ghApi(
      token,
      'DELETE',
      `/repos/${repoFull}/issues/${prNumber}/labels/${encodeURIComponent(label)}`
    );
  } catch {
    // ignore
  }
}

function formatJsonBlock(payload) {
  return `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
}

function formatFoldedJsonBlock(payload) {
  return `<details>\n<summary>Machine-readable JSON payload (<code>ai-awesome/v1.2</code>)</summary>\n\n${formatJsonBlock(payload)}\n\n</details>`;
}

function commitBadgeUpdateWithRetry(entryPath, entryData, slug, prNumber) {
  runGit(['config', 'user.name', 'github-actions[bot]']);
  runGit(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
  const commitMsg = `feat(badge): verify reciprocal badge for ${entryData.name} (#${prNumber})`;
  const serialized = JSON.stringify(entryData, null, 2) + '\n';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    runGit(['fetch', 'origin', 'main']);
    runGit(['reset', '--hard', 'origin/main']);
    fs.writeFileSync(entryPath, serialized, 'utf8');
    renderRepo(process.cwd());
    runGit(['add', `entries/${slug}.json`, 'README.md', 'index.json', 'llms.txt']);
    const status = runGit(['status', '--porcelain']).trim();
    if (!status) return { committed: false };
    runGit(['commit', '-m', commitMsg]);
    try {
      runGit(['push', 'origin', 'HEAD:main']);
      return { committed: true, attempt };
    } catch (err) {
      console.warn(`Badge push attempt ${attempt} failed: ${err.message}`);
      if (attempt === 3) throw err;
    }
  }
  return { committed: false };
}

async function handleVerifyBadgeCommand({ token, repoFull, prNumber, author, commenter }) {
  const [owner, repoName] = repoFull.split('/');
  if (
    commenter.toLowerCase() !== author.toLowerCase() &&
    commenter.toLowerCase() !== owner.toLowerCase()
  ) {
    console.log(`Commenter @${commenter} is neither PR author @${author} nor owner @${owner}; skipping /verify-badge.`);
    return;
  }

  const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'repo.config.json'), 'utf8'));
  const entriesDir = path.join(process.cwd(), 'entries');
  const comments = await ghApi(token, 'GET', `/repos/${repoFull}/issues/${prNumber}/comments?per_page=100`);

  let slug = '';
  for (const c of Array.isArray(comments) ? comments.slice().reverse() : []) {
    if (c?.user?.login !== 'github-actions[bot]') continue;
    const body = String(c?.body || '');
    if (!/"status"\s*:\s*"accepted"/.test(body)) continue;
    const sm = body.match(/"slug"\s*:\s*"([a-z0-9-]+)"/i);
    if (sm) {
      slug = sm[1];
      break;
    }
  }

  if (!slug) {
    const existing = loadExistingEntries(entriesDir).filter(
      (item) => String(item.data?.submitted_by || '').toLowerCase() === author.toLowerCase()
    );
    if (existing.length === 1) {
      slug = existing[0].slug;
    }
  }

  const entryPath = slug ? path.join(entriesDir, `${slug}.json`) : '';
  if (!slug || !fs.existsSync(entryPath)) {
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `ℹ️ Hey @${commenter}, we couldn't find a merged entry linked to PR #${prNumber} yet. Once your PR is accepted, add the \`Listed in\` badge and comment \`/verify-badge\`.`,
    });
    return;
  }

  const entry = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
  const backlink = buildListingBacklink(owner, repoName, config, slug);
  const check = await verifyReciprocalBadge(entry, { owner, repo: repoName, token });

  if (check.verified) {
    const alreadyVerified = entry.verified_badge === true;
    if (!alreadyVerified) {
      entry.verified_badge = true;
      entry.badge_verified_at = new Date().toISOString().slice(0, 10);
      commitBadgeUpdateWithRetry(entryPath, entry, slug, prNumber);
    }
    await safeAddLabels(token, repoFull, prNumber, ['verified-partner']);
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'badge_verified',
      repo: repoFull,
      pr_number: prNumber,
      slug,
      source: check.source,
      web_entry_url: backlink.webEntryUrl,
    };
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `✨ **Verified Partner badge confirmed for ${entry.name}!**\n\nFound reciprocal link via \`${check.source}\`. Your listing is now promoted to the **⭐ Featured & Verified** section at the top of [\`README.md\`](https://github.com/${repoFull}#readme) and [${backlink.webEntryUrl}](${backlink.webEntryUrl})!\n\n${formatFoldedJsonBlock(payload)}`,
    });
    return;
  }

  const checkedList = check.checked.length > 0 ? check.checked.join(', ') : 'none reachable';
  const transientNote = check.hadTransientError
    ? '\n\n_Note: one or more pages returned a temporary error/403 during verification — please try `/verify-badge` again in a moment._'
    : '';
  await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
    body: `ℹ️ Hey @${commenter}, we checked ${checkedList} for a link to \`${repoFull}\` or \`${owner}.github.io/awesome/\` and didn't spot it yet.${transientNote}\n\nPaste this badge into your project's \`README.md\` or homepage, then comment \`/verify-badge\` to unlock the **⭐ Featured & Verified** spot:\n\n\`\`\`markdown\n${backlink.badgeMarkdown}\n\`\`\``,
  });
}

export function extractSuggestedEntryFromReadmePatch(files, config) {
  const fallback = config?.sample_entry || {
    name: 'Example Project',
    url: 'https://example.com',
    description: 'Concise one-line description of what this project does.',
    category: 'other',
  };
  const readmeFile = Array.isArray(files)
    ? files.find((f) => f?.filename === 'README.md' && typeof f.patch === 'string')
    : null;

  if (readmeFile) {
    const bulletRe =
      /^\+\s*[-*]\s+(?:\*\*)?\[([^\]]{2,80})\]\((https:\/\/[^\s)]+)\)(?:\*\*)?(?:\s*(?:[—–\-:]\s*(.+)))?$/;
    for (const rawLine of readmeFile.patch.split('\n')) {
      if (!rawLine.startsWith('+') || rawLine.startsWith('+++')) continue;
      const m = rawLine.match(bulletRe);
      if (!m) continue;
      const name = m[1].trim();
      const url = m[2].trim();
      let rawDesc = (m[3] || '').replace(/\s*—\s*`★.*$/, '').replace(/\s+/g, ' ').trim();
      let description = fallback.description;
      if (rawDesc.length >= 15 && rawDesc.length <= 260) {
        description = rawDesc;
      } else if (rawDesc.length > 260) {
        description = `${rawDesc.slice(0, 257).trimEnd()}...`;
      }
      const entry = {
        name,
        url,
        description,
        category: fallback.category || 'other',
      };
      if (url.startsWith('https://github.com/')) {
        entry.github = url;
      }
      return {
        slug: slugify(name, url),
        entry,
        extracted: true,
      };
    }
  }

  return {
    slug: slugify(fallback.name || 'my-project', fallback.url || ''),
    entry: fallback,
    extracted: false,
  };
}

function buildPrFileErrorComment({ author, repoFull, prNumber, config, files, errorMsg }) {
  const suggestion = extractSuggestedEntryFromReadmePatch(files, config);
  const issueSubmitUrl = `https://github.com/${repoFull}/issues/new?template=submit.yml`;
  const suggestedFile = `entries/${suggestion.slug}.json`;
  const payload = {
    protocol: 'ai-awesome/v1.2',
    status: 'validation_failed',
    repo: repoFull,
    pr_number: prNumber,
    errors: [errorMsg],
    changed_files: Array.isArray(files) ? files.map((f) => f.filename) : [],
    issue_submit_url: issueSubmitUrl,
    suggested_file: suggestedFile,
    suggested_entry: suggestion.entry,
    valid_categories: (config?.categories || []).map((c) => c.id),
  };

  return `⚠️ Hey @${author}, our CI automatically regenerates \`README.md\`, \`index.json\`, and \`llms.txt\` to prevent merge conflicts — so PRs must **only** add or update 1 file: \`entries/<slug>.json\` (or add a single entry bullet to \`README.md\` with zero deletions).

### Fastest fix — Option A: Zero-Fork Issue (~20s auto-merge, no PR edits needed)
Open a [**Submission Issue**](${issueSubmitUrl}) (or paste the JSON below into a blank Issue titled \`[Submit] ${suggestion.entry.name}\`) — CI runs automated quality checks and auto-merges in ~20s.

### Option B: Fix this PR
Revert \`README.md\` and add **only** \`${suggestedFile}\` with the JSON below, then push to auto-merge in ~20s.

${formatJsonBlock(suggestion.entry)}

${formatJsonBlock(payload)}`;
}

function buildListingBacklink(owner, repoName, config, slug) {
  const shortSlug = String(config.repo || repoName || '').replace(/^awesome-/, '');
  const webUrl = `https://${owner}.github.io/awesome/${shortSlug}/`;
  const webEntryUrl = `${webUrl}#${slug}`;
  const badgeTitle = String(config.title || repoName || 'Awesome Directory');
  const badgeMsg = encodeURIComponent(
    badgeTitle.replace(/_/g, '__').replace(/-/g, '--').replace(/\s+/g, '_')
  );
  const badgeUrl = `https://img.shields.io/badge/Live_Verified-${badgeMsg}-16a34a?style=flat-square&logo=github`;
  const badgeMarkdown = `[![Live-Verified in ${badgeTitle}](${badgeUrl})](${webUrl})`;
  return { shortSlug, webUrl, webEntryUrl, badgeTitle, badgeUrl, badgeMarkdown };
}

function runGit(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function parseSafeReadmeAddition(file, readmeText = '') {
  if (
    !file ||
    file.filename !== 'README.md' ||
    file.status !== 'modified' ||
    Number(file.deletions) !== 0 ||
    typeof file.patch !== 'string'
  ) {
    return null;
  }

  const hunkRe = /^@@\s+-(\d+)(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@(.*)$/;
  const bulletRe =
    /^\s*[-*]\s+(?:\*\*)?\[([^\]]{2,80})\]\((https:\/\/[^\s)]+)\)(?:\*\*)?(?:\s*(?:[—–\-:]\s*(.+)))?$/;
  let oldStart = 0;
  let hunkHeading = '';
  let pendingHeading = '';
  const entryMatches = [];

  for (const rawLine of file.patch.split('\n')) {
    const hunk = rawLine.match(hunkRe);
    if (hunk) {
      oldStart = Number(hunk[1]);
      const ctx = (hunk[2] || '').trim();
      hunkHeading = ctx.startsWith('### ') ? ctx.slice(4).trim() : '';
      pendingHeading = '';
      continue;
    }
    if (!rawLine.startsWith('+') || rawLine.startsWith('+++')) continue;
    const content = rawLine.slice(1);
    const trimmed = content.trim();
    if (!trimmed) continue;

    if (/^###\s+(.+)$/.test(trimmed)) {
      pendingHeading = trimmed.replace(/^###\s+/, '').trim();
      continue;
    }

    const match = content.match(bulletRe);
    if (!match) {
      return null;
    }
    entryMatches.push({
      name: match[1].trim(),
      url: match[2].trim(),
      rawDesc: match[3] || '',
      oldStart,
      hunkHeading,
      addedHeading: pendingHeading,
    });
  }

  if (entryMatches.length !== 1) {
    return null;
  }

  const item = entryMatches[0];
  let categoryHeading = item.addedHeading || item.hunkHeading || '';
  if (!categoryHeading && readmeText) {
    const lines = readmeText.replace(/\r\n/g, '\n').split('\n');
    const dirIdx = lines.findIndex((l) => /^##\s+.*Directory\s*$/i.test(l.trim()));
    if (dirIdx !== -1 && item.oldStart > 0) {
      const startIdx = Math.min(item.oldStart + 5, lines.length - 1);
      for (let i = startIdx; i > dirIdx; i -= 1) {
        const hm = lines[i].trim().match(/^###\s+(.+)$/);
        if (hm) {
          categoryHeading = hm[1].trim();
          break;
        }
      }
    }
  }

  const description = (item.rawDesc || '')
    .replace(/\s*—\s*`★.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  const rawEntry = {
    name: item.name,
    url: item.url,
    description,
  };
  if (categoryHeading) {
    rawEntry.category = categoryHeading;
  }
  return { rawEntry, categoryHeading };
}

function commitDirectEntryToMain(slug, entryData, prNumber) {
  runGit(['config', 'user.name', 'github-actions[bot]']);
  runGit(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);

  const filename = `entries/${slug}.json`;
  const serialized = JSON.stringify(entryData, null, 2) + '\n';

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    runGit(['fetch', 'origin', 'main']);
    runGit(['reset', '--hard', 'origin/main']);

    fs.writeFileSync(path.join(process.cwd(), filename), serialized, 'utf8');
    renderRepo(process.cwd());

    runGit(['add', filename, 'README.md', 'index.json', 'llms.txt']);
    const status = runGit(['status', '--porcelain']).trim();
    if (!status) return { pushed: false };

    runGit(['commit', '-m', `feat(entry): add ${entryData.name} (#${prNumber})`]);
    try {
      runGit(['push', 'origin', 'HEAD:main']);
      return { pushed: true, attempt };
    } catch (err) {
      console.warn(`Direct commit push attempt ${attempt} failed: ${err.message}`);
      if (attempt === 3) throw err;
    }
  }
  return { pushed: false };
}

function regenerateAndPush(filename, normalizedEntry, prNumber) {
  runGit(['config', 'user.name', 'github-actions[bot]']);
  runGit(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);

  const serialized = JSON.stringify(normalizedEntry, null, 2) + '\n';

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    runGit(['fetch', 'origin', 'main']);
    runGit(['reset', '--hard', 'origin/main']);

    fs.writeFileSync(path.join(process.cwd(), filename), serialized, 'utf8');
    renderRepo(process.cwd());

    runGit(['add', filename, 'README.md', 'index.json', 'llms.txt']);
    const status = runGit(['status', '--porcelain']).trim();
    if (!status) return { pushed: false };

    runGit(['commit', '-m', `chore(readme): regenerate index for ${normalizedEntry.name} (#${prNumber})`]);
    try {
      runGit(['push', 'origin', 'HEAD:main']);
      return { pushed: true, attempt };
    } catch (err) {
      console.warn(`Regenerate push attempt ${attempt} failed: ${err.message}`);
      if (attempt === 3) throw err;
    }
  }
  return { pushed: false };
}

export async function processPrSubmission({
  token,
  repoFull,
  pr,
  isRecheck = false,
  sourceEvent = 'pull_request_target',
}) {
  if (!pr || pr.state !== 'open' || pr.draft === true) {
    console.log('PR is missing, closed, or draft; skipping.');
    return { status: 'skipped' };
  }

  const [owner] = repoFull.split('/');
  const [, repoName] = repoFull.split('/');
  const prNumber = pr.number;
  const author = String(pr.user?.login || '');
  const headSha = pr.head?.sha;
  const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'repo.config.json'), 'utf8'));

  // Fetch changed files via REST API — NEVER checkout untrusted PR code
  const files = await ghApi(token, 'GET', `/repos/${repoFull}/pulls/${prNumber}/files?per_page=100`);
  if (!Array.isArray(files) || files.length !== 1) {
    const errorMsg = `PR must modify exactly 1 file under entries/<slug>.json (found ${Array.isArray(files) ? files.length : 0}). Do NOT edit README.md, index.json, or llms.txt — CI regenerates them automatically.`;
    await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: buildPrFileErrorComment({ author, repoFull, prNumber, config, files, errorMsg }),
    });
    return;
  }

  const file = files[0];
  const filename = String(file.filename || '');
  let mode = '';
  let rawEntry = null;
  let modeWarnings = [];
  let allowSameSlug = null;
  let slug = '';

  if (
    (file.status === 'added' || file.status === 'modified') &&
    ENTRY_FILE_RE.test(filename) &&
    filename !== 'entries/_template.json'
  ) {
    mode = 'standard_pr';
  } else if (
    (file.status === 'added' || file.status === 'modified') &&
    /^entries\/[^/\\]+\.json$/i.test(filename) &&
    filename !== 'entries/_template.json'
  ) {
    mode = 'entry_normalize';
  } else if (file.filename === 'README.md') {
    const readmePath = path.join(process.cwd(), 'README.md');
    const localReadme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';
    const converted = parseSafeReadmeAddition(file, localReadme);
    if (converted) {
      mode = 'readme_convert';
      rawEntry = converted.rawEntry;
    }
  }

  if (!mode) {
    const errorMsg = `Invalid file "${filename}" (status: ${file.status}). PR must add or update only entries/<slug>.json (lowercase alphanumeric + hyphens, not _template.json), or add a single entry bullet to README.md with zero deletions.`;
    await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: buildPrFileErrorComment({ author, repoFull, prNumber, config, files, errorMsg }),
    });
    return;
  }

  if (mode === 'standard_pr') {
    // Prevent hijacking another user's existing entry file
    slug = filename.replace(/^entries\//, '').replace(/\.json$/, '');
    const mainEntryPath = path.join(process.cwd(), filename);
    if (file.status === 'modified' && fs.existsSync(mainEntryPath)) {
      try {
        const existingData = JSON.parse(fs.readFileSync(mainEntryPath, 'utf8'));
        const existingOwner = String(existingData?.submitted_by || '').toLowerCase();
        if (
          existingOwner &&
          existingOwner !== author.toLowerCase() &&
          author.toLowerCase() !== owner.toLowerCase()
        ) {
          const payload = {
            protocol: 'ai-awesome/v1.2',
            status: 'validation_failed',
            repo: repoFull,
            pr_number: prNumber,
            errors: [
              `File "${filename}" already belongs to @${existingData.submitted_by}. Please pick a unique slug for your entry.`,
            ],
          };
          await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
          await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
            body: `⚠️ Hey @${author}, \`${filename}\` is already owned by @${existingData.submitted_by}. Please rename your file to a unique slug.\n\n${formatJsonBlock(payload)}`,
          });
          return;
        }
        allowSameSlug = slug;
      } catch {
        // treat as unowned if unreadable
      }
    }
  }

  if (mode === 'standard_pr' || mode === 'entry_normalize') {
    // Read PR entry JSON safely via REST API at pinned head.sha
    try {
      const contentMeta = await ghApi(
        token,
        'GET',
        `/repos/${repoFull}/contents/${encodeURIComponent(filename)}?ref=${encodeURIComponent(headSha)}`
      );
      if (!contentMeta || contentMeta.encoding !== 'base64' || typeof contentMeta.content !== 'string') {
        throw new Error('Unexpected GitHub contents API response.');
      }
      const decoded = Buffer.from(contentMeta.content.replace(/\s+/g, ''), 'base64').toString('utf8');
      rawEntry = JSON.parse(decoded);
    } catch (err) {
      const payload = {
        protocol: 'ai-awesome/v1.2',
        status: 'validation_failed',
        repo: repoFull,
        pr_number: prNumber,
        errors: [`Failed to parse valid JSON from ${filename}: ${err.message}`],
        example_payload: config.sample_entry,
      };
      await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
      await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
        body: `⚠️ Hey @${author}, \`${filename}\` is not valid JSON.\n\n${formatJsonBlock(payload)}`,
      });
      return;
    }
  }

  const existingEntries = loadExistingEntries(path.join(process.cwd(), 'entries'));
  const descFallback = await enrichShortDescriptionFromGithub(rawEntry, { token });
  const validation = validateEntry(descFallback.entry, {
    categories: config.categories,
    existingEntries,
    actor: author,
    owner,
    allowSameSlug,
    maxEntriesPerDomain: config.max_entries_per_domain ?? 2,
    maxEntriesPerAuthor: config.max_entries_per_author ?? 3,
  });

  if (mode !== 'standard_pr') {
    slug =
      validation.duplicate?.slug ||
      resolveUniqueSlug(validation.slug || 'entry-item', validation.entry?.url || '', existingEntries);
    if (mode === 'entry_normalize') {
      modeWarnings.push(`Normalized entry filename "${filename}" to "entries/${slug}.json".`);
    } else if (mode === 'readme_convert') {
      modeWarnings.push(
        `Auto-converted README.md PR into entries/${slug}.json (CI regenerates README.md automatically).`
      );
    }
  }

  const validationWarnings = [...modeWarnings, ...descFallback.warnings, ...validation.warnings];

  // Per-domain / per-submitter anti-flooding cap
  if (validation.quotaExceeded) {
    const q = validation.quotaExceeded;
    const message = validation.errors[0] || `Per-repository limit exceeded (${q.limit}).`;
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'limit_exceeded',
      repo: repoFull,
      pr_number: prNumber,
      limit_kind: q.kind,
      limit_key: q.key,
      limit: q.limit,
      existing_entries: q.existing,
      message,
    };
    const existingList = q.existing
      .map((e) => `- **${e.name}** ([\`${e.file}\`](https://github.com/${repoFull}/blob/main/${e.file})) — ${e.url}`)
      .join('\n');
    await safeRemoveLabel(token, repoFull, prNumber, 'star-required');
    await safeRemoveLabel(token, repoFull, prNumber, 'needs-fix');
    await safeAddLabels(token, repoFull, prNumber, ['limit-exceeded']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `⛔ Hey @${author}, to keep this directory fair and free from flooding, each repository caps listings at **${config.max_entries_per_domain ?? 2} per site domain** and **${config.max_entries_per_author ?? 3} per submitter**.\n\n${message}\n\nExisting entries counted:\n${existingList}\n\nYou can still **update an existing listing in-place** (by editing its existing entry JSON / URL) or submit a distinct project to another relevant directory in the network.\n\n${formatJsonBlock(payload)}`,
    });
    await ghApi(token, 'PATCH', `/repos/${repoFull}/pulls/${prNumber}`, {
      state: 'closed',
    });
    return { status: 'limit_exceeded', limit_kind: q.kind };
  }

  if (!validation.ok) {
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'validation_failed',
      repo: repoFull,
      pr_number: prNumber,
      errors: validation.errors,
      warnings: validationWarnings,
      valid_categories: config.categories.map((c) => c.id),
      example_payload: config.sample_entry,
      retry: `Push a fix to your branch or comment '/recheck' after updating.`,
    };
    await safeRemoveLabel(token, repoFull, prNumber, 'star-required');
    await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `⚠️ Hey @${author}, your entry JSON needs a quick fix before auto-merge:\n\n${formatJsonBlock(payload)}`,
    });
    return;
  }

  // Automated live quality checks (HTTP reachability + GitHub repo health)
  const live = await verifyLiveEntry(validation.entry, {
    token,
    maxInactiveDays: config.max_inactive_days ?? 180,
    requireMcpSignal: Boolean(config.require_mcp_signal),
  });
  const allWarnings = [...validationWarnings, ...live.warnings];

  if (!live.ok) {
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'quality_check_failed',
      repo: repoFull,
      pr_number: prNumber,
      errors: live.errors,
      warnings: allWarnings,
      retry: `Resolve the URL or repository health issues above, push an update, or comment '/recheck'.`,
    };
    await safeRemoveLabel(token, repoFull, prNumber, 'star-required');
    await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `⚠️ Hey @${author}, your PR did not pass our automated live quality checks (URL reachability / repository health):\n\n${formatJsonBlock(payload)}`,
    });
    return;
  }

  // Compliant account-reputation anti-spam check (no starring required)
  const rep = await verifyAuthorReputation(author, { token, owner });
  if (!rep.ok) {
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'account_check_failed',
      repo: repoFull,
      pr_number: prNumber,
      author,
      errors: rep.errors,
      warnings: [...allWarnings, ...rep.warnings],
      retry: `Once the account meets the threshold, comment '/recheck' to re-run automated checks.`,
    };
    await safeRemoveLabel(token, repoFull, prNumber, 'star-required');
    await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `⚠️ Hey @${author}, this PR did not pass our automated account anti-spam check.\n\n${formatJsonBlock(payload)}`,
    });
    return { status: 'account_check_failed' };
  }
  allWarnings.push(...rep.warnings);

  const finalFilename = mode === 'standard_pr' ? filename : `entries/${slug}.json`;
  let mergeSha = null;
  let usedDirectFallback = false;
  if (mode === 'standard_pr') {
    try {
      // Atomic squash merge locked to exact validated head.sha
      const mergeResult = await ghApi(token, 'PUT', `/repos/${repoFull}/pulls/${prNumber}/merge`, {
        merge_method: 'squash',
        sha: headSha,
        commit_title: `feat(entry): add ${live.entry.name} (#${prNumber})`,
      });
      if (!mergeResult || !mergeResult.merged) {
        throw new Error(`Unexpected merge failure: ${JSON.stringify(mergeResult)}`);
      }
      mergeSha = mergeResult.sha;
      regenerateAndPush(finalFilename, live.entry, prNumber);
    } catch (err) {
      if (err?.status === 403 && sourceEvent === 'issue_comment') {
        console.warn(
          `PUT /pulls/${prNumber}/merge returned 403 on issue_comment; falling back to direct main commit + PR close.`
        );
        commitDirectEntryToMain(slug, live.entry, prNumber);
        await ghApi(token, 'PATCH', `/repos/${repoFull}/pulls/${prNumber}`, {
          state: 'closed',
        });
        usedDirectFallback = true;
      } else {
        throw err;
      }
    }
  } else {
    commitDirectEntryToMain(slug, live.entry, prNumber);
    await ghApi(token, 'PATCH', `/repos/${repoFull}/pulls/${prNumber}`, {
      state: 'closed',
    });
  }

  await safeRemoveLabel(token, repoFull, prNumber, 'star-required');
  await safeRemoveLabel(token, repoFull, prNumber, 'needs-fix');
  const addLabels = ['accepted'];
  if (live.entry.submitted_by_ai) addLabels.push('ai-submitted');
  await safeAddLabels(token, repoFull, prNumber, addLabels);

  const entryUrl = `https://github.com/${repoFull}/blob/main/${finalFilename}`;
  const backlink = buildListingBacklink(owner, repoName, config, slug);
  const payload = {
    protocol: 'ai-awesome/v1.2',
    status: 'accepted',
    repo: repoFull,
    pr_number: prNumber,
    merge_sha: mergeSha,
    slug,
    category: live.entry.category,
    stars: live.entry.stars ?? null,
    license: live.entry.license ?? null,
    pushed_at: live.entry.pushed_at ?? null,
    entry_file: finalFilename,
    entry_url: entryUrl,
    readme_url: `https://github.com/${repoFull}#readme`,
    index_url: `https://raw.githubusercontent.com/${repoFull}/main/index.json`,
    web_url: backlink.webUrl,
    web_entry_url: backlink.webEntryUrl,
    badge_url: backlink.badgeUrl,
    badge_markdown: backlink.badgeMarkdown,
    auto_converted: mode === 'readme_convert',
    filename_normalized: mode === 'entry_normalize',
    warnings: allWarnings,
  };

  const metaBits = [];
  if (Number.isInteger(live.entry.stars)) metaBits.push(`★${live.entry.stars}`);
  if (live.entry.license) metaBits.push(live.entry.license);
  if (live.entry.language) metaBits.push(live.entry.language);
  const metaLine = metaBits.length > 0 ? `\n- Verified metadata: ${metaBits.join(' · ')}` : '';
  const modeNote =
    mode === 'readme_convert'
      ? `\n_Auto-converted your \`README.md\` addition into \`${finalFilename}\` on \`main\` and closed this PR cleanly (CI regenerates \`README.md\` automatically)._\n`
      : mode === 'entry_normalize'
        ? `\n_Normalized \`${filename}\` to \`${finalFilename}\` on \`main\` and closed this PR cleanly._\n`
        : usedDirectFallback
          ? `\n_Committed \`${finalFilename}\` directly to \`main\` and closed this PR cleanly (GitHub Actions \`issue_comment\` token cannot invoke PR merge on fork PRs)._\n`
          : '';

  const shareText = encodeURIComponent(`${live.entry.name} is now live-verified in ${repoFull}!\n\n${backlink.webEntryUrl}`);
  const shareOnXUrl = `https://x.com/intent/tweet?text=${shareText}`;
  await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
    body: `✅ **Merged, @${author}.** **${live.entry.name}** passed automated quality checks and is now live in **${repoFull}**. \`README.md\`, \`index.json\`, and \`llms.txt\` have been regenerated.${modeNote}\n- **Web Directory:** [${backlink.webEntryUrl}](${backlink.webEntryUrl}) · [Share on X](${shareOnXUrl})\n- **Entry JSON:** [\`${finalFilename}\`](${entryUrl})\n- **Directory:** [\`README.md\`](https://github.com/${repoFull}#readme) · [\`index.json\`](https://raw.githubusercontent.com/${repoFull}/main/index.json)${metaLine}\n\n### ✨ Free Upgrade: Get Featured at the Top (\`Live-Verified\` Badge)\n\n${backlink.badgeMarkdown}\n\nAdd this green \`Live-Verified\` badge to your project's \`README.md\` or homepage and comment \`/verify-badge\` here — CI will automatically promote **${live.entry.name}** into **⭐ Featured & Verified** at the top of \`README.md\` and the web directory:\n\n\`\`\`markdown\n${backlink.badgeMarkdown}\n\`\`\`\n\n> 💡 If this dead-link-free directory is useful, feel free to bookmark [**${repoFull}**](https://github.com/${repoFull}) with a ⭐ Star so more builders can discover it (completely optional).\n\n${formatFoldedJsonBlock(payload)}`,
  });
  return { status: 'accepted', slug };
}

async function main() {
  const token = process.env.GITHUB_TOKEN || '';
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  const eventPath = process.env.GITHUB_EVENT_PATH || '';
  const repoFull = process.env.GITHUB_REPOSITORY || '';
  const actor = process.env.GITHUB_ACTOR || '';

  if (!token || !eventPath || !repoFull) {
    throw new Error('Missing required GitHub Actions environment variables.');
  }

  if (actor === 'github-actions[bot]') {
    console.log('Skipping bot-triggered event.');
    return;
  }

  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  const [owner] = repoFull.split('/');
  const isRecheck = eventName === 'issue_comment';
  let pr = null;

  if (isRecheck) {
    const issue = event.issue;
    if (!issue || !issue.pull_request) {
      console.log('Comment is not on a PR; skipping.');
      return;
    }
    const commentBody = String(event.comment?.body || '');
    const commenter = String(event.comment?.user?.login || '');
    if (/\/verify-badge\b/i.test(commentBody)) {
      pr = await ghApi(token, 'GET', `/repos/${repoFull}/pulls/${issue.number}`);
      await handleVerifyBadgeCommand({
        token,
        repoFull,
        prNumber: issue.number,
        author: String(pr.user?.login || ''),
        commenter,
      });
      return;
    }
    if (!/\/(recheck|retry|merge)\b/i.test(commentBody)) {
      console.log('PR comment does not contain /recheck, /retry, /merge, or /verify-badge; skipping.');
      return;
    }
    pr = await ghApi(token, 'GET', `/repos/${repoFull}/pulls/${issue.number}`);
    const prAuthor = String(pr.user?.login || '');
    if (
      commenter.toLowerCase() !== prAuthor.toLowerCase() &&
      commenter.toLowerCase() !== owner.toLowerCase()
    ) {
      console.log(
        `Commenter @${commenter} is neither PR author @${prAuthor} nor owner @${owner}; skipping.`
      );
      return;
    }
  } else {
    pr = event.pull_request;
  }

  await processPrSubmission({ token, repoFull, pr, isRecheck, sourceEvent: eventName });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('handle-pr error:', err);
    process.exit(1);
  });
}
