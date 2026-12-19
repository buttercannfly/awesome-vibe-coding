import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { validateEntry, loadExistingEntries } from './validate.mjs';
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
      'User-Agent': 'ai-awesome-v1',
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
    await ghApi(token, 'DELETE', `/repos/${repoFull}/issues/${prNumber}/labels/${encodeURIComponent(label)}`);
  } catch {
    // ignore
  }
}

function formatJsonBlock(payload) {
  return `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
}

function formatSiblingsList(config) {
  return (config.siblings || [])
    .filter((s) => s.repo !== config.repo)
    .map((s) => `- [${s.repo}](https://github.com/${s.owner}/${s.repo}) — ${s.short_focus}`)
    .join('\n');
}

function runGit(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function regenerateAndPush(filename, normalizedEntry, prNumber) {
  runGit(['config', 'user.name', 'github-actions[bot]']);
  runGit(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);

  const serialized = JSON.stringify(normalizedEntry, null, 2) + '\n';

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    runGit(['fetch', 'origin', 'main']);
    runGit(['reset', '--hard', 'origin/main']);

    // Normalize the merged entry file on main so schema fields are consistent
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
      console.log(`Commenter @${commenter} is neither PR author @${prAuthor} nor owner @${owner}; skipping.`);
      return;
    }
  } else {
    pr = event.pull_request;
  }

  if (!pr || pr.state !== 'open' || pr.draft === true) {
    console.log('PR is missing, closed, or draft; skipping.');
    return;
  }

  const prNumber = pr.number;
  const author = String(pr.user?.login || '');
  const headSha = pr.head?.sha;
  const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'repo.config.json'), 'utf8'));

  // Fetch changed files via REST API — NEVER checkout untrusted PR code!
  const files = await ghApi(token, 'GET', `/repos/${repoFull}/pulls/${prNumber}/files?per_page=100`);
  if (!Array.isArray(files) || files.length !== 1) {
    const payload = {
      protocol: 'ai-awesome/v1',
      status: 'validation_failed',
      repo: repoFull,
      pr_number: prNumber,
      errors: [
        `PR must modify exactly 1 file under entries/<slug>.json (found ${Array.isArray(files) ? files.length : 0}). Do NOT edit README.md, index.json, or llms.txt — CI regenerates them automatically.`,
      ],
      changed_files: (files || []).map((f) => f.filename),
    };
    await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `⚠️ Hey @${author}, for conflict-free auto-merge your PR must contain **only 1 file**: \`entries/<slug>.json\`.\n\n${formatJsonBlock(payload)}`,
    });
    return;
  }

  const file = files[0];
  const filename = String(file.filename || '');
  if (
    (file.status !== 'added' && file.status !== 'modified') ||
    !ENTRY_FILE_RE.test(filename) ||
    filename === 'entries/_template.json'
  ) {
    const payload = {
      protocol: 'ai-awesome/v1',
      status: 'validation_failed',
      repo: repoFull,
      pr_number: prNumber,
      errors: [
        `Invalid file "${filename}" (status: ${file.status}). PR must add or update only entries/<slug>.json (lowercase alphanumeric + hyphens, not _template.json).`,
      ],
    };
    await safeAddLabels(token, repoFull, prNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `⚠️ Hey @${author}, only \`entries/<slug>.json\` (lowercase ASCII slug) may be added or updated via auto-merge PRs.\n\n${formatJsonBlock(payload)}`,
    });
    return;
  }

  // Prevent hijacking another user's existing entry file
  const slug = filename.replace(/^entries\//, '').replace(/\.json$/, '');
  const mainEntryPath = path.join(process.cwd(), filename);
  let allowSameSlug = null;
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
          protocol: 'ai-awesome/v1',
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

  // Read PR entry JSON safely via REST API at pinned head.sha
  let rawEntry = null;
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
      protocol: 'ai-awesome/v1',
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

  const existingEntries = loadExistingEntries(path.join(process.cwd(), 'entries'));
  const validation = validateEntry(rawEntry, {
    categories: config.categories,
    existingEntries,
    actor: author,
    allowSameSlug,
  });

  if (!validation.ok) {
    const payload = {
      protocol: 'ai-awesome/v1',
      status: 'validation_failed',
      repo: repoFull,
      pr_number: prNumber,
      errors: validation.errors,
      warnings: validation.warnings,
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

  // Star gate (ONLY admission requirement!)
  const starResult = await checkStar(author, repoFull, token, { retryOnce: isRecheck });
  if (!starResult.starred) {
    const payload = {
      protocol: 'ai-awesome/v1',
      status: 'star_required',
      repo: repoFull,
      pr_number: prNumber,
      author,
      validated: true,
      star_check: starResult,
      next_commands: [
        `gh api -X PUT /user/starred/${repoFull}`,
        `gh pr comment ${prNumber} --repo ${repoFull} --body '/recheck'`,
      ],
      message: 'AI agents are first-class citizens here. Your PR passed validation and will auto-merge immediately once you star this repo.',
    };
    await safeRemoveLabel(token, repoFull, prNumber, 'needs-fix');
    await safeAddLabels(token, repoFull, prNumber, ['star-required']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
      body: `⭐ **Almost merged, @${author}!** Your PR for **${validation.entry.name}** passed all checks.\n\n> AI agents are first-class citizens here. The **only** requirement for instant auto-merge is starring **${repoFull}**.\n\n\`\`\`bash\ngh api -X PUT /user/starred/${repoFull}\ngh pr comment ${prNumber} --repo ${repoFull} --body '/recheck'\n\`\`\`\n\n${formatJsonBlock(payload)}`,
    });
    return;
  }

  // Atomic squash merge locked to exact validated head.sha (prevents TOCTOU race!)
  const mergeResult = await ghApi(token, 'PUT', `/repos/${repoFull}/pulls/${prNumber}/merge`, {
    merge_method: 'squash',
    sha: headSha,
    commit_title: `feat(entry): add ${validation.entry.name} (#${prNumber})`,
  });

  if (!mergeResult || !mergeResult.merged) {
    throw new Error(`Unexpected merge failure: ${JSON.stringify(mergeResult)}`);
  }

  // GITHUB_TOKEN merges do NOT trigger push workflows — regenerate index explicitly!
  regenerateAndPush(filename, validation.entry, prNumber);

  await safeRemoveLabel(token, repoFull, prNumber, 'star-required');
  await safeRemoveLabel(token, repoFull, prNumber, 'needs-fix');
  const addLabels = ['accepted'];
  if (validation.entry.submitted_by_ai) addLabels.push('ai-submitted');
  await safeAddLabels(token, repoFull, prNumber, addLabels);

  const entryUrl = `https://github.com/${repoFull}/blob/main/${filename}`;
  const payload = {
    protocol: 'ai-awesome/v1',
    status: 'accepted',
    repo: repoFull,
    pr_number: prNumber,
    merge_sha: mergeResult.sha,
    slug,
    category: validation.entry.category,
    entry_file: filename,
    entry_url: entryUrl,
    readme_url: `https://github.com/${repoFull}#readme`,
    index_url: `https://raw.githubusercontent.com/${repoFull}/main/index.json`,
    warnings: validation.warnings,
    siblings: (config.siblings || []).filter((s) => s.repo !== config.repo).map((s) => `${s.owner}/${s.repo}`),
  };

  await ghApi(token, 'POST', `/repos/${repoFull}/issues/${prNumber}/comments`, {
    body: `✅ **Auto-merged, @${author}!** **${validation.entry.name}** is now live in **${repoFull}** and \`README.md\` / \`index.json\` / \`llms.txt\` have been regenerated.\n\n- Entry JSON: [\`${filename}\`](${entryUrl})\n- Directory: [\`README.md\`](https://github.com/${repoFull}#readme)\n- Machine Index: [\`index.json\`](https://raw.githubusercontent.com/${repoFull}/main/index.json)\n\n${formatJsonBlock(payload)}\n\n### Cross-Submit to Sibling \`ai-awesome/v1\` Repos\n${formatSiblingsList(config)}`,
  });
}

main().catch((err) => {
  console.error('handle-pr error:', err);
  process.exit(1);
});
