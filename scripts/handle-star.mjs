import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkStar } from './check-star.mjs';
import { processIssueSubmission } from './handle-issue.mjs';
import { processPrSubmission } from './handle-pr.mjs';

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

async function processAuthorItems(token, repoFull, author, items, retryOnce) {
  console.log(`Checking ${items.length} open star-required item(s) for @${author}...`);
  const starCheck = await checkStar(author, repoFull, token, {
    retryOnce,
    retryDelayMs: 3000,
  });
  if (!starCheck.starred) {
    console.log(
      `@${author} has not starred ${repoFull} (${starCheck.method}: ${starCheck.reason || 'not_starred'}); skipping without posting duplicate comments.`
    );
    return 0;
  }

  let errorCount = 0;
  for (const item of items) {
    try {
      if (item.pull_request) {
        console.log(`Unlocking PR #${item.number} for @${author}...`);
        const pr = await ghApi(token, 'GET', `/repos/${repoFull}/pulls/${item.number}`);
        await processPrSubmission({
          token,
          repoFull,
          pr,
          isRecheck: true,
          sourceEvent: 'watch',
        });
      } else {
        console.log(`Unlocking Issue #${item.number} for @${author}...`);
        await processIssueSubmission({
          token,
          repoFull,
          issue: item,
          isRecheck: true,
          sourceEvent: 'watch',
        });
      }
    } catch (err) {
      errorCount += 1;
      console.error(`Failed unlocking #${item.number} for @${author}:`, err);
    }
  }
  return errorCount;
}

async function main() {
  const token = process.env.GITHUB_TOKEN || '';
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  const eventPath = process.env.GITHUB_EVENT_PATH || '';
  const repoFull = process.env.GITHUB_REPOSITORY || '';

  if (!token || !eventPath || !repoFull) {
    throw new Error('Missing required GitHub Actions environment variables.');
  }

  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  let targetUser = '';
  let sweepMode = false;

  if (eventName === 'watch') {
    if (event.action !== 'started') {
      console.log(`Ignoring watch event action "${event.action}".`);
      return;
    }
    targetUser = String(event.sender?.login || '').trim();
    if (!targetUser) {
      console.log('No stargazer username resolved; skipping.');
      return;
    }
  } else if (eventName === 'schedule') {
    sweepMode = true;
  } else if (eventName === 'workflow_dispatch') {
    targetUser = String(process.env.INPUT_USERNAME || event.inputs?.username || '').trim();
    if (!targetUser) sweepMode = true;
  } else {
    console.log(`Unsupported event "${eventName}"; skipping.`);
    return;
  }

  if (!sweepMode) {
    const items = await ghApi(
      token,
      'GET',
      `/repos/${repoFull}/issues?state=open&labels=star-required&creator=${encodeURIComponent(targetUser)}&per_page=20&sort=created&direction=asc`
    );
    if (!Array.isArray(items) || items.length === 0) {
      console.log(`No open star-required submissions for @${targetUser}; skipping.`);
      return;
    }
    const errors = await processAuthorItems(token, repoFull, targetUser, items, true);
    if (errors > 0) process.exit(1);
    return;
  }

  // Scheduled/manual sweep fallback: catch any missed watch events without duplicate comments
  const allItems = await ghApi(
    token,
    'GET',
    `/repos/${repoFull}/issues?state=open&labels=star-required&per_page=50&sort=created&direction=asc`
  );
  if (!Array.isArray(allItems) || allItems.length === 0) {
    console.log('No open star-required submissions found during sweep.');
    return;
  }

  const byAuthor = new Map();
  for (const item of allItems) {
    const login = String(item?.user?.login || '').trim();
    if (!login) continue;
    if (!byAuthor.has(login)) byAuthor.set(login, []);
    byAuthor.get(login).push(item);
  }

  console.log(`Sweeping ${allItems.length} open star-required item(s) across ${byAuthor.size} author(s).`);
  let totalErrors = 0;
  for (const [author, items] of byAuthor.entries()) {
    totalErrors += await processAuthorItems(token, repoFull, author, items, false);
  }
  if (totalErrors > 0) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('handle-star error:', err);
    process.exit(1);
  });
}
