const KEY_ALIASES = {
  name: 'name',
  project: 'name',
  project_name: 'name',
  title: 'name',
  tool: 'name',
  tool_name: 'name',
  app: 'name',
  app_name: 'name',
  product: 'name',
  product_name: 'name',
  skill: 'name',
  skill_name: 'name',
  server: 'name',
  server_name: 'name',
  game: 'name',
  game_name: 'name',
  extension: 'name',
  extension_name: 'name',
  plugin: 'name',
  plugin_name: 'name',
  url: 'url',
  project_url: 'url',
  website: 'url',
  website_url: 'url',
  site: 'url',
  link: 'url',
  homepage: 'url',
  homepage_url: 'url',
  home: 'url',
  web: 'url',
  web_url: 'url',
  app_url: 'url',
  tool_url: 'url',
  product_url: 'url',
  project_link: 'url',
  demo: 'url',
  demo_url: 'url',
  description: 'description',
  desc: 'description',
  summary: 'description',
  about: 'description',
  overview: 'description',
  short_description: 'description',
  one_liner: 'description',
  tagline: 'description',
  category: 'category',
  categories: 'category',
  section: 'category',
  tags: 'tags',
  tag: 'tags',
  keywords: 'tags',
  github: 'github',
  github_repo: 'github',
  github_repository: 'github',
  github_url: 'github',
  repo: 'github',
  repo_url: 'github',
  repository: 'github',
  repository_url: 'github',
  source: 'github',
  source_code: 'github',
  license: 'license',
  affiliation: 'affiliation',
  affiliation_self_submission_disclosure: 'affiliation',
  self_submission: 'affiliation',
  submitted_by_ai: 'submitted_by_ai',
  submitted_by_ai_agent: 'submitted_by_ai',
  ai: 'submitted_by_ai',
  agent: 'agent',
  agent_name: 'agent',
  submitted_by: 'submitted_by',
  added_at: 'added_at',
};

const SUBMISSION_PREFIX_RE =
  /^\s*(?:\[\s*(?:(?:new\s+)?(?:tool|project|resource|entry|skill|server|mcp|game|app|plugin|extension|listing|directory)\s+)?(?:submit|submission|add|entry|listing)\s*\]|(?:(?:new\s+)?(?:tool|project|resource|entry|skill|server|mcp|game|app|plugin|extension|listing|directory)\s+)?(?:submit|submission|add|entry)\s*[:\-–—])\s*/i;

function normalizeKey(raw) {
  const k = String(raw || '')
    .toLowerCase()
    .replace(/\(optional\)/g, '')
    .replace(/\?/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return KEY_ALIASES[k] || null;
}

function unquote(value) {
  const s = String(value || '').trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
  return s;
}

function stripMarkdownWrappers(value) {
  let s = unquote(value);
  for (let i = 0; i < 4; i += 1) {
    const prev = s;
    s = s.trim();
    if (
      (s.startsWith('**') && s.endsWith('**') && s.length >= 4) ||
      (s.startsWith('__') && s.endsWith('__') && s.length >= 4)
    ) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith('`') && s.endsWith('`') && s.length >= 2) {
      s = s.slice(1, -1).trim();
    } else {
      s = unquote(s);
    }
    if (s === prev) break;
  }
  return s;
}

function cleanUrlValue(value) {
  const s = stripMarkdownWrappers(value);
  if (!s) return s;
  const mdLink = s.match(/^\[[^\]]*\]\(\s*(https?:\/\/[^\s)<>]+)\s*\)$/i);
  if (mdLink) return mdLink[1];
  const autoLink = s.match(/^<\s*(https?:\/\/[^\s)<>]+)\s*>$/i);
  if (autoLink) return autoLink[1];
  const leadingUrl = s.match(/^(https?:\/\/[^\s)<>]+)(?:\s+\(.*\))?$/i);
  if (leadingUrl) return leadingUrl[1];
  return s;
}

const ISSUE_FORM_NO_RESPONSE_RE = /^_no\s+response_(?:$|[\s(\-–—:;,.])/i;
const GENERIC_EMPTY_VALUE_RE = /^(?:none|n\/a|na|nil|null|[-–—]+)$/i;
const GITHUB_PLACEHOLDER_RE =
  /^(?:_no\s+response_(?:$|[\s(\-–—:;,.].*)|(?:none|no|n\/a|na|nil|null|not\s+applicable|not\s+available|no\s+(?:github|repo|repository|public\s+repo(?:sitory)?|open[- ]?source)|closed[- ]?source|proprietary|private(?:\s+repo(?:sitory)?)?|hosted\s+service|saas(?:\s+only)?|[-–—]+)(?:$|[\s(\-–—:;,.].*))$/i;

function isGithubPlaceholder(value) {
  const s = stripMarkdownWrappers(value);
  if (!s) return true;
  if (/https?:\/\/github\.com\//i.test(s)) return false;
  return GITHUB_PLACEHOLDER_RE.test(s);
}

function parseSimpleYaml(text) {
  const result = {};
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let currentListKey = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') continue;

    if (currentListKey && /^-\s+/.test(trimmed)) {
      const item = unquote(trimmed.replace(/^-\s+/, ''));
      if (item) {
        result[currentListKey].push(item);
      }
      continue;
    }

    const kv = rawLine.match(/^\s*([A-Za-z0-9 _-]+)\s*:\s*(.*)$/);
    if (!kv) {
      currentListKey = null;
      continue;
    }

    const mappedKey = normalizeKey(kv[1]);
    if (!mappedKey) {
      currentListKey = null;
      continue;
    }

    const rawVal = kv[2].trim();
    if (!rawVal) {
      result[mappedKey] = [];
      currentListKey = mappedKey;
      continue;
    }

    currentListKey = null;
    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const inner = rawVal.slice(1, -1).trim();
      result[mappedKey] = inner
        ? inner.split(',').map((p) => unquote(p)).filter(Boolean)
        : [];
    } else if (ISSUE_FORM_NO_RESPONSE_RE.test(unquote(rawVal))) {
      continue;
    } else if (mappedKey === 'github' && isGithubPlaceholder(rawVal)) {
      continue;
    } else if (rawVal === 'true') {
      result[mappedKey] = true;
    } else if (rawVal === 'false') {
      result[mappedKey] = false;
    } else {
      result[mappedKey] = unquote(rawVal);
    }
  }

  return result;
}

function parseMarkdownKv(text) {
  const result = {};
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let currentListKey = null;
  let inFence = false;
  let usedMarkdown = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      currentListKey = null;
      continue;
    }
    if (inFence || !trimmed || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') {
      continue;
    }

    const bulletMatch = trimmed.match(/^(?:[-*+•]|\d+[.)])\s+(.*)$/);
    const hadBullet = Boolean(bulletMatch);
    const content = bulletMatch ? bulletMatch[1].trim() : trimmed;

    const wrappedKv = content.match(
      /^(\*\*|__|[*`])([A-Za-z0-9][A-Za-z0-9 _/()?-]*?)(?::\1|\1\s*:)\s*(.*)$/
    );
    const plainKv = wrappedKv
      ? null
      : content.match(/^([A-Za-z0-9][A-Za-z0-9 _/()?-]*?)\s*:\s*(.*)$/);
    const isKvLine = Boolean(wrappedKv || plainKv);

    if (currentListKey && hadBullet && !isKvLine) {
      const item = stripMarkdownWrappers(content);
      if (item) {
        result[currentListKey].push(item);
      }
      continue;
    }

    if (!isKvLine) {
      currentListKey = null;
      continue;
    }

    const rawKey = wrappedKv ? wrappedKv[2] : plainKv[1];
    const rawVal = (wrappedKv ? wrappedKv[3] : plainKv[2]).trim();
    const mappedKey = normalizeKey(rawKey);

    if (!mappedKey) {
      currentListKey = null;
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(result, mappedKey)) {
      currentListKey = null;
      continue;
    }

    if (hadBullet || Boolean(wrappedKv)) {
      usedMarkdown = true;
    }

    if (!rawVal) {
      result[mappedKey] = [];
      currentListKey = mappedKey;
      continue;
    }

    currentListKey = null;
    if (ISSUE_FORM_NO_RESPONSE_RE.test(stripMarkdownWrappers(rawVal))) {
      continue;
    }
    if (mappedKey === 'github' && isGithubPlaceholder(rawVal)) {
      continue;
    }
    if (rawVal.startsWith('[') && rawVal.endsWith(']') && !/^\[[^\]]*\]\(https?:\/\//i.test(rawVal)) {
      const inner = rawVal.slice(1, -1).trim();
      result[mappedKey] = inner
        ? inner.split(',').map((p) => stripMarkdownWrappers(p)).filter(Boolean)
        : [];
    } else if (rawVal === 'true') {
      result[mappedKey] = true;
    } else if (rawVal === 'false') {
      result[mappedKey] = false;
    } else if (mappedKey === 'url' || mappedKey === 'github') {
      result[mappedKey] = cleanUrlValue(rawVal);
    } else if (['name', 'category', 'license', 'agent'].includes(mappedKey)) {
      result[mappedKey] = stripMarkdownWrappers(rawVal);
    } else {
      result[mappedKey] = unquote(rawVal);
    }
  }

  return { data: result, usedMarkdown };
}

function parseIssueForm(body) {
  const result = {};
  const normalized = body.replace(/\r\n/g, '\n');
  const sections = normalized.split(/^###\s+/m);
  if (sections.length < 2) return null;

  for (const section of sections.slice(1)) {
    const nl = section.indexOf('\n');
    if (nl === -1) continue;
    const heading = section.slice(0, nl).trim();
    const mappedKey = normalizeKey(heading);
    if (!mappedKey) continue;
    const content = section.slice(nl + 1).trim();
    if (!content || ISSUE_FORM_NO_RESPONSE_RE.test(content)) continue;
    if (
      mappedKey !== 'affiliation' &&
      mappedKey !== 'submitted_by_ai' &&
      GENERIC_EMPTY_VALUE_RE.test(content)
    ) {
      continue;
    }
    if (mappedKey === 'github' && isGithubPlaceholder(content)) continue;
    result[mappedKey] =
      mappedKey === 'url' || mappedKey === 'github' ? cleanUrlValue(content) : content;
  }

  return Object.keys(result).length > 0 ? result : null;
}

function mapObjectKeys(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const mapped = normalizeKey(k) || k;
    out[mapped] = v;
  }
  return out;
}

function extractTitleName(title) {
  const t = String(title || '').trim();
  const match = t.match(SUBMISSION_PREFIX_RE);
  if (!match) return '';
  const remainder = t.slice(match[0].length).trim();
  if (!remainder) return '';
  const parts = remainder.split(/\s+[—–-]\s+/);
  return (parts[0] || remainder).trim();
}

function parseProseSubmission(text, titleName = '') {
  const withoutFences = String(text || '').replace(/```[\s\S]*?```/g, ' ');
  const isSelfUrl = (u) => /github\.com\/buttercannfly\//i.test(u);

  let foundUrl = '';
  let foundName = '';
  let rawMatch = '';

  const mdLinkRe = /\[([^\]]{2,80})\]\((https:\/\/[^\s)]+)\)/gi;
  for (const m of withoutFences.matchAll(mdLinkRe)) {
    const label = m[1].trim();
    const url = m[2].replace(/[.,;:!?]+$/, '');
    if (isSelfUrl(url)) continue;
    foundUrl = url;
    rawMatch = m[0];
    if (!titleName && !/^https?:\/\//i.test(label)) {
      foundName = label;
    }
    break;
  }

  if (!foundUrl) {
    const bareUrlRe = /https:\/\/[^\s<>)"'\]]+/gi;
    for (const m of withoutFences.matchAll(bareUrlRe)) {
      const url = m[0].replace(/[.,;:!?]+$/, '');
      if (isSelfUrl(url)) continue;
      foundUrl = url;
      rawMatch = m[0];
      break;
    }
  }

  if (!foundUrl) return null;

  const cleaned = withoutFences
    .replace(rawMatch, foundName ? foundName : ' ')
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/gi, '$1')
    .replace(/\(\s*\)/g, ' ')
    .replace(/[`*_]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const out = { url: foundUrl };
  if (foundName) out.name = foundName;
  if (cleaned) out.description = cleaned;
  return out;
}

function hasSubmissionPrefix(title) {
  return SUBMISSION_PREFIX_RE.test(String(title || ''));
}

export function parseIssue(title = '', body = '', labels = []) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  const labelNames = (labels || []).map((l) => (typeof l === 'string' ? l : l?.name || '').toLowerCase());
  let data = null;
  let format = null;

  // 1. Fenced JSON block (```json ... ``` or ``` ... ``` starting with {)
  const fencedJsonRe = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  for (const match of text.matchAll(fencedJsonRe)) {
    const candidate = match[1].trim();
    if (!candidate.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = mapObjectKeys(parsed);
        format = 'fenced_json';
        break;
      }
    } catch {
      // try next block
    }
  }

  // 2. Raw JSON body
  if (!data && text.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(text.trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = mapObjectKeys(parsed);
        format = 'raw_json';
      }
    } catch {
      // fall through
    }
  }

  // 3. Fenced YAML block
  if (!data) {
    const fencedYamlRe = /```(?:ya?ml)\s*\n([\s\S]*?)```/gi;
    for (const match of text.matchAll(fencedYamlRe)) {
      const parsed = parseSimpleYaml(match[1]);
      if (Object.keys(parsed).length > 0) {
        data = parsed;
        format = 'fenced_yaml';
        break;
      }
    }
  }

  // 4. GitHub Issue Form markdown (### Heading\nValue)
  if (!data) {
    const parsedForm = parseIssueForm(text);
    if (parsedForm) {
      data = parsedForm;
      format = 'issue_form';
    }
  }

  // 5. Markdown bullet lists or plain key: value lines fallback
  if (!data) {
    const { data: parsedKv, usedMarkdown } = parseMarkdownKv(text);
    if (Object.keys(parsedKv).length >= 2) {
      data = parsedKv;
      format = usedMarkdown ? 'markdown_kv' : 'key_value';
    }
  }

  const titleIndicatesSubmission = hasSubmissionPrefix(title);
  const labelIndicatesSubmission = labelNames.includes('submission');

  // 6. Freeform prose fallback (ONLY when title or label explicitly indicates a submission)
  if ((titleIndicatesSubmission || labelIndicatesSubmission) && (!data || !data.url)) {
    const prose = parseProseSubmission(text, extractTitleName(title));
    if (prose) {
      data = { ...(data || {}), ...prose };
      if (!format) format = 'prose_fallback';
    }
  }

  const bodyIndicatesSubmission = Boolean(
    data &&
      typeof data.url === 'string' &&
      /^https?:\/\//i.test(data.url.trim()) &&
      (data.name || data.description)
  );
  const isSubmission = titleIndicatesSubmission || labelIndicatesSubmission || bodyIndicatesSubmission;

  if (!isSubmission) {
    return { isSubmission: false, format: null, data: null };
  }

  const out = data ? { ...data } : {};
  if (!out.name) {
    const inferred = extractTitleName(title);
    if (inferred) out.name = inferred;
  }

  return {
    isSubmission: true,
    format: format || 'missing_body',
    data: out,
  };
}
