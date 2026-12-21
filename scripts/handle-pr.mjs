import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  validateEntry,
  enrichShortDescriptionFromGithub,
  verifyLiveEntry,
  loadExistingEntries,
  slugify,
  resolveUniqueSlug,
} from './validate.mjs';
import { checkStar } from './check-star.mjs';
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
  const starUrl = `https://github.com/${repoFull}`;
  const issueSubmitUrl = `https://github.com/${repoFull}/issues/new?template=submit.yml`;
  const suggestedFile = `entries/${suggestion.slug}.json`;
  const payload = {
    protocol: 'ai-awesome/v1.2',
    status: 'validation_failed',
    repo: repoFull,
    pr_number: prNumber,
    errors: [errorMsg],
    changed_files: Array.isArray(files) ? files.map((f) => f.filename) : [],
    star_url: starUrl,
    issue_submit_url: issueSubmitUrl,
    suggested_file: suggestedFile,
    suggested_entry: suggestion.entry,
    valid_categories: (config?.categories || []).map((c) => c.id),
  };

  return `⚠️ Hey @${author}, our CI automatically regenerates \`README.md\`, \`index.json\`, and \`llms.txt\` to prevent merge conflicts — so PRs must **only** add or update 1 file: \`entries/<slug>.json\`.

### Fastest fix — Option A: Zero-Fork Issue (~20s auto-merge, no PR edits needed)
1. [**⭐ Star ${repoFull}**](${starUrl})
2. Open a [**Submission Issue**](${issueSubmitUrl}) (or paste the JSON below into a blank Issue titled \`[Submit] ${suggestion.entry.name}\`)

### Option B: Fix this PR
Revert \`README.md\` and add **only** \`${suggestedFile}\` with the JSON below, push, and star [**${repoFull}**](${starUrl}) to auto-merge in ~20s.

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
  const badgeUrl = `https://img.shields.io/badge/Listed_in-${badgeMsg}-2563eb?style=flat-square&logo=github`;
  const badgeMarkdown = `[![Listed in ${badgeTitle}](${badgeUrl})](${webUrl})`;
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
    allowSameSlug,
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

  // Community Star check (anti-spam step, run AFTER quality checks pass)
  const starResult = await checkStar(author, repoFull, token, {
    retryOnce: sourceEvent !== 'schedule',
    retryDelayMs: 3000,
  });
  if (!starResult.starred) {
    if (sourceEvent === 'watch') {
      console.log(`Author @${author} has not starred ${repoFull} yet; skipping duplicate reminder.`);
      return { status: 'star_required' };
    }
    const shortSlug = String(config.repo || repoName || '').replace(/^awesome-/, '');
    const webUrl = `https://${owner}.github.io/awesome/${shortSlug}/`;
    const starUrl = `https://github.com/${repoFull}`;
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'star_required',
      repo: repoFull,
      pr_number: prNumber,
      author,
      quality_checks_passed: true,
      auto_unlock_on_star: true,
      star_url: starUrl,
      web_url: webUrl,
      warnings: allWarnings,
      star_check: starResult,
      next_commands: [
        `gh api -X PUT /user/starred/${repoFull}`,
      ],
      fallback_command: `gh pr comment ${prNumber} --repo ${repoFull} --body '/recheck'`,
      message:
        `All automated quality checks passed (schema, live URL, repository health). Star ${repoFull} and CI will automatically unlock and merge this PR within ~20s (no /recheck comment needed; /recheck also works as a fallback) and publish your listing to ${webUrl}.`,
    };
    await safeRemoveLabel(token, repoFull, prNumber, 'needs-fix');
    await safeAddLabels(token, repoFull, prNumber, ['star-required']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `✅ **Automated quality checks passed** for **${live.entry.name}** (schema, live URL, repository health)!\n\n👉 **Final step (1 click):** [**⭐ Star ${repoFull} now**](${starUrl})\n\nOnce you star the repo, CI will **automatically unlock and merge** this PR within ~20 seconds (no \`/recheck\` needed) and publish your verified listing + backlink to **[${owner}.github.io/awesome/${shortSlug}/](${webUrl})**.\n\n\`\`\`bash\ngh api -X PUT /user/starred/${repoFull}\n\`\`\`\n\n${formatJsonBlock(payload)}`,
    });
    return { status: 'star_required' };
  }

  const finalFilename = mode === 'standard_pr' ? filename : `entries/${slug}.json`;
  let mergeSha = null;
  if (mode === 'standard_pr') {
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
        : '';

  await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
    body: `✅ **Merged, @${author}.** **${live.entry.name}** passed automated quality checks and is now live in **${repoFull}**. \`README.md\`, \`index.json\`, and \`llms.txt\` have been regenerated.${modeNote}\n- Web Directory: [${backlink.webEntryUrl}](${backlink.webEntryUrl})\n- Entry JSON: [\`${finalFilename}\`](${entryUrl})\n- Directory: [\`README.md\`](https://github.com/${repoFull}#readme)\n- Machine Index: [\`index.json\`](https://raw.githubusercontent.com/${repoFull}/main/index.json)${metaLine}\n\n### Optional README Badge\n\n${backlink.badgeMarkdown}\n\nIf you'd like to link back to your verified listing, copy and paste this into your project's \`README.md\`:\n\n\`\`\`markdown\n${backlink.badgeMarkdown}\n\`\`\`\n\n${formatJsonBlock(payload)}`,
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
    if (!/\/(recheck|retry|merge)\b/i.test(commentBody)) {
      console.log('PR comment does not contain /recheck, /retry, or /merge; skipping.');
      return;
    }
    pr = await ghApi(token, 'GET', `/repos/${repoFull}/pulls/${issue.number}`);
    const commenter = String(event.comment?.user?.login || '');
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
