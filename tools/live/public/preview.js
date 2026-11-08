const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export function createPreview({ onHighlight, describeSelector }) {
  const panel = el('section', 'content-preview');
  panel.hidden = true;
  panel.setAttribute('aria-label', '参照内容');
  document.body.append(panel);
  let key = null,
    pinned = false,
    closeTimer,
    controllers = [],
    anchor;
  function cancelRequests() {
    for (const controller of controllers) controller.abort();
    controllers = [];
  }
  function hide(force = false) {
    if (pinned && !force) return;
    clearTimeout(closeTimer);
    cancelRequests();
    panel.hidden = true;
    key = null;
    pinned = false;
    onHighlight(null);
  }
  function scheduleHide() {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => hide(), 220);
  }
  function keep() {
    clearTimeout(closeTimer);
  }
  panel.addEventListener('pointerenter', keep);
  panel.addEventListener('pointerleave', scheduleHide);
  panel.addEventListener('focusin', keep);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide(true);
  });
  function position() {
    if (panel.hidden) return;
    const box = anchor.getBoundingClientRect(),
      bounds = panel.getBoundingClientRect();
    let left = box.right + 12;
    if (left + bounds.width > innerWidth - 12) left = box.left - bounds.width - 12;
    if (left < 12) left = Math.max(12, Math.min(innerWidth - bounds.width - 12, box.left));
    const top = Math.max(12, Math.min(innerHeight - bounds.height - 12, box.top - 12));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }
  window.addEventListener('resize', position);
  function card(entry, frame) {
    const container = el('section', 'preview-card');
    const heading = el('div', 'preview-card-heading');
    const direction = el('span', 'preview-direction', entry.end === 'source' ? '参照元' : '参照先');
    const modes = el('div', 'preview-modes');
    const now = el('button', '', '現在'),
      capture = el('button', '', 'Capture');
    now.type = capture.type = 'button';
    now.setAttribute('aria-pressed', 'true');
    capture.setAttribute('aria-pressed', 'false');
    capture.disabled = !entry.selector.capture;
    modes.append(now, capture);
    heading.append(direction, modes);
    const path = el('div', 'preview-path', entry.selector.resource || entry.selector.extension);
    const query = el('div', 'preview-query', entry.label);
    const body = el('div', 'preview-content');
    const footer = el('div', 'preview-footer');
    container.append(heading, path, query, body, footer);
    let request,
      generation = 0;
    async function load(mode) {
      request?.abort();
      request = new AbortController();
      controllers.push(request);
      const currentGeneration = ++generation;
      now.setAttribute('aria-pressed', mode === 'current');
      capture.setAttribute('aria-pressed', mode === 'captured');
      body.replaceChildren(el('div', 'preview-loading', '読み込み中…'));
      footer.textContent = '';
      position();
      try {
        const params = new URLSearchParams({ frame, id: entry.id, end: entry.end, mode });
        const response = await fetch(`/api/preview?${params}`, { signal: request.signal });
        const value = await response.json();
        if (!response.ok) throw new Error(value.error);
        if (currentGeneration !== generation || panel.hidden) return;
        path.textContent = value.selector.resource || value.selector.extension;
        query.textContent = describeSelector(value.selector);
        body.replaceChildren();
        if (!value.segments.length || value.segments.every((part) => !part.text))
          body.append(el('div', 'preview-empty', '選択範囲は空です'));
        for (const [index, part] of value.segments.entries()) {
          if (index) body.append(el('div', 'preview-gap', '⋯'));
          const block = el('div', 'preview-code-block');
          if (part.startLine !== null) {
            const count = part.text.replace(/(?:\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/).length;
            block.append(
              el(
                'pre',
                'preview-lines',
                Array.from({ length: count }, (_, i) => part.startLine + i).join('\n'),
              ),
            );
          }
          const code = el('pre', 'preview-code', part.text);
          block.append(code);
          body.append(block);
        }
        const timestamp = mode === 'captured' ? value.capturedAt : value.readAt;
        footer.textContent = `${mode === 'captured' ? 'Capture' : '現在の解決結果'} · ${new Date(timestamp).toLocaleString('ja-JP')}`;
        position();
      } catch (error) {
        if (error.name === 'AbortError' || currentGeneration !== generation || panel.hidden) return;
        body.replaceChildren(el('div', 'preview-error', error.message));
        position();
      }
    }
    now.onclick = () => load('current');
    capture.onclick = () => load('captured');
    load('current');
    return container;
  }
  function show(context, target, pin = false) {
    keep();
    if (pinned && !pin) return;
    if (key === context.key && !panel.hidden) {
      pinned ||= pin;
      return;
    }
    cancelRequests();
    key = context.key;
    pinned = pin;
    anchor = target;
    panel.replaceChildren();
    panel.hidden = false;
    panel.classList.toggle('paired', context.paired);
    const heading = el('div', 'preview-heading');
    const title = el('strong', '', context.title);
    const close = el('button', 'icon-button', '×');
    close.setAttribute('aria-label', 'プレビューを閉じる');
    close.onclick = () => hide(true);
    heading.append(title, close);
    panel.append(heading);
    if (context.summary) panel.append(el('p', 'preview-summary', context.summary));
    const contents = el('div', 'preview-cards');
    panel.append(contents);
    if (context.paired) {
      for (const entry of context.entries) contents.append(card(entry, context.frame));
    } else {
      if (context.entries.length > 1) {
        const select = el('select', 'preview-selector');
        select.setAttribute('aria-label', '参照位置');
        context.entries.forEach((entry, index) => {
          const option = el(
            'option',
            '',
            entry.label + (entry.selector.capture ? ' · Capture' : ''),
          );
          option.value = index;
          select.append(option);
        });
        panel.insertBefore(select, contents);
        select.onchange = () => {
          cancelRequests();
          contents.replaceChildren(card(context.entries[Number(select.value)], context.frame));
          position();
        };
      }
      contents.append(card(context.entries[0], context.frame));
    }
    position();
    onHighlight(context.highlight);
  }
  return { show, hide, scheduleHide, keep };
}
