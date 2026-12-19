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

export function extractGithubRepoUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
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

  // 1. Exact ID match
  for (const cat of categories) {
    if (cat.id.toLowerCase() === inputLower) {
      return { category: cat.id, warnings };
    }
  }

  // 2. Exact Title match
  for (const cat of categories) {
    if (cat.title.toLowerCase() === inputLower) {
      if (cat.id !== input) {
        warnings.push(`Category '${input}' normalized to '${cat.id}'.`);
      }
      return { category: cat.id, warnings };
    }
  }

  // 3. Substring / token match on ID or title (excluding 'other' unless exact)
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
  let candidate = `${baseSlug.slice(0, 64 - cleanSuffix.length - 1)}-${cleanSuffix}`.replace(/-+/g, '-').replace(/^-|-$/g, '');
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
    allowSameSlug = null,
    today = new Date().toISOString().slice(0, 10),
  } = options;

  const errors = [];
  const warnings = [];
  let duplicate = null;

  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    return {
      ok: false,
      errors: ['Submission must be a JSON object.'],
      warnings,
      duplicate: null,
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
          errors.push(`Field "url" host "${host}" is not allowed (no localhost, private IPs, or URL shorteners).`);
        } else {
          url = trimmedUrl;
          normalizedUrl = normalizeUrl(trimmedUrl);
        }
      } catch {
        errors.push('Field "url" is not a valid URL.');
      }
    }
  }

  // Description
  let description = '';
  if (typeof rawEntry.description !== 'string' || !rawEntry.description.trim()) {
    errors.push('Field "description" is required and must be 15-260 characters.');
  } else {
    description = rawEntry.description.replace(/\s+/g, ' ').trim();
    if (description.length < 15 || description.length > 260) {
      errors.push(`Field "description" must be between 15 and 260 characters (got ${description.length}).`);
    }
    if (hasDangerousMarkup(description)) {
      errors.push('Field "description" contains forbidden HTML or script content.');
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
    const extracted = extractGithubRepoUrl(gh);
    if (!extracted) {
      errors.push('Field "github" must be a valid https://github.com/<owner>/<repo> URL if provided.');
    } else {
      github = extracted;
    }
  } else if (url) {
    github = extractGithubRepoUrl(url);
  }

  // License
  let license = null;
  if (typeof rawEntry.license === 'string' && rawEntry.license.trim()) {
    const cleaned = rawEntry.license.replace(/\s+/g, ' ').trim().slice(0, 24);
    if (!hasDangerousMarkup(cleaned) && !/<[^>]+>/.test(cleaned)) {
      license = cleaned;
    }
  }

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
            errors.push(`Duplicate URL: already listed as "${duplicate.name}" in entries/${duplicate.file}.`);
          }
          break;
        }
      } catch {
        // ignore invalid existing url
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
  entry.submitted_by = submittedBy;
  entry.submitted_by_ai = submittedByAi;
  if (agent) entry.agent = agent;
  entry.added_at = addedAt;

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    duplicate,
    entry,
    slug,
  };
}
