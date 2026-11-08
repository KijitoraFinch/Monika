import { createHash } from 'node:crypto';

export const canonical = (value) =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
export const digest = (value) =>
  createHash('sha256').update(canonical(value)).digest('hex').slice(0, 16);
export const short = (value, limit = 100) => {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
};

export function kind(selector) {
  const resource = selector.resource || '';
  if (/(^|\/)(tests?|specs?)(\/|[_.])|(^|\/)(test_|.*[._]test[.])/.test(resource)) return 'test';
  if (selector.extension === 'anchor') return 'idea';
  if (/\.(rs|py|[cm]?[jt]sx?|go|java|c|cc|cpp|h|hpp|rb|sh)(\?|$)/.test(resource)) return 'code';
  if (['markdown', 'html', 'text'].includes(selector.extension)) return 'doc';
  if (selector.extension === 'code') return 'code';
  if (['json', 'jsonl', 'csv', 'tsv', 'yaml', 'toml'].includes(selector.extension)) return 'data';
  return 'resource';
}

export function queryLabel(selector) {
  const q = selector.query;
  if (typeof q === 'string') return short(q, 60);
  if (!q || typeof q !== 'object') return '';
  for (const key of ['symbol', 'section', 'heading', 'pointer', 'css', 'text']) {
    if (q[key] !== undefined) return short(Array.isArray(q[key]) ? q[key].join(' / ') : q[key], 60);
  }
  if (q.lines) return 'L' + q.lines.join('–');
  return short(JSON.stringify(q), 60);
}

export function summary(annotation) {
  if (typeof annotation === 'string') return short(annotation, 160);
  if (!annotation || typeof annotation !== 'object') return '';
  const parts = [];
  for (const key of ['summary', 'description', 'reason', 'rationale', 'note', 'title']) {
    if (typeof annotation[key] === 'string') parts.push(annotation[key]);
  }
  return short(
    parts.length
      ? parts.join(' · ')
      : Object.entries(annotation)
          .filter(
            ([key, value]) =>
              key !== 'relation' && ['string', 'number', 'boolean'].includes(typeof value),
          )
          .slice(0, 3)
          .map(([key, value]) => `${key}: ${value}`)
          .join(' · '),
    160,
  );
}

export function validatePresentation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Presentation must be an object');
  const allowed = ['title', 'headline', 'summary', 'focus', 'links', 'sequence', 'mode'];
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) throw new Error(`Unknown presentation field: ${key}`);
  for (const key of ['title', 'headline', 'summary']) {
    if (
      value[key] !== undefined &&
      (typeof value[key] !== 'string' || value[key].length > (key === 'summary' ? 500 : 120))
    )
      throw new Error(`${key} must be a short string`);
  }
  if (value.mode !== undefined && !['live', 'rehearsal'].includes(value.mode))
    throw new Error('Invalid presentation mode');
  if (
    value.focus !== undefined &&
    (!Array.isArray(value.focus) || !value.focus.every((id) => typeof id === 'string'))
  )
    throw new Error('focus must be an array of Link IDs');
  if (value.sequence !== undefined && !Number.isSafeInteger(value.sequence))
    throw new Error('sequence must be an integer');
  if (value.links !== undefined) {
    if (!value.links || typeof value.links !== 'object' || Array.isArray(value.links))
      throw new Error('links must be an object');
    for (const [id, entry] of Object.entries(value.links)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry))
        throw new Error(`Invalid label: ${id}`);
      for (const [key, text] of Object.entries(entry)) {
        if (
          !['label', 'summary'].includes(key) ||
          typeof text !== 'string' ||
          text.length > (key === 'label' ? 80 : 500)
        )
          throw new Error(`Invalid ${key} for ${id}`);
      }
    }
  }
  return value;
}

export function projectGraph(links, presentation = {}, level = 'resource') {
  const nodes = new Map();
  function endpoint(end) {
    const selector = {
      extension: end.extension,
      resource: end.resource ?? null,
      query: end.query ?? null,
    };
    const key =
      level === 'resource' && selector.resource
        ? ['resource', selector.resource]
        : ['selector', selector];
    const id = digest(key);
    if (!nodes.has(id)) {
      const resource = selector.resource || '';
      const label = resource.split('/').at(-1) || queryLabel(selector) || selector.extension;
      nodes.set(id, {
        id,
        resource,
        kind: kind(selector),
        label: short(level === 'selector' ? queryLabel(selector) || label : label, 40),
        detail:
          level === 'selector'
            ? label
            : resource.includes('/')
              ? resource.slice(0, resource.lastIndexOf('/'))
              : selector.extension,
        selectors: [],
        captures: [],
        degree: 0,
      });
    }
    const node = nodes.get(id);
    if (!node.selectors.some((s) => canonical(s) === canonical(selector)))
      node.selectors.push(selector);
    if (end.capture && !node.captures.includes(end.capture)) node.captures.push(end.capture);
    node.degree++;
    return id;
  }
  const edges = links.map((link) => ({
    id: link.id,
    source: endpoint(link.source),
    target: endpoint(link.target),
    label: presentation.links?.[link.id]?.label || short(link.annotation?.relation || link.id, 80),
    summary: presentation.links?.[link.id]?.summary || summary(link.annotation),
    authored: Boolean(presentation.links?.[link.id]),
    captured: Boolean(link.source.capture || link.target.capture),
    sourceSelector: link.source,
    targetSelector: link.target,
  }));
  return { nodes: [...nodes.values()], edges };
}

export function changes(before, after) {
  const previous = new Map(before.map((link) => [link.id, link]));
  const current = new Map(after.map((link) => [link.id, link]));
  return {
    added: after.filter((link) => !previous.has(link.id)).map((link) => link.id),
    changed: after
      .filter(
        (link) => previous.has(link.id) && canonical(previous.get(link.id)) !== canonical(link),
      )
      .map((link) => link.id),
    removed: before.filter((link) => !current.has(link.id)).map((link) => link.id),
  };
}
