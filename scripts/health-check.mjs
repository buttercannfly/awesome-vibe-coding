import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadExistingEntries, parseGithubOwnerRepo, verifyReciprocalBadge } from './validate.mjs';
import { renderRepo } from './render.mjs';

const MAX_CHECKS_PER_RUN = 80;
const MAX_URL_CHECKS_PER_RUN = 40;
const MAX_BADGE_CHECKS_PER_RUN = 25;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function applyStarVelocity(entryData, newStars, today) {
  const next = { ...entryData };
  let changed = false;

  if (Number.isInteger(newStars) && newStars >= 0) {
    const oldStars = Number.isInteger(next.stars) && next.stars >= 0 ? next.stars : null;
    if (oldStars !== null && oldStars !== newStars) {
      next.stars_prev = oldStars;
      next.stars_delta_7d = Math.max(0, newStars - oldStars);
      next.stars = newStars;
      changed = true;
    } else if (oldStars === null) {
      next.stars = newStars;
      changed = true;
    }
  }

  if (today && next.checked_at !== today) {
    next.checked_at = today;
    changed = true;
  }

  return { data: next, changed };
}

export function applyUrlHealthCheck(entryData, outcome, today) {
  const next = { ...entryData };
  let changed = false;

  if (outcome === 'ok' || outcome === 'transient') {
    if (outcome === 'ok') {
      if (next.consecutive_failures) {
        delete next.consecutive_failures;
        changed = true;
      }
      if (next.health_status === 'stale') {
        delete next.health_status;
        changed = true;
      }
    }
    if (today && next.checked_at !== today) {
      next.checked_at = today;
      changed = true;
    }
    return { data: next, changed };
  }

  if (outcome === 'dead') {
    const failures = (Number.isInteger(next.consecutive_failures) ? next.consecutive_failures : 0) + 1;
    next.consecutive_failures = failures;
    changed = true;
    if (failures >= 2 && next.health_status !== 'stale') {
      next.health_status = 'stale';
    }
    if (today && next.checked_at !== today) {
      next.checked_at = today;
    }
    return { data: next, changed };
  }

  return { data: next, changed };
}

export async function probeNonGithubUrl(url, { requireMcpSignal = false } = {}) {
  const trimmed = String(url || '').trim();
  if (!/^https:\/\//i.test(trimmed)) return 'transient';
  const isMcpEndpoint = requireMcpSignal || /\/(mcp|sse)(\/|$)/i.test(trimmed);
  const reqHeaders = { 'User-Agent': 'ai-awesome-health-check/1.2 (+https://github.com/buttercannfly)' };
  try {
    let res = await fetch(trimmed, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
      headers: reqHeaders,
    });
    if (res.status === 405 || res.status === 501 || res.status === 406) {
      res = await fetch(trimmed, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(10000),
        headers: reqHeaders,
      });
      res.body?.cancel?.().catch(() => {});
    }
    if (res.status === 406 && isMcpEndpoint) {
      res = await fetch(trimmed, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(10000),
        headers: { ...reqHeaders, Accept: 'application/json, text/event-stream' },
      });
      res.body?.cancel?.().catch(() => {});
    }
    if (
      (res.status >= 200 && res.status < 400) ||
      res.status === 403 ||
      res.status === 405 ||
      res.status === 429
    ) {
      return 'ok';
    }
    if (
      isMcpEndpoint &&
      (res.status === 406 || (res.status === 401 && res.headers.get('www-authenticate')))
    ) {
      return 'ok';
    }
    if (res.status === 404 || res.status === 410) {
      return 'dead';
    }
    return 'transient';
  } catch {
    return 'transient';
  }
}

async function fetchRepoMeta(owner, repo, token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ai-awesome-health-check/1.2',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    { headers, signal: AbortSignal.timeout(10000) }
  );
  if (!res.ok) return { status: res.status, data: null };
  return { status: res.status, data: await res.json() };
}

function runGit(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function main() {
  const repoRoot = process.cwd();
  const token = process.env.GITHUB_TOKEN || '';
  const entriesDir = path.join(repoRoot, 'entries');
  const config = JSON.parse(fs.readFileSync(path.join(repoRoot, 'repo.config.json'), 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  const entries = loadExistingEntries(entriesDir);

  // 1. Refresh GitHub-backed entries + compute stars_delta_7d
  const ghEntries = entries
    .map((item) => ({
      ...item,
      gh: parseGithubOwnerRepo(item.data?.github || item.data?.url || ''),
    }))
    .filter((item) => item.gh)
    .sort((a, b) => {
      const aMissing = !Number.isInteger(a.data?.stars) ? 0 : 1;
      const bMissing = !Number.isInteger(b.data?.stars) ? 0 : 1;
      if (aMissing !== bMissing) return aMissing - bMissing;
      return String(a.data?.checked_at || a.data?.pushed_at || '').localeCompare(
        String(b.data?.checked_at || b.data?.pushed_at || '')
      );
    })
    .slice(0, MAX_CHECKS_PER_RUN);

  let updated = 0;
  let checked = 0;
  const archived = [];

  for (const item of ghEntries) {
    try {
      const { status, data } = await fetchRepoMeta(item.gh.owner, item.gh.repo, token);
      checked += 1;
      if (status === 403 || status === 429) {
        console.warn(`Rate limited (HTTP ${status}); stopping refresh early.`);
        break;
      }
      if (!data) continue;
      if (data.archived) {
        archived.push(`${item.gh.owner}/${item.gh.repo}`);
      }

      const vel = applyStarVelocity(item.data, data.stargazers_count, today);
      const next = vel.data;
      let changed = vel.changed;

      if (typeof data.pushed_at === 'string' && data.pushed_at.length >= 10) {
        const pd = data.pushed_at.slice(0, 10);
        if (next.pushed_at !== pd) {
          next.pushed_at = pd;
          changed = true;
        }
      }
      if (typeof data.language === 'string' && data.language.trim() && next.language !== data.language.trim()) {
        next.language = data.language.trim().slice(0, 32);
        changed = true;
      }
      const spdx = data.license?.spdx_id;
      if (!next.license && typeof spdx === 'string' && spdx && spdx !== 'NOASSERTION') {
        next.license = spdx.slice(0, 24);
        changed = true;
      }

      if (changed) {
        fs.writeFileSync(path.join(entriesDir, item.file), JSON.stringify(next, null, 2) + '\n', 'utf8');
        updated += 1;
      }
      await sleep(80);
    } catch (err) {
      console.warn(`Error refreshing ${item.file}: ${err.message}`);
    }
  }

  console.log(`Health check: checked=${checked}, updated=${updated}, archived_found=${archived.length}`);
  if (archived.length > 0) {
    console.log('Archived entries spotted:', archived.join(', '));
  }

  // 2. Dead-link guard for non-GitHub URLs (2 consecutive 404/410 -> health_status: 'stale')
  const nonGhEntries = loadExistingEntries(entriesDir)
    .filter((item) => item.data?.url && !parseGithubOwnerRepo(item.data.url))
    .sort((a, b) => String(a.data?.checked_at || '').localeCompare(String(b.data?.checked_at || '')))
    .slice(0, MAX_URL_CHECKS_PER_RUN);

  let urlChecked = 0;
  let urlUpdated = 0;
  let staleCount = 0;
  for (const item of nonGhEntries) {
    try {
      const outcome = await probeNonGithubUrl(item.data.url, {
        requireMcpSignal: Boolean(config.require_mcp_signal),
      });
      urlChecked += 1;
      const res = applyUrlHealthCheck(item.data, outcome, today);
      if (res.data.health_status === 'stale') staleCount += 1;
      if (res.changed) {
        fs.writeFileSync(path.join(entriesDir, item.file), JSON.stringify(res.data, null, 2) + '\n', 'utf8');
        urlUpdated += 1;
      }
      await sleep(100);
    } catch (err) {
      console.warn(`Error checking URL for ${item.file}: ${err.message}`);
    }
  }
  console.log(`URL check: scanned=${urlChecked}, updated=${urlUpdated}, marked_stale=${staleCount}`);

  // 3. Reciprocal Verified Partner / Live-Verified badge scan on community entries
  const owner = String(config.owner || 'buttercannfly');
  const repoName = String(config.repo || '');
  const latestEntries = loadExistingEntries(entriesDir);
  const communityEntries = latestEntries
    .filter(
      (item) =>
        item.data?.submitted_by &&
        String(item.data.submitted_by).toLowerCase() !== owner.toLowerCase()
    )
    .sort((a, b) => {
      const av = a.data?.verified_badge ? 0 : 1;
      const bv = b.data?.verified_badge ? 0 : 1;
      if (av !== bv) return av - bv;
      return String(b.data?.added_at || '').localeCompare(String(a.data?.added_at || ''));
    })
    .slice(0, MAX_BADGE_CHECKS_PER_RUN);

  let badgesUpdated = 0;
  for (const item of communityEntries) {
    try {
      const res = await verifyReciprocalBadge(item.data, { owner, repo: repoName, token });
      if (res.verified && item.data.verified_badge !== true) {
        const next = { ...item.data, verified_badge: true, badge_verified_at: today };
        fs.writeFileSync(path.join(entriesDir, item.file), JSON.stringify(next, null, 2) + '\n', 'utf8');
        badgesUpdated += 1;
      } else if (!res.verified && !res.hadTransientError && item.data.verified_badge === true) {
        const next = { ...item.data };
        delete next.verified_badge;
        delete next.badge_verified_at;
        fs.writeFileSync(path.join(entriesDir, item.file), JSON.stringify(next, null, 2) + '\n', 'utf8');
        badgesUpdated += 1;
      }
      await sleep(100);
    } catch (err) {
      console.warn(`Error checking badge for ${item.file}: ${err.message}`);
    }
  }
  console.log(`Badge check: scanned=${communityEntries.length}, updated=${badgesUpdated}`);

  renderRepo(repoRoot);

  if (process.env.GITHUB_ACTIONS === 'true') {
    const status = runGit(['status', '--porcelain']).trim();
    if (!status) {
      console.log('No metadata changes to commit.');
      return;
    }
    runGit(['config', 'user.name', 'github-actions[bot]']);
    runGit(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
    runGit(['add', 'entries/', 'README.md', 'index.json', 'llms.txt']);
    runGit([
      'commit',
      '-m',
      `chore(health): refresh metadata (${updated}), urls (${urlChecked}), badges (${badgesUpdated})`,
    ]);
    runGit(['push', 'origin', 'HEAD:main']);
    console.log('Committed and pushed refreshed metadata.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('health-check error:', err);
    process.exit(1);
  });
}
