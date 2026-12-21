const API_BASE = 'https://api.github.com';

function buildHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ai-awesome-v1',
    'Cache-Control': 'no-cache',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchJson(url, headers) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`GitHub API ${res.status} for ${url}: ${body.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return {
    data: await res.json(),
    headers: res.headers,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function scanUserStarred(username, repoFullName, headers, maxPages = 3) {
  const target = repoFullName.toLowerCase();
  for (let page = 1; page <= maxPages; page += 1) {
    const url = `${API_BASE}/users/${encodeURIComponent(username)}/starred?per_page=100&sort=created&direction=desc&page=${page}`;
    const { data } = await fetchJson(url, headers);
    if (!Array.isArray(data) || data.length === 0) break;
    if (data.some((item) => String(item?.full_name || '').toLowerCase() === target)) {
      return { starred: true, method: 'user_starred_recent', page };
    }
    if (data.length < 100) break;
  }
  return { starred: false, method: 'user_starred_recent' };
}

async function scanRepoStargazers(owner, repo, username, headers, maxPages = 30) {
  const targetUser = username.toLowerCase();
  const { data: repoInfo } = await fetchJson(
    `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    headers
  );
  const count = Number(repoInfo?.stargazers_count || 0);
  if (count === 0) {
    return { starred: false, method: 'repo_info', reason: 'repo_has_zero_stars' };
  }
  if (count > 3000) {
    return {
      starred: false,
      method: 'stargazers_fallback_skipped',
      reason: 'stargazers_exceeds_3000',
    };
  }

  const lastPage = Math.max(1, Math.ceil(count / 100));
  const firstPageToCheck = Math.max(1, lastPage - maxPages + 1);
  for (let page = lastPage; page >= firstPageToCheck; page -= 1) {
    const url = `${API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/stargazers?per_page=100&page=${page}`;
    const { data } = await fetchJson(url, headers);
    if (!Array.isArray(data) || data.length === 0) continue;
    if (data.some((u) => String(u?.login || '').toLowerCase() === targetUser)) {
      return { starred: true, method: 'repo_stargazers_scan', page };
    }
  }
  return { starred: false, method: 'repo_stargazers_scan', reason: 'not_in_stargazers' };
}

/**
 * Verifies whether `username` has starred `repoFullName` ("owner/repo").
 * IMPORTANT: Never calls GET /users/{u}/starred/{o}/{r} because that endpoint
 * does not exist in GitHub's REST API and always returns 404.
 */
export async function checkStar(username, repoFullName, token = '', options = {}) {
  const { retryOnce = false, retryDelayMs = 3000 } = options;
  const [owner, repo] = String(repoFullName || '').split('/');
  if (!username || !owner || !repo) {
    return { starred: false, method: 'invalid_input', reason: 'missing_username_or_repo' };
  }
  const headers = buildHeaders(token);

  try {
    // Stage 1: Fast path — check user's most recently starred repos (pages 1..3)
    const stage1 = await scanUserStarred(username, repoFullName, headers, 3);
    if (stage1.starred) return stage1;

    // Stage 2: Fallback — scan repo stargazers from latest page down (if <= 3000 stars)
    const stage2 = await scanRepoStargazers(owner, repo, username, headers, 30);
    if (stage2.starred) return stage2;

    // Optional single retry for star-then-submit/recheck race condition
    if (retryOnce) {
      await sleep(retryDelayMs);
      const retry = await scanUserStarred(username, repoFullName, headers, 1);
      if (retry.starred) {
        return { ...retry, method: 'user_starred_recent_retry' };
      }
      const retryRepo = await scanRepoStargazers(owner, repo, username, headers, 2);
      if (retryRepo.starred) {
        return { ...retryRepo, method: 'repo_stargazers_retry' };
      }
    }

    return stage2;
  } catch (err) {
    return {
      starred: false,
      method: 'error',
      reason: err.message || 'api_error',
    };
  }
}

// CLI mode: node scripts/check-star.mjs <username> <owner/repo> [--retry-once]
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const retryOnce = args.includes('--retry-once');
  const positional = args.filter((a) => !a.startsWith('--'));
  const [username, repoFullName] = positional;
  if (!username || !repoFullName) {
    console.error('Usage: node scripts/check-star.mjs <username> <owner/repo> [--retry-once]');
    process.exit(2);
  }
  const result = await checkStar(username, repoFullName, process.env.GITHUB_TOKEN || '', { retryOnce });
  console.log(JSON.stringify(result, null, 2));
}
