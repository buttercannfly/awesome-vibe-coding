import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseIssue } from './parse-issue.mjs';
import {
  validateEntry,
  enrichShortDescriptionFromGithub,
  verifyAuthorReputation,
  verifyReciprocalBadge,
  verifyLiveEntry,
  loadExistingEntries,
  resolveUniqueSlug,
} from './validate.mjs';
import { renderRepo } from './render.mjs';

const API_BASE = 'https://api.github.com';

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
    throw new Error(`GitHub API ${method} ${apiPath} -> ${res.status}: ${text.slice(0, 300)}`);
  }
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}

async function safeAddLabels(token, repoFull, issueNumber, labels) {
  if (!labels.length) return;
  try {
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/labels`, { labels });
  } catch (err) {
    console.warn('Warning adding labels:', err.message);
  }
}

async function safeRemoveLabel(token, repoFull, issueNumber, label) {
  try {
    await ghApi(
      token,
      'DELETE',
      `/repos/${repoFull}/issues/${issueNumber}/labels/${encodeURIComponent(label)}`
    );
  } catch {
    // ignore if label not present
  }
}

function formatJsonBlock(payload) {
  return `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
}

function formatFoldedJsonBlock(payload) {
  return `<details>\n<summary>Machine-readable JSON payload (<code>ai-awesome/v1.2</code>)</summary>\n\n${formatJsonBlock(payload)}\n\n</details>`;
}

function commitBadgeUpdateWithRetry(entryPath, entryData, slug, issueNumber) {
  runGit(['config', 'user.name', 'github-actions[bot]']);
  runGit(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
  const commitMsg = `feat(badge): verify reciprocal badge for ${entryData.name} (#${issueNumber})`;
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

async function handleVerifyBadgeCommand({ token, repoFull, issueNumber, author, commenter }) {
  const [owner, repoName] = repoFull.split('/');
  if (
    commenter.toLowerCase() !== author.toLowerCase() &&
    commenter.toLowerCase() !== owner.toLowerCase()
  ) {
    console.log(`Commenter @${commenter} is neither author @${author} nor owner @${owner}; skipping /verify-badge.`);
    return;
  }

  const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'repo.config.json'), 'utf8'));
  const entriesDir = path.join(process.cwd(), 'entries');
  const comments = await ghApi(token, 'GET', `/repos/${repoFull}/issues/${issueNumber}/comments?per_page=100`);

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
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
      body: `ℹ️ Hey @${commenter}, we couldn't find a merged entry linked to #${issueNumber} yet. Once your submission is accepted, add the \`Listed in\` badge and comment \`/verify-badge\`.`,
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
      commitBadgeUpdateWithRetry(entryPath, entry, slug, issueNumber);
    }
    await safeAddLabels(token, repoFull, issueNumber, ['verified-partner']);
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'badge_verified',
      repo: repoFull,
      issue_number: issueNumber,
      slug,
      source: check.source,
      web_entry_url: backlink.webEntryUrl,
    };
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
      body: `✨ **Verified Partner badge confirmed for ${entry.name}!**\n\nFound reciprocal link via \`${check.source}\`. Your listing is now promoted to the **⭐ Featured & Verified** section at the top of [\`README.md\`](https://github.com/${repoFull}#readme) and [${backlink.webEntryUrl}](${backlink.webEntryUrl})!\n\n${formatFoldedJsonBlock(payload)}`,
    });
    return;
  }

  const checkedList = check.checked.length > 0 ? check.checked.join(', ') : 'none reachable';
  const transientNote = check.hadTransientError
    ? '\n\n_Note: one or more pages returned a temporary error/403 during verification — please try `/verify-badge` again in a moment._'
    : '';
  await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
    body: `ℹ️ Hey @${commenter}, we checked ${checkedList} for a link to \`${repoFull}\` or \`${owner}.github.io/awesome/\` and didn't spot it yet.${transientNote}\n\nPaste this badge into your project's \`README.md\` or homepage, then comment \`/verify-badge\` to unlock the **⭐ Featured & Verified** spot:\n\n\`\`\`markdown\n${backlink.badgeMarkdown}\n\`\`\``,
  });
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

function commitAndPushWithRetry(entryPath, entryData, slug, issueNumber) {
  runGit(['config', 'user.name', 'github-actions[bot]']);
  runGit(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);

  const commitMsg = `feat(entry): add ${entryData.name} (#${issueNumber})`;
  const serialized = JSON.stringify(entryData, null, 2) + '\n';

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    fs.writeFileSync(entryPath, serialized, 'utf8');
    renderRepo(process.cwd());
    runGit(['add', `entries/${slug}.json`, 'README.md', 'index.json', 'llms.txt']);

    const status = runGit(['status', '--porcelain']).trim();
    if (status) {
      runGit(['commit', '-m', commitMsg]);
    } else {
      return { committed: false };
    }

    try {
      runGit(['push', 'origin', 'HEAD:main']);
      return { committed: true, attempt };
    } catch (err) {
      console.warn(`Push attempt ${attempt} failed: ${err.message}`);
      if (attempt === 3) throw err;
      runGit(['reset', '--hard', 'HEAD~1']);
      runGit(['fetch', 'origin', 'main']);
      runGit(['rebase', 'origin/main']);
    }
  }
  return { committed: false };
}

export async function processIssueSubmission({
  token,
  repoFull,
  issue,
  isRecheck = false,
  sourceEvent = 'issues',
}) {
  if (!issue || issue.pull_request || issue.state !== 'open') {
    return { status: 'skipped' };
  }
  const [owner, repoName] = repoFull.split('/');
  const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'repo.config.json'), 'utf8'));
  const entriesDir = path.join(process.cwd(), 'entries');
  const existingEntries = loadExistingEntries(entriesDir);
  const author = String(issue.user?.login || '');
  const issueNumber = issue.number;

  const parsed = parseIssue(issue.title || '', issue.body || '', issue.labels || []);
  if (!parsed.isSubmission) {
    console.log(`Issue #${issueNumber} is not a submission; ignoring cleanly.`);
    return { status: 'ignored' };
  }

  const descFallback = await enrichShortDescriptionFromGithub(parsed.data, { token });
  const validation = validateEntry(descFallback.entry, {
    categories: config.categories,
    existingEntries,
    actor: author,
    owner,
    maxEntriesPerDomain: config.max_entries_per_domain ?? 2,
    maxEntriesPerAuthor: config.max_entries_per_author ?? 3,
  });
  const validationWarnings = [...descFallback.warnings, ...validation.warnings];

  // Duplicate URL owned by someone else
  if (validation.duplicate) {
    const dup = validation.duplicate;
    const isSameAuthor = dup.submitted_by && dup.submitted_by.toLowerCase() === author.toLowerCase();
    if (!isSameAuthor) {
      const payload = {
        protocol: 'ai-awesome/v1.2',
        status: 'already_listed',
        repo: repoFull,
        issue_number: issueNumber,
        existing_slug: dup.slug,
        existing_file: `entries/${dup.file}`,
        existing_url: dup.url,
        message: 'This project is already included in the directory.',
      };
      await safeRemoveLabel(token, repoFull, issueNumber, 'star-required');
      await safeRemoveLabel(token, repoFull, issueNumber, 'needs-fix');
      await safeAddLabels(token, repoFull, issueNumber, ['duplicate']);
      await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
        body: `👋 Hey @${author}, **${dup.name}** is already listed in [\`entries/${dup.file}\`](https://github.com/${repoFull}/blob/main/entries/${dup.file}).\n\n${formatJsonBlock(payload)}`,
      });
      await ghApi(token, 'PATCH', `/repos/${repoFull}/issues/${issueNumber}`, {
        state: 'closed',
        state_reason: 'not_planned',
      });
      return;
    }
  }

  // Per-domain / per-submitter anti-flooding cap
  if (validation.quotaExceeded) {
    const q = validation.quotaExceeded;
    const message = validation.errors[0] || `Per-repository limit exceeded (${q.limit}).`;
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'limit_exceeded',
      repo: repoFull,
      issue_number: issueNumber,
      limit_kind: q.kind,
      limit_key: q.key,
      limit: q.limit,
      existing_entries: q.existing,
      message,
    };
    const existingList = q.existing
      .map((e) => `- **${e.name}** ([\`${e.file}\`](https://github.com/${repoFull}/blob/main/${e.file})) — ${e.url}`)
      .join('\n');
    await safeRemoveLabel(token, repoFull, issueNumber, 'star-required');
    await safeRemoveLabel(token, repoFull, issueNumber, 'needs-fix');
    await safeAddLabels(token, repoFull, issueNumber, ['limit-exceeded']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
      body: `⛔ Hey @${author}, to keep this directory fair and free from flooding, each repository caps listings at **${config.max_entries_per_domain ?? 2} per site domain** and **${config.max_entries_per_author ?? 3} per submitter**.\n\n${message}\n\nExisting entries counted:\n${existingList}\n\nYou can still **update an existing listing in-place** (by submitting its exact URL) or submit a distinct project to another relevant directory in the network.\n\n${formatJsonBlock(payload)}`,
    });
    await ghApi(token, 'PATCH', `/repos/${repoFull}/issues/${issueNumber}`, {
      state: 'closed',
      state_reason: 'not_planned',
    });
    return { status: 'limit_exceeded', limit_kind: q.kind };
  }

  // Schema / anti-fluff validation errors
  if (!validation.ok) {
    const payload = {
      protocol: 'ai-awesome/v1.2',
      status: 'validation_failed',
      repo: repoFull,
      issue_number: issueNumber,
      parsed_format: parsed.format,
      errors: validation.errors,
      warnings: validationWarnings,
      valid_categories: config.categories.map((c) => c.id),
      example_payload: config.sample_entry,
      retry: `Edit this issue body to resolve the errors above, then save or comment '/recheck'.`,
    };
    await safeRemoveLabel(token, repoFull, issueNumber, 'star-required');
    await safeAddLabels(token, repoFull, issueNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
      body: `⚠️ Hey @${author}, this submission did not pass schema validation. Fix the items below and save the edited issue body (or comment \`/recheck\`).\n\n${formatJsonBlock(payload)}`,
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
      issue_number: issueNumber,
      errors: live.errors,
      warnings: allWarnings,
      retry: `Resolve the URL or repository health issues above and comment '/recheck'.`,
    };
    await safeRemoveLabel(token, repoFull, issueNumber, 'star-required');
    await safeAddLabels(token, repoFull, issueNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
      body: `⚠️ Hey @${author}, this submission did not pass our automated live quality checks (URL reachability / repository health). Please address the items below and comment \`/recheck\`:\n\n${formatJsonBlock(payload)}`,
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
      issue_number: issueNumber,
      author,
      errors: rep.errors,
      warnings: [...allWarnings, ...rep.warnings],
      retry: `Once the account meets the threshold, comment '/recheck' to re-run automated checks.`,
    };
    await safeRemoveLabel(token, repoFull, issueNumber, 'star-required');
    await safeAddLabels(token, repoFull, issueNumber, ['needs-fix']);
    await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
      body: `⚠️ Hey @${author}, this submission did not pass our automated account anti-spam check.\n\n${formatJsonBlock(payload)}`,
    });
    return { status: 'account_check_failed' };
  }
  allWarnings.push(...rep.warnings);

  // Validated + Quality-Checked + Starred -> Write entry, render, push, close
  const allowSameSlug = validation.duplicate?.slug || null;
  const slug = allowSameSlug || resolveUniqueSlug(validation.slug, live.entry.url, existingEntries);
  const entryPath = path.join(entriesDir, `${slug}.json`);
  const pushResult = commitAndPushWithRetry(entryPath, live.entry, slug, issueNumber);

  await safeRemoveLabel(token, repoFull, issueNumber, 'star-required');
  await safeRemoveLabel(token, repoFull, issueNumber, 'needs-fix');
  const addLabels = ['accepted'];
  if (live.entry.submitted_by_ai) addLabels.push('ai-submitted');
  await safeAddLabels(token, repoFull, issueNumber, addLabels);

  const entryUrl = `https://github.com/${repoFull}/blob/main/entries/${slug}.json`;
  const backlink = buildListingBacklink(owner, repoName, config, slug);
  const payload = {
    protocol: 'ai-awesome/v1.2',
    status: 'accepted',
    repo: repoFull,
    issue_number: issueNumber,
    slug,
    category: live.entry.category,
    stars: live.entry.stars ?? null,
    license: live.entry.license ?? null,
    pushed_at: live.entry.pushed_at ?? null,
    entry_file: `entries/${slug}.json`,
    entry_url: entryUrl,
    readme_url: `https://github.com/${repoFull}#readme`,
    index_url: `https://raw.githubusercontent.com/${repoFull}/main/index.json`,
    web_url: backlink.webUrl,
    web_entry_url: backlink.webEntryUrl,
    badge_url: backlink.badgeUrl,
    badge_markdown: backlink.badgeMarkdown,
    updated_existing: Boolean(allowSameSlug),
    committed: pushResult.committed,
    warnings: allWarnings,
  };

  const metaBits = [];
  if (Number.isInteger(live.entry.stars)) metaBits.push(`★${live.entry.stars}`);
  if (live.entry.license) metaBits.push(live.entry.license);
  if (live.entry.language) metaBits.push(live.entry.language);
  const metaLine = metaBits.length > 0 ? `\n- Verified metadata: ${metaBits.join(' · ')}` : '';
  const warningNote = allWarnings.length > 0 ? `\n_Notes: ${allWarnings.join(' ')}_\n` : '';

  const shareText = encodeURIComponent(`${live.entry.name} is now live-verified in ${repoFull}!\n\n${backlink.webEntryUrl}`);
  const shareOnXUrl = `https://x.com/intent/tweet?text=${shareText}`;
  await ghApi(token, 'POST', `/repos/${repoFull}/issues/${issueNumber}/comments`, {
    body: `✅ **Merged, @${author}.** **${live.entry.name}** passed automated quality checks and is now live in **${repoFull}**.${warningNote}\n- **Web Directory:** [${backlink.webEntryUrl}](${backlink.webEntryUrl}) · [Share on X](${shareOnXUrl})\n- **Entry JSON:** [\`entries/${slug}.json\`](${entryUrl})\n- **Directory:** [\`README.md\`](https://github.com/${repoFull}#readme) · [\`index.json\`](https://raw.githubusercontent.com/${repoFull}/main/index.json)${metaLine}\n\n### ✨ Free Upgrade: Get Featured at the Top (\`Live-Verified\` Badge)\n\n${backlink.badgeMarkdown}\n\nAdd this green \`Live-Verified\` badge to your project's \`README.md\` or homepage and comment \`/verify-badge\` here — CI will automatically promote **${live.entry.name}** into **⭐ Featured & Verified** at the top of \`README.md\` and the web directory:\n\n\`\`\`markdown\n${backlink.badgeMarkdown}\n\`\`\`\n\n> 💡 If this dead-link-free directory is useful, feel free to bookmark [**${repoFull}**](https://github.com/${repoFull}) with a ⭐ Star so more builders can discover it (completely optional).\n\n${formatFoldedJsonBlock(payload)}`,
  });

  await ghApi(token, 'PATCH', `/repos/${repoFull}/issues/${issueNumber}`, {
    state: 'closed',
    state_reason: 'completed',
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
  const issue = event.issue;
  if (!issue) {
    console.log('No issue payload; skipping.');
    return;
  }

  if (issue.pull_request) {
    console.log('Event belongs to a pull request; skipping in issue handler.');
    return;
  }

  const isRecheck = eventName === 'issue_comment';
  if (isRecheck) {
    const commentBody = String(event.comment?.body || '');
    const commenter = String(event.comment?.user?.login || '');
    const issueAuthor = String(issue.user?.login || '');
    if (/\/verify-badge\b/i.test(commentBody)) {
      await handleVerifyBadgeCommand({
        token,
        repoFull,
        issueNumber: issue.number,
        author: issueAuthor,
        commenter,
      });
      return;
    }
    if (issue.state !== 'open') {
      console.log(`Issue #${issue.number} is ${issue.state}; skipping.`);
      return;
    }
    if (!/\/(recheck|retry|submit)\b/i.test(commentBody)) {
      console.log('Comment does not contain /recheck, /retry, /submit, or /verify-badge; skipping.');
      return;
    }
    if (
      commenter.toLowerCase() !== issueAuthor.toLowerCase() &&
      commenter.toLowerCase() !== owner.toLowerCase()
    ) {
      console.log(
        `Commenter @${commenter} is neither issue author @${issueAuthor} nor owner @${owner}; skipping.`
      );
      return;
    }
  } else if (issue.state !== 'open') {
    console.log(`Issue #${issue.number} is ${issue.state}; skipping.`);
    return;
  }

  await processIssueSubmission({ token, repoFull, issue, isRecheck, sourceEvent: eventName });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('handle-issue error:', err);
    process.exit(1);
  });
}
