import fs from 'node:fs';
import path from 'node:path';

const BLOCKED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '[::1]',
  'bit.ly',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'shorturl.at',
]);

const SPAM_PHRASE_RE =
  /\b(guaranteed #1|100% free forever|buy now|limited time offer|best ever|#1 rated|click here now|make money fast)\b/i;

const MULTI_TENANT_PATH_HOSTS = new Set([
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'codeberg.org',
  'sr.ht',
  'huggingface.co',
  'npmjs.com',
  'pypi.org',
  'crates.io',
  'packagist.org',
  'rubygems.org',
  'pkg.go.dev',
  'hub.docker.com',
  'chromewebstore.google.com',
  'chrome.google.com',
  'addons.mozilla.org',
  'microsoftedge.microsoft.com',
  'marketplace.visualstudio.com',
  'open-vsx.org',
  'store.steampowered.com',
  'itch.io',
  'apps.apple.com',
  'play.google.com',
  'producthunt.com',
  'smithery.ai',
  'glama.ai',
  'mcp.so',
  'clawhub.ai',
  'cursor.directory',
  'raycast.com',
  'zapier.com',
  'poe.com',
  'discord.com',
  'discord.gg',
  't.me',
  'youtube.com',
  'youtu.be',
  'medium.com',
  'dev.to',
  'substack.com',
  'reddit.com',
  'x.com',
  'twitter.com',
]);

const SUBDOMAIN_HOSTING_ROOTS = [
  'github.io',
  'pages.dev',
  'vercel.app',
  'netlify.app',
  'workers.dev',
  'fly.dev',
  'onrender.com',
  'streamlit.app',
  'hf.space',
  'itch.io',
  'web.app',
  'firebaseapp.com',
  'railway.app',
  'replit.app',
  'lovable.app',
  'notion.site',
  'substack.com',
  'medium.com',
  'blogspot.com',
  'wordpress.com',
  'wixsite.com',
  'webflow.io',
  'framer.website',
  'carrd.co',
  'bubbleapps.io',
  'pythonanywhere.com',
  'herokuapp.com',
  'azurewebsites.net',
  'cloudfront.net',
  's3.amazonaws.com',
  'deno.dev',
  'surge.sh',
  'glitch.me',
  'r2.dev',
  'supabase.co',
];

const TWO_PART_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'com.cn',
  'net.cn',
  'org.cn',
  'com.hk',
  'com.tw',
  'com.sg',
  'com.my',
  'com.ph',
  'com.vn',
  'com.br',
  'com.mx',
  'com.tr',
  'com.ar',
  'com.co',
  'com.pe',
  'com.ua',
  'co.jp',
  'ne.jp',
  'or.jp',
  'co.kr',
  'or.kr',
  'co.in',
  'co.nz',
  'co.za',
  'co.id',
  'co.il',
  'co.th',
]);

export function extractSiteDomainKey(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  let host = '';
  try {
    const parsed = new URL(rawUrl.trim());
    host = parsed.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  } catch {
    return null;
  }
  if (!host || !host.includes('.') || isPrivateIp(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return null;
  }
  for (const root of SUBDOMAIN_HOSTING_ROOTS) {
    if (host === root) return null;
    if (host.endsWith(`.${root}`)) {
      const labels = host.split('.').filter(Boolean);
      const rootCount = root.split('.').length;
      if (labels.length >= rootCount + 1) {
        return labels.slice(-(rootCount + 1)).join('.');
      }
      return null;
    }
  }
  if (MULTI_TENANT_PATH_HOSTS.has(host)) return null;
  const labels = host.split('.').filter(Boolean);
  if (labels.length < 2) return null;
  const lastTwo = labels.slice(-2).join('.');
  if (TWO_PART_PUBLIC_SUFFIXES.has(lastTwo)) {
    return labels.length >= 3 ? labels.slice(-3).join('.') : null;
  }
  return lastTwo;
}

function isPrivateIp(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function hasDangerousMarkup(value) {
  if (typeof value !== 'string') return false;
  return /<\s*(script|iframe|img|svg|object|embed|style|link|meta)\b|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|on[a-z]+\s*=/i.test(
    value
  );
}

export function countEmojis(value) {
  if (typeof value !== 'string') return 0;
  const matches = value.match(/\p{Extended_Pictographic}/gu);
  return matches ? matches.length : 0;
}

function trimDescription(text, maxLen = 260) {
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen);
  for (let i = slice.length - 1; i >= 100; i -= 1) {
    const ch = slice[i];
    if ('.!?。！？'.includes(ch)) {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) {
        return text.slice(0, i + 1).trim();
      }
    }
  }
  const hard = text.slice(0, maxLen - 3);
  const lastSpace = hard.lastIndexOf(' ');
  const cut = lastSpace >= 100 ? hard.slice(0, lastSpace) : hard;
  return `${cut.replace(/[,;:\-\s]+$/, '')}...`;
}

export function normalizeUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const parsed = new URL(trimmed);
  parsed.protocol = parsed.protocol.toLowerCase();
  parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
  parsed.hash = '';
  const removeKeys = [];
  for (const key of parsed.searchParams.keys()) {
    const k = key.toLowerCase();
    if (k.startsWith('utm_') || k === 'ref' || k === 'fbclid' || k === 'gclid') {
      removeKeys.push(key);
    }
  }
  for (const key of removeKeys) {
    parsed.searchParams.delete(key);
  }
  let out = parsed.toString();
  if (out.endsWith('/')) {
    out = out.slice(0, -1);
  }
  return out;
}

const GITHUB_PLACEHOLDER_RE =
  /^(?:_no\s+response_(?:$|[\s(\-–—:;,.].*)|(?:none|no|n\/a|na|nil|null|not\s+applicable|not\s+available|no\s+(?:github|repo|repository|public\s+repo(?:sitory)?|open[- ]?source)|closed[- ]?source|proprietary|private(?:\s+repo(?:sitory)?)?|hosted\s+service|saas(?:\s+only)?|[-–—]+)(?:$|[\s(\-–—:;,.].*))$/i;

export function isPlaceholderGithubValue(rawValue) {
  if (typeof rawValue !== 'string') return false;
  let s = rawValue.trim();
  if (!s) return true;
  if (
    (s.startsWith('`') && s.endsWith('`') && s.length >= 2) ||
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return true;
  if (/https?:\/\/github\.com\//i.test(s)) return false;
  return GITHUB_PLACEHOLDER_RE.test(s);
}

export function extractGithubRepoUrl(rawUrl) {
  try {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed || isPlaceholderGithubValue(trimmed)) return null;
    const shorthand = trimmed.match(/^([a-z0-9_.-]+)\/([a-z0-9_.-]+)$/i);
    if (shorthand) {
      const owner = shorthand[1];
      const repo = shorthand[2].replace(/\.git$/i, '');
      if (owner && repo) return `https://github.com/${owner}/${repo}`;
    }
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.hostname.toLowerCase().replace(/^www\./, '') !== 'github.com') return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (!/^[a-z0-9_.-]+$/i.test(owner) || !/^[a-z0-9_.-]+$/i.test(repo)) return null;
    return `https://github.com/${owner}/${repo}`;
  } catch {
    return null;
  }
}

export function parseGithubOwnerRepo(rawUrl) {
  const normalized = extractGithubRepoUrl(rawUrl);
  if (!normalized) return null;
  const parts = new URL(normalized).pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  return { owner: parts[0], repo: parts[1] };
}

export function slugify(name, fallbackUrl = '') {
  const fromName = String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
    .replace(/-$/g, '');

  if (fromName.length >= 2) {
    return fromName;
  }

  if (fallbackUrl) {
    try {
      const parsed = new URL(fallbackUrl);
      const parts = parsed.pathname.split('/').filter(Boolean);
      const base =
        parts.length > 0
          ? parts[parts.length - 1].replace(/\.git$/i, '')
          : parsed.hostname.replace(/^www\./i, '').split('.')[0];
      const fromUrl = base
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 64)
        .replace(/-$/g, '');
      if (fromUrl.length >= 2) {
        return fromUrl;
      }
      const hostSlug = parsed.hostname
        .toLowerCase()
        .replace(/^www\./i, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 64)
        .replace(/-$/g, '');
      if (hostSlug.length >= 2) {
        return hostSlug;
      }
    } catch {
      // fall through
    }
  }

  return 'entry-item';
}

export function normalizeCategory(rawCategory, categories = []) {
  const validIds = new Set(categories.map((c) => c.id));
  const fallbackId = validIds.has('other') ? 'other' : categories[categories.length - 1]?.id || 'other';
  const warnings = [];

  if (rawCategory === undefined || rawCategory === null || String(rawCategory).trim() === '') {
    warnings.push(`Category omitted; mapped to '${fallbackId}'.`);
    return { category: fallbackId, warnings };
  }

  const input = String(rawCategory).trim();
  const inputLower = input.toLowerCase();

  for (const cat of categories) {
    if (cat.id.toLowerCase() === inputLower) {
      return { category: cat.id, warnings };
    }
  }

  for (const cat of categories) {
    if (cat.title.toLowerCase() === inputLower) {
      if (cat.id !== input) {
        warnings.push(`Category '${input}' normalized to '${cat.id}'.`);
      }
      return { category: cat.id, warnings };
    }
  }

  const tokens = inputLower.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  let bestCat = null;
  let bestScore = 0;

  for (const cat of categories) {
    if (cat.id === 'other') continue;
    const idLower = cat.id.toLowerCase();
    const titleLower = cat.title.toLowerCase();
    const catTokens = new Set(
      `${idLower} ${titleLower}`.split(/[^a-z0-9]+/).filter((t) => t.length >= 3)
    );

    let score = 0;
    if (idLower.includes(inputLower) || inputLower.includes(idLower)) score += 3;
    if (titleLower.includes(inputLower) || inputLower.includes(titleLower)) score += 2;
    for (const tok of tokens) {
      if (catTokens.has(tok)) {
        score += 2;
      } else {
        for (const ct of catTokens) {
          if (ct.startsWith(tok) || tok.startsWith(ct)) {
            score += 1;
            break;
          }
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestCat = cat;
    }
  }

  if (bestCat && bestScore >= 1) {
    warnings.push(`Category '${input}' mapped to '${bestCat.id}'.`);
    return { category: bestCat.id, warnings };
  }

  warnings.push(`Category '${input}' mapped to '${fallbackId}'.`);
  return { category: fallbackId, warnings };
}

export function normalizeTags(rawTags) {
  let list = [];
  if (Array.isArray(rawTags)) {
    list = rawTags;
  } else if (typeof rawTags === 'string') {
    list = rawTags.split(/[,;\n]+/);
  }
  const seen = new Set();
  const result = [];
  for (const item of list) {
    const cleaned = String(item || '')
      .trim()
      .toLowerCase()
      .replace(/^#/, '')
      .replace(/[^a-z0-9.+#-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 24);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
    if (result.length >= 5) break;
  }
  return result;
}

export function coerceBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (['true', 'yes', 'y', '1', 'ai', 'agent', 'bot'].includes(v)) return true;
    if (['false', 'no', 'n', '0', 'human'].includes(v)) return false;
  }
  return null;
}

export function loadExistingEntries(entriesDir) {
  if (!fs.existsSync(entriesDir)) return [];
  const files = fs
    .readdirSync(entriesDir)
    .filter((f) => f.endsWith('.json') && f !== '_template.json')
    .sort();
  const entries = [];
  for (const file of files) {
    const fullPath = path.join(entriesDir, file);
    try {
      const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      entries.push({
        file,
        slug: file.replace(/\.json$/i, ''),
        data,
      });
    } catch {
      // skip malformed existing files defensively
    }
  }
  return entries;
}

export function resolveUniqueSlug(baseSlug, url, existingEntries, allowSameSlug = null) {
  const bySlug = new Map(existingEntries.map((e) => [e.slug, e]));
  let normalizedTarget = '';
  try {
    normalizedTarget = normalizeUrl(url);
  } catch {
    normalizedTarget = '';
  }

  if (allowSameSlug && baseSlug === allowSameSlug) {
    return baseSlug;
  }

  const existing = bySlug.get(baseSlug);
  if (!existing) return baseSlug;

  try {
    if (normalizedTarget && normalizeUrl(existing.data?.url || '') === normalizedTarget) {
      return baseSlug;
    }
  } catch {
    // ignore
  }

  let suffix = '';
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parsed.hostname.toLowerCase().replace(/^www\./, '') === 'github.com' && parts.length >= 2) {
      suffix = parts[0];
    } else {
      suffix = parsed.hostname.replace(/^www\./i, '').split('.')[0];
    }
  } catch {
    suffix = 'item';
  }
  const cleanSuffix = slugify(suffix).slice(0, 20) || 'item';
  const candidate = `${baseSlug.slice(0, 64 - cleanSuffix.length - 1)}-${cleanSuffix}`
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!bySlug.has(candidate)) return candidate;

  let n = 2;
  while (bySlug.has(`${candidate.slice(0, 58)}-${n}`)) {
    n += 1;
  }
  return `${candidate.slice(0, 58)}-${n}`;
}

export function validateEntry(rawEntry, options = {}) {
  const {
    categories = [],
    existingEntries = [],
    actor = '',
    owner = '',
    allowSameSlug = null,
    maxEntriesPerDomain = 2,
    maxEntriesPerAuthor = 3,
    today = new Date().toISOString().slice(0, 10),
  } = options;

  const errors = [];
  const warnings = [];
  let duplicate = null;
  let quotaExceeded = null;

  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    return {
      ok: false,
      errors: ['Submission must be a JSON object.'],
      warnings,
      duplicate: null,
      quotaExceeded: null,
      entry: null,
      slug: null,
    };
  }

  // Name
  const rawName = rawEntry.name;
  let name = '';
  if (typeof rawName !== 'string') {
    errors.push('Field "name" is required and must be a string (2-80 chars).');
  } else {
    if (/[\r\n]/.test(rawName)) {
      errors.push('Field "name" must be a single line (no newlines).');
    }
    name = rawName.replace(/[\r\n]+/g, ' ').trim();
    if (name.length < 2 || name.length > 80) {
      errors.push('Field "name" must be between 2 and 80 characters.');
    }
    if (/<[^>]+>/.test(name) || hasDangerousMarkup(name)) {
      errors.push('Field "name" must not contain raw HTML tags or dangerous markup.');
    }
  }

  // URL
  let url = '';
  let normalizedUrl = '';
  if (typeof rawEntry.url !== 'string' || !rawEntry.url.trim()) {
    errors.push('Field "url" is required and must be a valid https:// URL.');
  } else {
    const trimmedUrl = rawEntry.url.trim();
    if (trimmedUrl.length > 300) {
      errors.push('Field "url" must be at most 300 characters.');
    } else if (hasDangerousMarkup(trimmedUrl)) {
      errors.push('Field "url" contains forbidden markup or scheme.');
    } else {
      try {
        const parsed = new URL(trimmedUrl);
        const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
        if (parsed.protocol !== 'https:') {
          errors.push('Field "url" must use https://.');
        } else if (BLOCKED_HOSTS.has(host) || isPrivateIp(host) || !host.includes('.')) {
          errors.push(
            `Field "url" host "${host}" is not allowed (no localhost, private IPs, or URL shorteners).`
          );
        } else {
          url = trimmedUrl;
          normalizedUrl = normalizeUrl(trimmedUrl);
        }
      } catch {
        errors.push('Field "url" is not a valid URL.');
      }
    }
  }

  // Description + anti-fluff hygiene
  let description = '';
  if (typeof rawEntry.description !== 'string' || !rawEntry.description.trim()) {
    errors.push('Field "description" is required and must be 15-260 characters.');
  } else {
    description = rawEntry.description.replace(/\s+/g, ' ').trim();
    if (hasDangerousMarkup(description)) {
      errors.push('Field "description" contains forbidden HTML or script content.');
    }
    if (/!!!+/.test(description)) {
      errors.push('Field "description" must avoid hype punctuation (no repeated "!!!").');
    }
    if (countEmojis(description) >= 4) {
      errors.push('Field "description" must be factual and concise (fewer than 4 emojis).');
    }
    if (SPAM_PHRASE_RE.test(description)) {
      errors.push('Field "description" contains promotional fluff phrasing; use a neutral summary.');
    }
    if (description.length < 15) {
      errors.push(
        `Field "description" must be between 15 and 260 characters (got ${description.length}).`
      );
    } else if (description.length > 600) {
      errors.push(
        `Field "description" must be between 15 and 260 characters (max 600 with auto-trim; got ${description.length}).`
      );
    } else if (description.length > 260) {
      const originalLen = description.length;
      description = trimDescription(description, 260);
      warnings.push(
        `Description exceeded 260 characters (${originalLen}) and was trimmed to ${description.length} characters.`
      );
    }
  }

  // Category (graceful normalization)
  const catResult = normalizeCategory(rawEntry.category, categories);
  const category = catResult.category;
  warnings.push(...catResult.warnings);

  // Tags
  const tags = normalizeTags(rawEntry.tags);

  // GitHub URL
  let github = null;
  if (typeof rawEntry.github === 'string' && rawEntry.github.trim()) {
    const gh = rawEntry.github.trim();
    if (isPlaceholderGithubValue(gh)) {
      if (url) github = extractGithubRepoUrl(url);
    } else {
      const extracted = extractGithubRepoUrl(gh);
      if (!extracted) {
        errors.push('Field "github" must be a valid https://github.com/<owner>/<repo> URL if provided.');
      } else {
        github = extracted;
      }
    }
  } else if (url) {
    github = extractGithubRepoUrl(url);
  }

  // License
  let license = null;
  if (typeof rawEntry.license === 'string' && rawEntry.license.trim()) {
    const cleaned = rawEntry.license.replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!hasDangerousMarkup(cleaned) && !/<[^>]+>/.test(cleaned) && cleaned !== 'NOASSERTION') {
      license = cleaned;
    }
  }

  // Optional verified metadata
  let stars = null;
  if (Number.isInteger(rawEntry.stars) && rawEntry.stars >= 0) {
    stars = rawEntry.stars;
  }

  let language = null;
  if (typeof rawEntry.language === 'string' && rawEntry.language.trim()) {
    const cleaned = rawEntry.language.replace(/\s+/g, ' ').trim().slice(0, 32);
    if (!hasDangerousMarkup(cleaned) && !/<[^>]+>/.test(cleaned)) {
      language = cleaned;
    }
  }

  let pushedAt = null;
  if (typeof rawEntry.pushed_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawEntry.pushed_at.trim())) {
    pushedAt = rawEntry.pushed_at.trim();
  }

  const affiliation = coerceBoolean(rawEntry.affiliation);

  // Agent & submitted_by_ai
  let agent = null;
  if (typeof rawEntry.agent === 'string' && rawEntry.agent.trim()) {
    const cleaned = rawEntry.agent.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!hasDangerousMarkup(cleaned) && !/<[^>]+>/.test(cleaned)) {
      agent = cleaned;
    }
  }

  let submittedByAi = coerceBoolean(rawEntry.submitted_by_ai);
  if (submittedByAi === null) {
    submittedByAi = Boolean(agent && agent.toLowerCase() !== 'human');
  }

  // submitted_by
  let submittedBy = '';
  if (typeof rawEntry.submitted_by === 'string' && rawEntry.submitted_by.trim()) {
    submittedBy = rawEntry.submitted_by.trim().replace(/^@/, '').slice(0, 40);
  } else if (actor) {
    submittedBy = String(actor).trim().replace(/^@/, '').slice(0, 40);
  }
  if (!submittedBy) {
    submittedBy = 'community';
  }

  // added_at
  let addedAt = today;
  if (typeof rawEntry.added_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawEntry.added_at.trim())) {
    addedAt = rawEntry.added_at.trim();
  }

  // Duplicate check
  if (normalizedUrl && existingEntries.length > 0) {
    for (const item of existingEntries) {
      if (allowSameSlug && item.slug === allowSameSlug) continue;
      try {
        const existingNorm = normalizeUrl(item.data?.url || '');
        if (existingNorm && existingNorm === normalizedUrl) {
          duplicate = {
            slug: item.slug,
            file: item.file,
            name: item.data?.name || item.slug,
            url: item.data?.url || '',
            submitted_by: item.data?.submitted_by || '',
          };
          const sameAuthor =
            actor &&
            item.data?.submitted_by &&
            item.data.submitted_by.toLowerCase() === actor.toLowerCase();
          if (!sameAuthor) {
            errors.push(
              `Duplicate URL: already listed as "${duplicate.name}" in entries/${duplicate.file}.`
            );
          }
          break;
        }
      } catch {
        // ignore invalid existing url
      }
    }
  }

  // Per-domain and per-submitter anti-flooding caps (per repository)
  const cleanActor = String(actor || '').trim();
  const cleanActorLower = cleanActor.toLowerCase();
  const isOwner = Boolean(owner && cleanActorLower && cleanActorLower === String(owner).trim().toLowerCase());
  const isSameAuthorDuplicate = Boolean(
    duplicate &&
      cleanActorLower &&
      duplicate.submitted_by &&
      duplicate.submitted_by.toLowerCase() === cleanActorLower
  );
  const isUpdatingOwnExisting = Boolean(
    isSameAuthorDuplicate || (allowSameSlug && existingEntries.some((item) => item.slug === allowSameSlug))
  );

  if (!isOwner && !isUpdatingOwnExisting && !duplicate && existingEntries.length > 0) {
    if (normalizedUrl && typeof maxEntriesPerDomain === 'number' && maxEntriesPerDomain > 0) {
      const siteKey = extractSiteDomainKey(url);
      if (siteKey) {
        const domainMatches = existingEntries.filter(
          (item) => extractSiteDomainKey(item.data?.url || '') === siteKey
        );
        if (domainMatches.length >= maxEntriesPerDomain) {
          quotaExceeded = {
            kind: 'domain_limit',
            key: siteKey,
            limit: maxEntriesPerDomain,
            existing: domainMatches.map((m) => ({
              slug: m.slug,
              file: `entries/${m.file}`,
              name: m.data?.name || m.slug,
              url: m.data?.url || '',
            })),
          };
          errors.push(
            `Domain limit exceeded: "${siteKey}" already has ${domainMatches.length} entries in this repository (limit ${maxEntriesPerDomain} per domain per repo). Update an existing listing instead of adding more subpages.`
          );
        }
      }
    }

    if (
      !quotaExceeded &&
      cleanActorLower &&
      cleanActorLower !== 'community' &&
      typeof maxEntriesPerAuthor === 'number' &&
      maxEntriesPerAuthor > 0
    ) {
      const authorMatches = existingEntries.filter(
        (item) => String(item.data?.submitted_by || '').trim().toLowerCase() === cleanActorLower
      );
      if (authorMatches.length >= maxEntriesPerAuthor) {
        quotaExceeded = {
          kind: 'author_limit',
          key: cleanActor,
          limit: maxEntriesPerAuthor,
          existing: authorMatches.map((m) => ({
            slug: m.slug,
            file: `entries/${m.file}`,
            name: m.data?.name || m.slug,
            url: m.data?.url || '',
          })),
        };
        errors.push(
          `Submitter limit exceeded: @${cleanActor} already has ${authorMatches.length} entries in this repository (limit ${maxEntriesPerAuthor} per submitter per repo). Update an existing listing or submit to another relevant directory in the network.`
        );
      }
    }
  }

  const slug = duplicate?.slug || slugify(name, url);
  const entry = {
    name,
    url,
    description,
    category,
  };
  if (tags.length > 0) entry.tags = tags;
  if (github) entry.github = github;
  if (license) entry.license = license;
  if (stars !== null) entry.stars = stars;
  if (language) entry.language = language;
  if (pushedAt) entry.pushed_at = pushedAt;
  if (affiliation !== null) entry.affiliation = affiliation;
  entry.submitted_by = submittedBy;
  entry.submitted_by_ai = submittedByAi;
  if (agent) entry.agent = agent;
  entry.added_at = addedAt;

  // Never trust user-supplied verified_badge fields; preserve only from existing verified entry
  const existingMatch = allowSameSlug
    ? existingEntries.find((item) => item.slug === allowSameSlug)
    : duplicate
      ? existingEntries.find((item) => item.slug === duplicate.slug)
      : null;
  if (existingMatch?.data?.verified_badge === true) {
    entry.verified_badge = true;
    if (
      typeof existingMatch.data.badge_verified_at === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(existingMatch.data.badge_verified_at)
    ) {
      entry.badge_verified_at = existingMatch.data.badge_verified_at;
    }
  }

  // Preserve server-managed velocity & health telemetry from existing entry only
  if (existingMatch?.data) {
    if (Number.isInteger(existingMatch.data.stars_prev) && existingMatch.data.stars_prev >= 0) {
      entry.stars_prev = existingMatch.data.stars_prev;
    }
    if (Number.isInteger(existingMatch.data.stars_delta_7d) && existingMatch.data.stars_delta_7d >= 0) {
      entry.stars_delta_7d = existingMatch.data.stars_delta_7d;
    }
    if (typeof existingMatch.data.checked_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(existingMatch.data.checked_at)) {
      entry.checked_at = existingMatch.data.checked_at;
    }
    if (existingMatch.data.health_status === 'stale') {
      entry.health_status = 'stale';
    }
    if (Number.isInteger(existingMatch.data.consecutive_failures) && existingMatch.data.consecutive_failures > 0) {
      entry.consecutive_failures = existingMatch.data.consecutive_failures;
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    duplicate,
    quotaExceeded,
    entry,
    slug,
  };
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verifies whether a listed project's GitHub README or homepage displays a
 * reciprocal link/badge back to this directory or the searchable web hub.
 * Distinguishes transient errors from confirmed removals so weekly checks
 * never revoke Verified status on temporary timeouts or 403s.
 */
export async function verifyReciprocalBadge(entry, options = {}) {
  const { owner = 'buttercannfly', repo = '', token = '' } = options;
  const shortSlug = String(repo || '').replace(/^awesome-/, '');
  const patterns = [];
  if (owner && repo) {
    patterns.push(`github\\.com\\/${escapeRegExp(owner)}\\/${escapeRegExp(repo)}(?=[/"')\\]\\?#\\s]|$)`);
  }
  if (owner && shortSlug) {
    patterns.push(`${escapeRegExp(owner)}\\.github\\.io\\/awesome\\/${escapeRegExp(shortSlug)}(?=[/"')\\]\\?#\\s]|$)`);
  }
  if (owner) {
    patterns.push(`${escapeRegExp(owner)}\\.github\\.io\\/awesome(?=[/"')\\]\\?#\\s]|$)`);
  }
  if (patterns.length === 0) {
    return { verified: false, checked: [], hadTransientError: false };
  }
  const matchRe = new RegExp(patterns.join('|'), 'i');
  const checked = [];
  let hadTransientError = false;

  const gh = parseGithubOwnerRepo(entry?.github || entry?.url || '');
  if (gh) {
    checked.push(`GitHub README (${gh.owner}/${gh.repo})`);
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ai-awesome-badge-check/1.2',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const res = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/readme`,
        { headers, signal: AbortSignal.timeout(10000) }
      );
      if (res.ok) {
        const meta = await res.json();
        if (meta?.encoding === 'base64' && typeof meta.content === 'string') {
          const decoded = Buffer.from(meta.content.replace(/\s+/g, ''), 'base64')
            .toString('utf8')
            .slice(0, 250000);
          if (matchRe.test(decoded)) {
            return { verified: true, source: 'github_readme', checked, hadTransientError };
          }
        }
      } else if (res.status === 403 || res.status === 429 || res.status >= 500) {
        hadTransientError = true;
      }
    } catch {
      hadTransientError = true;
    }
  }

  const entryUrl = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (entryUrl && /^https:\/\//i.test(entryUrl) && !parseGithubOwnerRepo(entryUrl)) {
    checked.push(entryUrl);
    try {
      const res = await fetch(entryUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': `ai-awesome-badge-check/1.2 (+https://github.com/${owner})` },
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const html = (await res.text()).slice(0, 250000);
        if (matchRe.test(html)) {
          return { verified: true, source: 'homepage', checked, hadTransientError };
        }
      } else if (res.status === 403 || res.status === 429 || res.status >= 500) {
        hadTransientError = true;
      }
    } catch {
      hadTransientError = true;
    }
  }

  return { verified: false, checked, hadTransientError };
}

/**
 * Compliant account-reputation anti-spam check (replaces star-gating).
 * Requires account age >= minAccountAgeDays OR public_repos >= minPublicRepos.
 * Fails open on transient API/network errors so valid submissions are not blocked.
 */
export async function verifyAuthorReputation(username, options = {}) {
  const {
    token = '',
    owner = '',
    minAccountAgeDays = 7,
    minPublicRepos = 1,
    now = Date.now(),
  } = options;
  if (!username || !String(username).trim()) {
    return { ok: false, errors: ['Missing submitting GitHub username.'], warnings: [] };
  }
  const cleanUser = String(username).trim();
  if (owner && cleanUser.toLowerCase() === String(owner).toLowerCase()) {
    return { ok: true, errors: [], warnings: [], bypassed: 'owner' };
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ai-awesome-ci/1.2',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(`https://api.github.com/users/${encodeURIComponent(cleanUser)}`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) {
      return {
        ok: false,
        errors: [`GitHub account @${cleanUser} could not be verified (HTTP 404).`],
        warnings: [],
      };
    }
    if (!res.ok) {
      return {
        ok: true,
        errors: [],
        warnings: [`GitHub account check returned HTTP ${res.status}; skipped anti-spam reputation check.`],
      };
    }
    const data = await res.json();
    const ageDays = data?.created_at ? (now - new Date(data.created_at).getTime()) / 86400000 : 0;
    const publicRepos = Number(data?.public_repos || 0);
    if (ageDays >= minAccountAgeDays || publicRepos >= minPublicRepos) {
      return { ok: true, errors: [], warnings: [], ageDays: Math.floor(ageDays), publicRepos };
    }
    return {
      ok: false,
      errors: [
        `Account @${cleanUser} did not meet automated anti-spam threshold (account must be at least ${minAccountAgeDays} days old or have at least ${minPublicRepos} public repository; got ${Math.floor(ageDays)}d old, ${publicRepos} public repos).`,
      ],
      warnings: [],
    };
  } catch (err) {
    return {
      ok: true,
      errors: [],
      warnings: [`GitHub account check error (${err.message}); skipped anti-spam reputation check.`],
    };
  }
}

/**
 * Fallback: if a submission provides a very short description (< 15 chars) for a
 * public non-fork GitHub repository, try auto-filling from the repository's own
 * GitHub description before rejecting on length. Never masks dangerous markup.
 */
export async function enrichShortDescriptionFromGithub(rawEntry, options = {}) {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    return { entry: rawEntry, warnings: [] };
  }
  const currentDesc =
    typeof rawEntry.description === 'string'
      ? rawEntry.description.replace(/\s+/g, ' ').trim()
      : '';
  if (currentDesc.length >= 15 || hasDangerousMarkup(currentDesc)) {
    return { entry: rawEntry, warnings: [] };
  }

  const ghTarget = parseGithubOwnerRepo(rawEntry.github || rawEntry.url || '');
  if (!ghTarget) {
    return { entry: rawEntry, warnings: [] };
  }

  const { token = '' } = options;
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(ghTarget.owner)}/${encodeURIComponent(ghTarget.repo)}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ai-awesome-ci/1.2',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(apiUrl, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      return { entry: rawEntry, warnings: [] };
    }
    const data = await res.json();
    if (
      !data ||
      data.private ||
      data.archived ||
      data.disabled ||
      data.fork ||
      typeof data.description !== 'string'
    ) {
      return { entry: rawEntry, warnings: [] };
    }
    const ghDesc = data.description.replace(/\s+/g, ' ').trim();
    if (ghDesc.length >= 15 && !hasDangerousMarkup(ghDesc)) {
      return {
        entry: { ...rawEntry, description: ghDesc },
        warnings: [
          `Submitted description was shorter than 15 characters (${currentDesc.length}); auto-filled from GitHub repository description.`,
        ],
      };
    }
  } catch {
    // fail-open cleanly so validateEntry reports the standard description error
  }
  return { entry: rawEntry, warnings: [] };
}

/**
 * Automated live quality verification run BEFORE the community Star check:
 * 1. If GitHub repo URL is present: verify public accessibility, non-archived,
 *    non-disabled, non-fork, and active maintenance window; auto-enrich stars,
 *    pushed_at, language, and SPDX license.
 * 2. If non-GitHub URL: verify live HTTP reachability (2xx/3xx; 403/405/429 allowed
 *    with warning, plus 406/OAuth-401 on Streamable HTTP MCP endpoints;
 *    404/410/5xx/network errors rejected).
 */
export async function verifyLiveEntry(entry, options = {}) {
  const { token = '', maxInactiveDays = 180, requireMcpSignal = false, now = Date.now() } = options;
  const errors = [];
  const warnings = [];
  const enriched = { ...entry };

  const ghTarget = parseGithubOwnerRepo(enriched.github || enriched.url || '');
  const urlIsGithub = Boolean(parseGithubOwnerRepo(enriched.url || ''));

  if (ghTarget) {
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(ghTarget.owner)}/${encodeURIComponent(ghTarget.repo)}`;
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ai-awesome-ci/1.1',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      const res = await fetch(apiUrl, {
        headers,
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 404) {
        errors.push(`GitHub repository ${ghTarget.owner}/${ghTarget.repo} returned 404 (not found or private).`);
      } else if (!res.ok) {
        warnings.push(`GitHub metadata check returned HTTP ${res.status}; skipped repo-health enrichment.`);
      } else {
        const data = await res.json();
        if (data.private) {
          errors.push(`GitHub repository ${data.full_name} is private.`);
        }
        if (data.archived) {
          errors.push(`GitHub repository ${data.full_name} is archived and no longer maintained.`);
        }
        if (data.disabled) {
          errors.push(`GitHub repository ${data.full_name} is disabled.`);
        }
        if (data.fork) {
          errors.push(`GitHub repository ${data.full_name} is a fork; please submit the upstream repository.`);
        }

        if (typeof data.pushed_at === 'string' && data.pushed_at.length >= 10) {
          const pushedDate = data.pushed_at.slice(0, 10);
          enriched.pushed_at = pushedDate;
          if (typeof maxInactiveDays === 'number' && maxInactiveDays > 0) {
            const ageDays = (now - new Date(data.pushed_at).getTime()) / (1000 * 60 * 60 * 24);
            if (ageDays > maxInactiveDays) {
              errors.push(
                `Repository appears inactive (last push ${pushedDate}, limit ${maxInactiveDays} days).`
              );
            }
          }
        }

        if (Number.isInteger(data.stargazers_count) && data.stargazers_count >= 0) {
          enriched.stars = data.stargazers_count;
        }
        if (typeof data.language === 'string' && data.language.trim()) {
          enriched.language = data.language.trim().slice(0, 32);
        }
        const spdx = data.license?.spdx_id;
        if (!enriched.license && typeof spdx === 'string' && spdx && spdx !== 'NOASSERTION') {
          enriched.license = spdx.slice(0, 24);
        }
        if (typeof data.html_url === 'string' && data.html_url.startsWith('https://github.com/')) {
          enriched.github = data.html_url;
        }

        // Optional domain-specific check for MCP repositories (requireMcpSignal)
        if (requireMcpSignal && !data.archived && !data.fork && !data.private) {
          const mcpText = `${data.name || ''} ${data.description || ''} ${(data.topics || []).join(' ')}`;
          let hasMcpSignal = /\bmcp\b|model[-_\s]?context[-_\s]?protocol|fastmcp/i.test(mcpText);
          let hasCodeOrManifest = false;

          try {
            const contentsRes = await fetch(`${apiUrl}/contents`, {
              headers,
              signal: AbortSignal.timeout(10000),
            });
            if (contentsRes.ok) {
              const items = await contentsRes.json();
              if (Array.isArray(items)) {
                const ignoredRe = /^(readme|license|copying|notice|contributing|code_of_conduct|security|changelog|authors)(\.|$)|^\.(gitignore|gitattributes|editorconfig|github|vscode)$/i;
                const names = items.map((x) => String(x?.name || ''));
                hasCodeOrManifest = items.some((x) => {
                  const n = String(x?.name || '');
                  if (ignoredRe.test(n)) return false;
                  return x?.type === 'dir' || x?.type === 'file';
                });
                if (
                  names.some((n) => /^(mcp\.json|server\.json|smithery\.yaml|glama\.json|fastmcp\.json)$/i.test(n))
                ) {
                  hasMcpSignal = true;
                }
                if (!hasMcpSignal && names.some((n) => /^(package\.json|pyproject\.toml|cargo\.toml|go\.mod)$/i.test(n))) {
                  const manifestName = names.find((n) =>
                    /^(package\.json|pyproject\.toml|cargo\.toml|go\.mod)$/i.test(n)
                  );
                  const mRes = await fetch(`${apiUrl}/contents/${encodeURIComponent(manifestName)}`, {
                    headers,
                    signal: AbortSignal.timeout(8000),
                  });
                  if (mRes.ok) {
                    const mMeta = await mRes.json();
                    if (mMeta?.encoding === 'base64' && typeof mMeta.content === 'string') {
                      const decoded = Buffer.from(mMeta.content.replace(/\s+/g, ''), 'base64').toString('utf8');
                      if (/modelcontextprotocol|fastmcp|\bmcp-server\b|\bmcp-client\b|@modelcontextprotocol/i.test(decoded)) {
                        hasMcpSignal = true;
                      }
                    }
                  }
                }
              }
            }
          } catch {
            // If contents endpoint fails transiently, rely on repo metadata without blocking valid submissions
            hasCodeOrManifest = true;
          }

          if (!hasCodeOrManifest) {
            errors.push(
              `GitHub repository ${data.full_name} appears to be empty or README-only (no implementation files or manifest detected).`
            );
          }
          if (!hasMcpSignal) {
            errors.push(
              `Repository ${data.full_name} does not show clear MCP server/client implementation signals (name, topics, description, or manifest).`
            );
          }
        }
      }
    } catch (err) {
      errors.push(`Failed to reach GitHub API for ${ghTarget.owner}/${ghTarget.repo}: ${err.message}`);
    }
  }

  // Live HTTP reachability check for non-GitHub primary URLs
  if (enriched.url && !urlIsGithub) {
    const reqHeaders = {
      'User-Agent': 'ai-awesome-ci/1.1 (+https://github.com/buttercannfly)',
    };
    const isMcpEndpoint = requireMcpSignal || /\/(mcp|sse)(\/|$)/i.test(enriched.url);
    try {
      let res = await fetch(enriched.url, {
        method: 'HEAD',
        redirect: 'follow',
        signal: AbortSignal.timeout(10000),
        headers: reqHeaders,
      });
      if (res.status === 405 || res.status === 501 || res.status === 406) {
        res = await fetch(enriched.url, {
          method: 'GET',
          redirect: 'follow',
          signal: AbortSignal.timeout(10000),
          headers: reqHeaders,
        });
        res.body?.cancel?.().catch(() => {});
      }
      if (res.status === 406 && isMcpEndpoint) {
        res = await fetch(enriched.url, {
          method: 'GET',
          redirect: 'follow',
          signal: AbortSignal.timeout(10000),
          headers: {
            ...reqHeaders,
            Accept: 'application/json, text/event-stream',
          },
        });
        res.body?.cancel?.().catch(() => {});
      }
      if (res.status >= 200 && res.status < 400) {
        // reachable
      } else if (res.status === 403 || res.status === 429) {
        warnings.push(`URL returned HTTP ${res.status} (bot protection); reachability check passed with warning.`);
      } else if (res.status === 405) {
        warnings.push(
          'URL returned HTTP 405 (method not allowed for GET; likely a POST-only API or Streamable HTTP MCP endpoint); reachability check passed with warning.'
        );
      } else if (
        isMcpEndpoint &&
        (res.status === 406 || (res.status === 401 && res.headers.get('www-authenticate')))
      ) {
        warnings.push(
          `URL returned HTTP ${res.status} (authenticated or Streamable HTTP MCP endpoint); reachability check passed with warning.`
        );
      } else {
        errors.push(`URL returned HTTP ${res.status}; please submit a live, publicly reachable https:// URL.`);
      }
    } catch (err) {
      errors.push(`URL is unreachable (${err.message}).`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    entry: enriched,
  };
}
