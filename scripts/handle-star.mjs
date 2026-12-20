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

async function main() {
  const token = process.env.GITHUB_TOKEN || '';
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  const eventPath = process.env.GITHUB_EVENT_PATH || '';
  const repoFull = process.env.GITHUB_REPOSITORY || '';

  if (!token || !eventPath || !repoFull) {
    throw new Error('Missing required GitHub Actions environment variables.');
  }

  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  let stargazer = '';

  if (eventName === 'watch') {
    if (event.action !== 'started') {
      console.log(`Ignoring watch event action "${event.action}".`);
      return;
    }
    stargazer = String(event.sender?.login || '').trim();
  } else if (eventName === 'workflow_dispatch') {
    stargazer = String(process.env.INPUT_USERNAME || event.inputs?.username || '').trim();
  } else {
    console.log(`Unsupported event "${eventName}"; skipping.`);
    return;
  }

  if (!stargazer) {
    console.log('No username resolved for star unlock check; skipping.');
    return;
  }

  // Fast zero-noise path: find open star-required Issues/PRs authored by this user
  const items = await ghApi(
    token,
    'GET',
    `/repos/${repoFull}/issues?state=open&labels=star-required&creator=${encodeURIComponent(stargazer)}&per_page=20&sort=created&direction=asc`
  );

  if (!Array.isArray(items) || items.length === 0) {
    console.log(`No open star-required submissions for @${stargazer}; skipping.`);
    return;
  }

  console.log(`Found ${items.length} open star-required item(s) for @${stargazer}. Verifying star...`);
  const starCheck = await checkStar(stargazer, repoFull, token, {
    retryOnce: true,
    retryDelayMs: 3000,
  });

  if (!starCheck.starred) {
    console.log(
      `@${stargazer} has not starred ${repoFull} (${starCheck.method}: ${starCheck.reason || 'not_starred'}); skipping without posting duplicate comments.`
    );
    return;
  }

  let errorCount = 0;
  for (const item of items) {
    try {
      if (item.pull_request) {
        console.log(`Unlocking PR #${item.number} for @${stargazer}...`);
        const pr = await ghApi(token, 'GET', `/repos/${repoFull}/pulls/${item.number}`);
        await processPrSubmission({
          token,
          repoFull,
          pr,
          isRecheck: true,
          sourceEvent: 'watch',
        });
      } else {
        console.log(`Unlocking Issue #${item.number} for @${stargazer}...`);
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
      console.error(`Failed unlocking #${item.number} for @${stargazer}:`, err);
    }
  }

  if (errorCount > 0) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('handle-star error:', err);
    process.exit(1);
  });
}
