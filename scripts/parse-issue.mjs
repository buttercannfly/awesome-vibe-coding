const KEY_ALIASES = {
  name: 'name',
  project: 'name',
  project_name: 'name',
  title: 'name',
  url: 'url',
  project_url: 'url',
  website: 'url',
  link: 'url',
  homepage: 'url',
  description: 'description',
  desc: 'description',
  summary: 'description',
  category: 'category',
  tags: 'tags',
  tag: 'tags',
  keywords: 'tags',
  github: 'github',
  github_repo: 'github',
  github_repository: 'github',
  repo: 'github',
  repository: 'github',
  license: 'license',
  submitted_by_ai: 'submitted_by_ai',
  submitted_by_ai_agent: 'submitted_by_ai',
  ai: 'submitted_by_ai',
  agent: 'agent',
  agent_name: 'agent',
  submitted_by: 'submitted_by',
  added_at: 'added_at',
};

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
    if (!content || content === '_No response_' || content.toLowerCase() === 'none') continue;
    result[mappedKey] = content;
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
  const match = t.match(/^\s*(?:\[\s*(?:submit|add|entry)\s*\]|(?:submit|add|entry)\s*:)\s*(.+)$/i);
  return match ? match[1].trim() : '';
}

function hasSubmissionPrefix(title) {
  return /^\s*(?:\[\s*(?:submit|add|entry)\s*\]|(?:submit|add|entry)\s*[:\-])\s*/i.test(String(title || ''));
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

  // 5. Plain key: value lines fallback
  if (!data) {
    const parsedKv = parseSimpleYaml(text);
    if (Object.keys(parsedKv).length >= 2) {
      data = parsedKv;
      format = 'key_value';
    }
  }

  const titleIndicatesSubmission = hasSubmissionPrefix(title);
  const labelIndicatesSubmission = labelNames.includes('submission');
  const bodyIndicatesSubmission = Boolean(data && data.url && (data.name || data.description));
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
