import { createPreview } from '/preview.js';
const $ = (id) => document.getElementById(id);
const projectScope = new URL(location.href).searchParams.get('project');
const scopedUrl = (path) => {
  const url = new URL(path, location.origin);
  if (projectScope) url.searchParams.set('project', projectScope);
  return url;
};
$('project-select').onchange = (event) => {
  const url = new URL(location.href);
  if (event.target.value) url.searchParams.set('project', event.target.value);
  else url.searchParams.delete('project');
  location.assign(url);
};
const icons = {
  fullscreen: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',
  search: 'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  follow:
    'M12 2v4m0 12v4M2 12h4m12 0h4M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  fit: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M9 9h6v6H9z',
  minus: 'M5 12h14',
  plus: 'M5 12h14m-7-7v14',
  close: 'M6 6l12 12M6 18L18 6',
  pause: 'M9 5v14M15 5v14',
  play: 'M8 4l12 8-12 8z',
};
function icon(el, name) {
  el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
}
for (const el of document.querySelectorAll('[data-icon]')) icon(el, el.dataset.icon);
const colors = {
  doc: '#737373',
  code: '#737373',
  test: '#737373',
  data: '#737373',
  idea: '#737373',
  resource: '#737373',
};
const svg = (tag, attrs = {}, text) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  if (text !== undefined) el.textContent = text;
  return el;
};
const element = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};
const clip = (text, max = 24) => {
  let units = 0,
    out = '';
  for (const char of String(text || '')) {
    units += char.codePointAt(0) > 255 ? 2 : 1;
    if (units > max) return out + '…';
    out += char;
  }
  return out;
};
const time = (value) =>
  new Date(value).toLocaleTimeString('ja-JP', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
let frames = [],
  retained = 300,
  currentId = null,
  level = 'resource',
  live = true,
  playing = false,
  playback;
let projectName = '',
  connectionState = { status: 'waiting', message: '' },
  connected = false;
let hovered = null;
let selected = null,
  follow = true,
  filter = '',
  currentGraph = { nodes: [], edges: [] },
  fresh = new Set(),
  clearFresh;
let nodes = [],
  edges = [],
  positions = new Map(),
  nodeElements = new Map(),
  edgeElements = new Map();
let camera = { x: 0, y: 0, k: 1 },
  targetCamera = { ...camera },
  alpha = 0,
  raf = null,
  width = 1000,
  height = 700;
let dragging = null,
  suppressClick = false;
const current = () => frames.find((f) => f.id === currentId);
const graphEl = $('graph');
const bounds = () => graphEl.getBoundingClientRect();
const preview = createPreview({
  describeSelector: selectorText,
  onHighlight(value) {
    hovered = value;
    if (value) alpha = 0;
    styleGraph();
  },
});
function setConnection() {
  const value = connected ? connectionState.status : 'offline';
  const names = {
    live: 'CONNECTED',
    waiting: 'WAITING',
    error: 'DATA ERROR',
    updating: 'UPDATING',
    offline: 'OFFLINE',
  };
  $('connection').className =
    `connection ${value === 'error' || value === 'offline' ? 'error' : value === 'live' ? '' : 'waiting'}`;
  $('connection').lastElementChild.textContent = names[value];
  const issue = !connected
    ? '接続が切れています'
    : value === 'error'
      ? connectionState.message
      : value === 'updating'
        ? 'Sidecar 更新中'
        : value === 'waiting' && frames.length
          ? 'Sidecar がありません。最後の記録を表示しています。'
          : '';
  $('problem').hidden = !issue;
  $('problem').textContent = issue;
  $('empty-detail').textContent = value === 'waiting' ? connectionState.message : '';
}
function routePath(edge) {
  const a = edge.a,
    b = edge.b;
  if (a.id === b.id) {
    const radius = 130 + Math.abs(edge.offset) * 45;
    return {
      d: `M${a.x + 40},${a.y - 26} C${a.x + radius},${a.y - radius} ${a.x - radius},${a.y - radius} ${a.x - 40},${a.y - 26}`,
      x: a.x,
      y: a.y - radius * 0.75,
    };
  }
  const dx = b.x - a.x,
    dy = b.y - a.y,
    length = Math.max(1, Math.hypot(dx, dy));
  const offset = edge.offset * 23;
  const mx = (a.x + b.x) / 2 - (dy / length) * offset,
    my = (a.y + b.y) / 2 + (dx / length) * offset;
  const trim = (n, x, y) => {
    const dx = x - n.x,
      dy = y - n.y;
    const factor = Math.min(84 / Math.max(0.1, Math.abs(dx)), 29 / Math.max(0.1, Math.abs(dy)));
    return { x: n.x + dx * factor, y: n.y + dy * factor };
  };
  const start = trim(a, mx, my),
    end = trim(b, mx, my);
  return {
    d: `M${start.x},${start.y} Q${mx},${my} ${end.x},${end.y}`,
    x: (start.x + 2 * mx + end.x) / 4,
    y: (start.y + 2 * my + end.y) / 4 - 7,
  };
}
function wake() {
  if (raf === null) raf = requestAnimationFrame(draw);
}
function physics() {
  if (alpha < 0.006) return;
  const strength = alpha;
  for (const n of nodes) {
    if (dragging?.node === n) continue;
    n.vx += (n.homeX - n.x) * 0.012 * strength;
    n.vy += (n.homeY - n.y) * 0.018 * strength;
  }
  for (let i = 0; i < nodes.length; i++)
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i],
        b = nodes[j];
      let dx = b.x - a.x,
        dy = b.y - a.y;
      if (Math.abs(dx) > 220 || Math.abs(dy) > 125) continue;
      if (!dx && !dy) {
        dx = 0.1;
        dy = 0.2;
      }
      const overlapX = 192 - Math.abs(dx),
        overlapY = 86 - Math.abs(dy);
      if (overlapX > 0 && overlapY > 0) {
        if (overlapX < overlapY * 2) {
          const f = Math.sign(dx) * overlapX * 0.055 * strength;
          a.vx -= f;
          b.vx += f;
        } else {
          const f = Math.sign(dy) * overlapY * 0.08 * strength;
          a.vy -= f;
          b.vy += f;
        }
      }
    }
  for (const edge of edges) {
    if (edge.a === edge.b) continue;
    const dx = edge.b.x - edge.a.x,
      dy = edge.b.y - edge.a.y,
      d = Math.max(1, Math.hypot(dx, dy));
    const f = (d - 270) * 0.0009 * strength;
    edge.a.vx += (dx / d) * f;
    edge.a.vy += (dy / d) * f;
    edge.b.vx -= (dx / d) * f;
    edge.b.vy -= (dy / d) * f;
  }
  for (const n of nodes) {
    if (dragging?.node === n) continue;
    n.vx *= 0.65;
    n.vy *= 0.65;
    n.x += n.vx;
    n.y += n.vy;
  }
  alpha *= 0.97;
}
function draw() {
  raf = null;
  physics();
  const ease = reduced ? 1 : 0.16;
  for (const key of ['x', 'y', 'k']) camera[key] += (targetCamera[key] - camera[key]) * ease;
  $('world').setAttribute('transform', `translate(${camera.x} ${camera.y}) scale(${camera.k})`);
  for (const n of nodes)
    nodeElements.get(n.id).setAttribute('transform', `translate(${n.x - 82} ${n.y - 27})`);
  for (const e of edges) {
    const shape = routePath(e),
      el = edgeElements.get(e.id);
    el.children[0].setAttribute('d', shape.d);
    el.children[1].setAttribute('d', shape.d);
    el.children[2].setAttribute('x', shape.x);
    el.children[2].setAttribute('y', shape.y);
  }
  if (alpha >= 0.006 || ['x', 'y', 'k'].some((k) => Math.abs(targetCamera[k] - camera[k]) > 0.005))
    wake();
}
function fit(ids = null) {
  const list = ids ? nodes.filter((n) => ids.has(n.id)) : nodes;
  if (!list.length) return;
  const minX = Math.min(...list.map((n) => n.x)) - 108,
    maxX = Math.max(...list.map((n) => n.x)) + 108;
  const minY = Math.min(...list.map((n) => n.y)) - 70,
    maxY = Math.max(...list.map((n) => n.y)) + 70;
  const top = width < 600 ? 115 : 145,
    bottom = 70;
  const k = Math.max(
    0.15,
    Math.min(
      ids ? 1.45 : 1.2,
      (width - 80) / (maxX - minX),
      Math.max(100, height - top - bottom) / (maxY - minY),
    ),
  );
  targetCamera = {
    k,
    x: width / 2 - ((minX + maxX) / 2) * k,
    y: top + (height - top - bottom) / 2 - ((minY + maxY) / 2) * k,
  };
  wake();
}
function focusLinks(ids) {
  const set = new Set();
  for (const e of edges)
    if (ids.includes(e.id)) {
      set.add(e.source);
      set.add(e.target);
    }
  if (set.size) fit(set);
}
function graph(data, reset = false) {
  currentGraph = data;
  const groups = new Map();
  for (const item of data.nodes) {
    if (!groups.has(item.kind)) groups.set(item.kind, []);
    groups.get(item.kind).push(item);
  }
  const groupX = {
    idea: -570,
    doc: -325,
    code: 0,
    test: 325,
    data: 90,
    resource: 565,
  };
  nodes = data.nodes.map((item) => {
    const group = groups.get(item.kind),
      index = group.indexOf(item);
    const columns = Math.ceil(group.length / 7),
      column = index % columns,
      row = Math.floor(index / columns),
      rows = Math.ceil(group.length / columns);
    const homeX = groupX[item.kind] + (column - (columns - 1) / 2) * 195;
    const homeY =
      (row - (rows - 1) / 2) * 105 +
      (item.kind === 'data' ? Math.max(190, (groups.get('code')?.length || 1) * 50) : 0);
    const old = positions.get(level + item.id);
    const n = {
      ...item,
      x: old?.x ?? homeX,
      y: old?.y ?? homeY,
      vx: 0,
      vy: 0,
      homeX,
      homeY,
    };
    positions.set(level + item.id, n);
    return n;
  });
  const map = new Map(nodes.map((n) => [n.id, n]));
  const pairs = new Map();
  edges = data.edges.map((e) => {
    const key = [e.source, e.target].sort().join(':');
    if (!pairs.has(key)) pairs.set(key, []);
    const edge = { ...e, a: map.get(e.source), b: map.get(e.target) };
    pairs.get(key).push(edge);
    return edge;
  });
  for (const group of pairs.values())
    group.forEach((e, i) => {
      e.offset = (i - (group.length - 1) / 2) * (e.source < e.target ? 1 : -1);
    });
  for (const [id, el] of nodeElements)
    if (!map.has(id)) {
      el.remove();
      nodeElements.delete(id);
    }
  for (const n of nodes) {
    let el = nodeElements.get(n.id);
    if (!el) {
      el = svg('g', {
        class: 'graph-node',
        role: 'button',
        tabindex: 0,
        'data-node': n.id,
      });
      el.append(
        svg('rect', { width: 164, height: 54, rx: 9 }),
        svg('rect', {
          x: 13,
          y: 13,
          width: 5,
          height: 5,
          rx: 1.5,
          class: 'node-accent',
        }),
        svg('text', { x: 25, y: 20, class: 'node-title' }),
        svg('text', { x: 13, y: 39, class: 'node-detail' }),
        svg('circle', { cx: 154, cy: 0, r: 4, class: 'capture-dot' }),
        svg('title'),
      );
      $('node-layer').append(el);
      nodeElements.set(n.id, el);
    }
    el.style.setProperty('--node-color', colors[n.kind]);
    el.setAttribute('aria-label', n.label);
    el.children[2].textContent = clip(n.label, 19);
    el.children[3].textContent = clip(n.detail, 29);
    el.children[4].style.display = n.captures.length ? '' : 'none';
    el.children[5].textContent = [n.resource, n.label].filter(Boolean).join(' · ');
  }
  const edgeIds = new Set(edges.map((e) => e.id));
  for (const [id, el] of edgeElements)
    if (!edgeIds.has(id)) {
      el.remove();
      edgeElements.delete(id);
    }
  for (const e of edges) {
    let el = edgeElements.get(e.id);
    if (!el) {
      el = svg('g', {
        class: 'graph-edge',
        'data-edge': e.id,
        role: 'button',
        tabindex: 0,
      });
      el.append(
        svg('path', { class: 'edge-hit' }),
        svg('path', { class: 'edge-line' }),
        svg('text', { class: 'edge-label' }),
        svg('title'),
      );
      $('edge-layer').append(el);
      edgeElements.set(e.id, el);
    }
    el.style.setProperty('--edge-color', colors[e.a.kind]);
    el.setAttribute('aria-label', e.label);
    el.children[2].textContent = clip(e.label, 28);
    el.children[3].textContent = e.label;
  }
  alpha = 0.8;
  if (reset) {
    for (let i = 0; i < 110; i++) physics();
    fit();
  }
  styleGraph();
  wake();
}
function styleGraph() {
  const active = hovered || selected;
  const p = current()?.presentation || {};
  const focus = new Set(p.focus || []),
    connectedNodes = new Set(),
    connectedEdges = new Set();
  for (const e of edges)
    if (
      (active?.type === 'edge' && e.id === active.id) ||
      (active?.type === 'node' && (e.source === active.id || e.target === active.id))
    ) {
      connectedEdges.add(e.id);
      connectedNodes.add(e.source);
      connectedNodes.add(e.target);
    }
  if (active?.type === 'node') connectedNodes.add(active.id);
  const matchNodes = new Set(
    nodes
      .filter((n) => [n.label, n.resource, n.detail].join(' ').toLowerCase().includes(filter))
      .map((n) => n.id),
  );
  const matchEdges = new Set(
    edges
      .filter(
        (e) =>
          [e.label, e.summary, e.id].join(' ').toLowerCase().includes(filter) ||
          matchNodes.has(e.source) ||
          matchNodes.has(e.target),
      )
      .map((e) => e.id),
  );
  for (const e of edges)
    if (filter && matchEdges.has(e.id)) {
      matchNodes.add(e.source);
      matchNodes.add(e.target);
    }
  for (const n of nodes) {
    const focused = edges.some((e) => focus.has(e.id) && (e.source === n.id || e.target === n.id));
    const isFresh = edges.some((e) => fresh.has(e.id) && (e.source === n.id || e.target === n.id));
    nodeElements
      .get(n.id)
      .setAttribute(
        'class',
        `graph-node ${active?.id === n.id ? 'selected' : ''} ${focused ? 'focused' : ''} ${isFresh ? 'fresh' : ''} ${(active && !connectedNodes.has(n.id)) || (filter && !matchNodes.has(n.id)) ? 'dim' : ''}`,
      );
  }
  for (const e of edges)
    edgeElements
      .get(e.id)
      .setAttribute(
        'class',
        `graph-edge ${active?.id === e.id ? 'selected' : ''} ${focus.has(e.id) ? 'focused' : ''} ${fresh.has(e.id) ? 'fresh' : ''} ${(active && !connectedEdges.has(e.id)) || (filter && !matchEdges.has(e.id)) ? 'dim' : ''}`,
      );
}
function selectorText(s) {
  const q = s.query;
  if (q?.symbol)
    return [
      q.kind,
      [...(Array.isArray(q.scope) ? q.scope : q.scope ? [q.scope] : []), q.symbol].join('::'),
    ]
      .filter(Boolean)
      .join(' ');
  if (typeof q === 'string') return q;
  if (!q) return '全体';
  for (const key of ['symbol', 'section', 'pointer', 'css', 'text', 'lines'])
    if (q[key] !== undefined)
      return `${key}: ${Array.isArray(q[key]) ? q[key].join(' / ') : q[key]}`;
  return JSON.stringify(q);
}
function endpointCard(selector, edge, end) {
  const el = element('div', 'endpoint');
  el.append(
    element('small', '', selector.extension),
    element('div', '', selector.resource || selectorText(selector)),
  );
  if (selector.resource) el.append(element('div', 'selector-label', selectorText(selector)));
  const button = element('button', 'preview-open', '内容');
  button.onclick = () =>
    preview.show(
      {
        key: `${currentId}:${edge.id}:${end}`,
        frame: currentId,
        title: selector.resource || selector.extension,
        entries: [{ id: edge.id, end, selector, label: selectorText(selector) }],
        paired: false,
        highlight: { type: 'edge', id: edge.id },
      },
      button,
      true,
    );
  el.append(button);
  return el;
}
function inspect() {
  const container = $('inspector-body');
  container.replaceChildren();
  $('inspector').hidden = !selected;
  if (!selected) return;
  if (selected.type === 'edge') {
    const edge = edges.find((e) => e.id === selected.id);
    if (!edge) {
      selected = null;
      inspect();
      styleGraph();
      return;
    }
    $('inspector-kind').textContent = edge.authored ? 'LINK · AGENT' : 'LINK';
    container.append(element('h3', '', edge.label));
    if (edge.summary) container.append(element('p', '', edge.summary));
    container.append(
      endpointCard(edge.sourceSelector, edge, 'source'),
      element('div', 'endpoint-arrow', '↓'),
      endpointCard(edge.targetSelector, edge, 'target'),
    );
    if (edge.captured) container.append(element('span', 'capture-badge', '● Capture'));
    const details = element('details', 'raw-details'),
      label = element('summary', '', 'JSON'),
      raw = element('pre');
    details.append(label, raw);
    container.append(details);
    const frameId = currentId;
    details.addEventListener('toggle', async () => {
      if (!details.open || raw.textContent) return;
      try {
        const result = await fetch(`/api/link?frame=${frameId}&id=${encodeURIComponent(edge.id)}`);
        if (!result.ok) throw new Error('この記録は保持期間外です');
        raw.textContent = JSON.stringify(await result.json(), null, 2);
      } catch (error) {
        raw.textContent = error.message;
      }
    });
  } else {
    const node = nodes.find((n) => n.id === selected.id);
    if (!node) {
      selected = null;
      inspect();
      return;
    }
    $('inspector-kind').textContent = level === 'resource' ? 'RESOURCE' : 'REGIONSELECTOR';
    container.append(element('h3', '', node.label), element('p', '', node.resource));
    for (const edge of edges.filter((e) => e.source === node.id || e.target === node.id)) {
      const button = element(
        'button',
        'link-chip',
        `${edge.source === node.id ? '↗' : '↙'} ${edge.label}`,
      );
      button.onclick = () => select('edge', edge.id);
      container.append(button);
    }
  }
}
function select(type, id) {
  preview.hide(true);
  selected = { type, id };
  styleGraph();
  inspect();
  const target = (type === 'node' ? nodeElements : edgeElements).get(id);
  if (target) preview.show(previewContext(type, id), target, true);
}
function eventTitle(frame) {
  if (frame.narration) return frame.presentation.headline;
  const c = frame.changes;
  if (c.added.length) return `Link を ${c.added.length} 件追加`;
  if (c.changed.length) return `Link を ${c.changed.length} 件更新`;
  if (c.removed.length) return `Link を ${c.removed.length} 件削除`;
  return frame.id === frames[0]?.id ? 'セッション開始' : '表示を更新';
}
function renderActivity() {
  const list = $('activity-list');
  list.replaceChildren();
  for (const frame of [...frames]
    .filter((f) => f.id <= currentId)
    .slice(-30)
    .reverse()) {
    const button = element(
      'button',
      `event ${frame.narration ? 'agent' : ''} ${frame.id === currentId ? 'active' : ''}`,
    );
    button.append(element('span', 'event-title', eventTitle(frame)));
    const meta = element('span', 'event-meta'),
      counts = [];
    if (frame.changes.added.length) counts.push(`+${frame.changes.added.length}`);
    if (frame.changes.changed.length) counts.push(`↻${frame.changes.changed.length}`);
    if (frame.changes.removed.length) counts.push(`−${frame.changes.removed.length}`);
    meta.append(
      element('span', '', time(frame.time)),
      element('span', 'event-counts', frame.narration ? 'AGENT' : counts.join('  ')),
    );
    button.append(meta);
    button.onclick = () => {
      stopPlayback();
      live = false;
      showFrame(frame.id);
      focusLinks(
        frame.presentation.focus?.length
          ? frame.presentation.focus
          : [...frame.changes.added, ...frame.changes.changed],
      );
    };
    list.append(button);
  }
  $('event-count').textContent = frames
    .filter((f) => f.id <= currentId)
    .length.toString()
    .padStart(2, '0');
}
function renderTransport() {
  const index = Math.max(
    0,
    frames.findIndex((f) => f.id === currentId),
  );
  $('scrubber').max = Math.max(0, frames.length - 1);
  $('scrubber').value = index;
  $('scrubber').disabled = frames.length < 2;
  const seconds = frames.length
    ? Math.max(
        0,
        Math.round((new Date(current()?.time || frames[0].time) - new Date(frames[0].time)) / 1000),
      )
    : 0;
  $('elapsed').textContent =
    `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  $('start-time').textContent = frames.length ? time(frames[0].time) : '—';
  $('end-time').textContent = frames.length ? time(frames.at(-1).time) : '—';
  $('go-live').classList.toggle('active', live);
  const pending = frames.filter((f) => f.id > currentId).length;
  $('unread').hidden = live || !pending;
  $('unread').textContent = pending;
  icon($('play'), live || playing ? 'pause' : 'play');
  $('play').setAttribute('aria-label', live || playing ? '一時停止' : '履歴を再生');
  $('ticks').replaceChildren();
  for (const [i, frame] of frames.entries()) {
    const tick = element('i', frame.narration ? 'agent' : '');
    tick.style.left = `${(i / Math.max(1, frames.length - 1)) * 100}%`;
    tick.style.height = `${Math.min(15, 4 + frame.changes.added.length * 2)}px`;
    $('ticks').append(tick);
  }
}
function showFrame(id, reset = false) {
  preview.hide(true);
  currentId = id;
  const frame = current();
  if (!frame) {
    renderTransport();
    return;
  }
  const p = frame.presentation;
  $('project-name').textContent = p.title || projectName;

  document.querySelector('.narrator').hidden = !(p.headline || p.summary);
  $('headline').textContent = p.headline || '';
  $('headline').hidden = !p.headline;
  $('narration').textContent = p.summary || '';
  $('narration').hidden = !p.summary;
  const narrative = [...frames].reverse().find((f) => f.id <= id && f.narration);
  $('narration-time').textContent = narrative ? time(narrative.time) : '—';
  $('focus-narration').hidden = !frame[level].edges.some((e) => p.focus?.includes(e.id));
  clearTimeout(clearFresh);
  fresh = new Set([...frame.changes.added, ...frame.changes.changed]);
  clearFresh = setTimeout(() => {
    fresh.clear();
    styleGraph();
  }, 6000);
  graph(frame[level], reset || !nodes.length);
  $('node-count').textContent = nodes.length;
  $('link-count').textContent = edges.length;
  $('capture-count').textContent = new Set(nodes.flatMap((n) => n.captures)).size;
  $('node-unit').textContent = 'Nodes';
  $('empty').hidden = nodes.length > 0;
  if (
    selected &&
    !(selected.type === 'node' ? nodes : edges).some((item) => item.id === selected.id)
  )
    selected = null;
  inspect();
  renderActivity();
  renderTransport();
  if (!reset && live && follow) {
    if (p.focus?.length) focusLinks(p.focus);
    else if (frame.changes.added.length) fit();
  }
}
function stopPlayback() {
  playing = false;
  clearInterval(playback);
}
function goLive() {
  stopPlayback();
  live = true;
  showFrame(frames.at(-1)?.id);
  renderTransport();
}
$('play').onclick = () => {
  if (live || playing) {
    live = false;
    stopPlayback();
    renderTransport();
    return;
  }
  if (frames.length < 2) return;
  playing = true;
  if (currentId === frames.at(-1).id) showFrame(frames[0].id);
  playback = setInterval(() => {
    const index = frames.findIndex((f) => f.id === currentId);
    if (index >= frames.length - 1) {
      goLive();
      return;
    }
    showFrame(frames[index + 1].id);
  }, 1300);
  renderTransport();
};
$('go-live').onclick = goLive;
$('scrubber').oninput = () => {
  stopPlayback();
  live = false;
  showFrame(frames[Number($('scrubber').value)].id);
};
$('close-inspector').onclick = () => {
  selected = null;
  inspect();
  styleGraph();
};
$('focus-narration').onclick = () => focusLinks(current()?.presentation.focus || []);
$('follow').onclick = () => {
  follow = !follow;
  $('follow').classList.toggle('active', follow);
  $('follow').setAttribute('aria-pressed', follow);
};
for (const mode of ['resource', 'selector'])
  $(mode + '-mode').onclick = () => {
    level = mode;
    selected = null;
    for (const name of ['resource', 'selector'])
      $(name + '-mode').setAttribute('aria-pressed', name === mode);
    showFrame(currentId, true);
  };
$('search').oninput = () => {
  filter = $('search').value.trim().toLowerCase();
  styleGraph();
};
$('fit').onclick = () => fit();
function zoom(factor, x = width / 2, y = height / 2) {
  const k = Math.min(3, Math.max(0.12, targetCamera.k * factor));
  targetCamera = {
    x: x - ((x - targetCamera.x) * k) / targetCamera.k,
    y: y - ((y - targetCamera.y) * k) / targetCamera.k,
    k,
  };
  wake();
}
$('zoom-in').onclick = () => zoom(1.25);
$('zoom-out').onclick = () => zoom(0.8);
$('fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (error) {
    $('problem').hidden = false;
    $('problem').textContent = error.message;
  }
};
window.addEventListener('keydown', (event) => {
  if (
    /INPUT|TEXTAREA|SELECT|SUMMARY/.test(event.target.tagName) ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  )
    return;
  if (event.key === ' ' && event.target === document.body) {
    event.preventDefault();
    $('play').click();
  }
  if (event.key === '/') {
    event.preventDefault();
    $('search').focus();
  }
  if (event.key === '0') fit();
  if (event.key === 'f') $('fullscreen').click();
  if (event.key === 'Escape') {
    selected = null;
    inspect();
    styleGraph();
  }
});
function previewContext(type, id) {
  const entry = (edge, end) => ({
    id: edge.id,
    end,
    selector: edge[end + 'Selector'],
    label: selectorText(edge[end + 'Selector']),
  });
  if (type === 'edge') {
    const edge = edges.find((e) => e.id === id);
    return {
      key: `${currentId}:edge:${id}`,
      frame: currentId,
      title: edge.label,
      summary: edge.summary,
      paired: true,
      entries: [entry(edge, 'source'), entry(edge, 'target')],
      highlight: { type, id },
    };
  }
  const node = nodes.find((n) => n.id === id),
    entries = [],
    seen = new Set();
  for (const end of ['target', 'source'])
    for (const edge of edges.filter((e) => e[end] === id)) {
      const item = entry(edge, end),
        key = JSON.stringify(item.selector);
      if (!seen.has(key)) {
        seen.add(key);
        entries.push(item);
      }
    }
  return {
    key: `${currentId}:node:${id}`,
    frame: currentId,
    title: node.resource || node.label,
    entries,
    paired: false,
    highlight: { type, id },
  };
}
let hoverTimer;
graphEl.addEventListener('pointerover', (event) => {
  const target = event.target.closest('[data-node],[data-edge]');
  if (!target || dragging || target.contains(event.relatedTarget)) return;
  clearTimeout(hoverTimer);
  preview.keep();
  hoverTimer = setTimeout(() => {
    if (dragging || !target.isConnected) return;
    const type = target.dataset.node ? 'node' : 'edge',
      id = target.dataset.node || target.dataset.edge;
    preview.show(previewContext(type, id), target);
  }, 180);
});
graphEl.addEventListener('pointerout', (event) => {
  const target = event.target.closest('[data-node],[data-edge]');
  if (target?.contains(event.relatedTarget)) return;
  clearTimeout(hoverTimer);
  preview.scheduleHide();
});
graphEl.addEventListener('click', (event) => {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  const node = event.target.closest('[data-node]'),
    edge = event.target.closest('[data-edge]');
  if (node) select('node', node.dataset.node);
  else if (edge) select('edge', edge.dataset.edge);
  else {
    selected = null;
    inspect();
    styleGraph();
  }
});
graphEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    const node = event.target.closest('[data-node]'),
      edge = event.target.closest('[data-edge]');
    if (node || edge) {
      event.preventDefault();
      select(node ? 'node' : 'edge', node ? node.dataset.node : edge.dataset.edge);
    }
  }
});
graphEl.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const r = bounds();
    zoom(Math.exp(-event.deltaY * 0.0013), event.clientX - r.left, event.clientY - r.top);
  },
  { passive: false },
);
graphEl.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  preview.hide(true);
  const target = event.target.closest('[data-node]');
  dragging = {
    x: event.clientX,
    y: event.clientY,
    startX: event.clientX,
    startY: event.clientY,
    node: target ? nodes.find((n) => n.id === target.dataset.node) : null,
  };
  suppressClick = false;
});
graphEl.addEventListener('pointermove', (event) => {
  if (!dragging) return;
  const dx = event.clientX - dragging.x,
    dy = event.clientY - dragging.y;
  if (
    !suppressClick &&
    Math.hypot(event.clientX - dragging.startX, event.clientY - dragging.startY) <= 4
  )
    return;
  if (!suppressClick) graphEl.setPointerCapture(event.pointerId);
  suppressClick = true;
  if (dragging.node) {
    dragging.node.x += dx / camera.k;
    dragging.node.y += dy / camera.k;
    dragging.node.homeX = dragging.node.x;
    dragging.node.homeY = dragging.node.y;
    alpha = 0.2;
  } else {
    targetCamera.x += dx;
    targetCamera.y += dy;
    camera = { ...targetCamera };
  }
  dragging.x = event.clientX;
  dragging.y = event.clientY;
  wake();
});
for (const type of ['pointerup', 'pointercancel'])
  graphEl.addEventListener(type, () => {
    dragging = null;
  });
new ResizeObserver(() => {
  const r = bounds();
  width = r.width;
  height = r.height;
  fit();
}).observe(graphEl);
let source;
function connect(since) {
  source?.close();
  source = new EventSource(scopedUrl(`/events?since=${since}`));
  source.onopen = () => {
    connected = true;
    setConnection();
  };
  source.addEventListener('state', (event) => {
    connectionState = JSON.parse(event.data);
    setConnection();
  });
  source.addEventListener('frame', (event) => {
    const frame = JSON.parse(event.data);
    if (frames.some((f) => f.id === frame.id)) return;
    frames.push(frame);
    if (frames.length > retained) frames.shift();
    if (live) showFrame(frame.id);
    else {
      if (!frames.some((f) => f.id === currentId)) showFrame(frames[0].id);
      renderTransport();
    }
  });
  source.onerror = () => {
    connected = false;
    setConnection();
    source.close();
    setTimeout(loadSession, 1200);
  };
}
async function loadSession() {
  try {
    const response = await fetch(scopedUrl('/api/session'));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const session = await response.json();
    const first = !frames.length;
    frames = session.frames;
    retained = session.history;
    projectName = session.project;
    connectionState = session.state;
    connected = true;
    $('project-name').textContent = projectName;
    $('project-name').title = session.root;
    const selector = $('project-select');
    selector.replaceChildren(
      new Option('すべて', ''),
      ...(session.projects || []).map((project) => new Option(project.title, project.id)),
    );
    selector.value = session.selectedProject || '';
    selector.hidden = !session.projects?.length;
    $('project-name').hidden = !selector.hidden;
    if (frames.length) {
      if (live) showFrame(frames.at(-1).id, first);
      else if (!frames.some((f) => f.id === currentId)) showFrame(frames[0].id, true);
      else showFrame(currentId);
    } else renderTransport();
    setConnection();
    connect(session.latestId || 0);
  } catch (error) {
    connected = false;
    setConnection();
    $('problem').textContent = `接続待ち · ${error.message}`;
    setTimeout(loadSession, 1500);
  }
}
loadSession();
