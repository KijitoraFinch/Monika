import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { projectGraph, changes, validatePresentation } from '../model.mjs';
import { createLive } from '../server.mjs';
import { readPreview } from '../preview.mjs';
const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const monika = process.env.MONIKA_BIN || path.join(root, 'target/debug/monika');
const endpoint = (query, capture) => ({
  extension: 'code',
  resource: 'main.rs',
  query,
  ...(capture ? { capture } : {}),
});

test('Resource projection retains distinct Links, self loops, selectors and Captures', () => {
  const links = [
    {
      id: 'a',
      source: endpoint({ symbol: 'first' }, 'capture-a'),
      target: endpoint({ symbol: 'second' }),
      annotation: { relation: 'calls' },
    },
    {
      id: 'b',
      source: endpoint({ symbol: 'second' }),
      target: endpoint({ symbol: 'first' }, 'capture-b'),
      annotation: { relation: 'references' },
    },
  ];
  const resources = projectGraph(links);
  assert.equal(resources.nodes.length, 1);
  assert.equal(resources.edges.length, 2);
  assert.equal(resources.nodes[0].selectors.length, 2);
  assert.equal(resources.nodes[0].captures.length, 2);
  assert.equal(resources.edges[0].source, resources.edges[0].target);
  const selectors = projectGraph(links, {}, 'selector');
  assert.equal(selectors.nodes.length, 2);
  assert.notEqual(selectors.edges[0].source, selectors.edges[0].target);
  assert.deepEqual(
    projectGraph([...links].reverse(), {}, 'selector')
      .nodes.map((n) => n.id)
      .sort(),
    selectors.nodes.map((n) => n.id).sort(),
  );
});
test('Presentation changes labels without changing Link semantics or claiming checks', () => {
  const link = {
    id: 'a',
    source: endpoint(null),
    target: { extension: 'anchor', query: 'review' },
    annotation: { relation: 'implements', reason: 'Long reason '.repeat(80) },
  };
  const before = JSON.stringify(link),
    presentation = validatePresentation({
      headline: 'Review',
      focus: ['a'],
      links: { a: { label: '実装', summary: '短い説明' } },
    });
  const graph = projectGraph([link], presentation);
  assert.equal(graph.edges[0].summary, '短い説明');
  assert.equal(graph.edges[0].authored, true);
  assert.equal(JSON.stringify(link), before);
  assert.equal('valid' in graph.edges[0], false);
  assert.throws(() => validatePresentation({ links: { a: { status: 'passed' } } }));
  assert.throws(() => validatePresentation({ summary: 'x'.repeat(501) }));
});
test('Change events distinguish adds, edits, removal, and Capture updates', () => {
  const a = { id: 'a', source: endpoint(null), target: endpoint({ symbol: 'x' }) };
  assert.deepEqual(
    changes(
      [a],
      [
        { ...a, source: endpoint(null, 'capture') },
        { ...a, id: 'b' },
      ],
    ),
    { added: ['b'], changed: ['a'], removed: [] },
  );
  assert.deepEqual(changes([a], []), { added: [], changed: [], removed: ['a'] });
});

test('Live server follows real Monika, errors, presentation, SSE, and restart', async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), 'monika-live-test-'));
  let app;
  const atomic = async (file, value) => {
    await writeFile(file + '.tmp', JSON.stringify(value));
    await rename(file + '.tmp', file);
  };
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const state = await fetch(app.url + '/api/session').then((r) => r.json());
      if (predicate(state)) return state;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error('Timed out waiting for live state');
  };
  try {
    app = await createLive({ project, monika, port: 0, interval: 25 });
    assert.equal(
      (await fetch(app.url + '/api/session').then((r) => r.json())).state.status,
      'waiting',
    );
    await exec(monika, ['--root', project, 'init']);
    const configPath = path.join(project, 'monika.json'),
      sidecarPath = path.join(project, 'monika.links.json');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    config.names = { answer: { extension: 'text', resource: './answer.txt', query: null } };
    await atomic(configPath, config);
    await writeFile(path.join(project, 'answer.txt'), 'The answer.\n');
    const data = {
      version: 1,
      links: [
        {
          id: 'proof',
          source: { extension: 'anchor', query: 'review' },
          target: { name: 'answer' },
          annotation: { reason: 'The source.' },
        },
      ],
    };
    await atomic(sidecarPath, data);
    let session = await waitFor((s) => s.frames.at(-1)?.resource.edges.length === 1);
    assert.equal(session.frames.at(-1).resource.edges[0].targetSelector.resource, 'answer.txt');
    await exec(monika, ['--root', project, 'capture', '--link', 'proof', '--endpoint', 'target']);
    session = await waitFor((s) => s.frames.at(-1)?.resource.edges[0]?.captured);
    assert.deepEqual(session.frames.at(-1).changes.changed, ['proof']);
    const previewUrl =
      app.url + `/api/preview?frame=${session.frames.at(-1).id}&id=proof&end=target`;
    const initialPreview = await fetch(previewUrl).then((r) => r.json());
    assert.deepEqual(initialPreview.segments, [{ text: 'The answer.\n', startLine: 1 }]);
    await writeFile(path.join(project, 'answer.txt'), 'Changed answer.\n');
    assert.equal(
      (await fetch(previewUrl).then((r) => r.json())).segments[0].text,
      'Changed answer.\n',
    );
    const capturedPreview = await fetch(previewUrl + '&mode=captured').then((r) => r.json());
    assert.equal(capturedPreview.segments[0].text, 'The answer.\n');
    assert.equal(capturedPreview.mode, 'captured');
    assert.ok(capturedPreview.capturedAt);
    assert.ok(Number.isFinite(Date.parse(capturedPreview.capturedAt)));
    assert.equal(capturedPreview.segments[0].startLine, null);
    assert.equal((await fetch(previewUrl + '&mode=invalid')).status, 400);
    assert.equal((await fetch(previewUrl.replace('id=proof', 'id=unknown'))).status, 404);
    assert.equal(
      (await fetch(previewUrl.replace('end=target', 'end=source') + '&mode=captured')).status,
      400,
    );
    await rm(path.join(project, 'answer.txt'));
    assert.equal((await fetch(previewUrl)).status, 422);
    assert.equal((await fetch(previewUrl + '&mode=captured')).status, 200);
    await writeFile(path.join(project, 'answer.txt'), 'The answer.\n');
    const source = await readFile(sidecarPath, 'utf8');
    await exec(process.execPath, [
      path.join(root, 'tools/live/present.mjs'),
      project,
      '--headline',
      '確認した内容を保存',
      '--summary',
      'Capture を Link に記録した。',
      '--focus',
      'proof',
    ]);
    session = await waitFor((s) => s.frames.at(-1)?.presentation.headline === '確認した内容を保存');
    assert.equal(session.frames.at(-1).narration, true);
    assert.equal(await readFile(sidecarPath, 'utf8'), source);
    const count = session.frames.length;
    await writeFile(sidecarPath, '{');
    await waitFor((s) => s.state.status === 'error');
    session = await fetch(app.url + '/api/session').then((r) => r.json());
    assert.equal(session.frames.length, count);
    await writeFile(sidecarPath, source);
    await waitFor((s) => s.state.status === 'live');
    assert.equal(
      (await fetch(app.url + '/api/session').then((r) => r.json())).frames.length,
      count,
    );
    const frame = session.frames.at(-1);
    const raw = await fetch(app.url + `/api/link?frame=${frame.id}&id=proof`).then((r) => r.json());
    assert.equal(raw.annotation.reason, 'The source.');
    assert.equal((await fetch(app.url + '/api/session', { method: 'POST' })).status, 405);
    assert.equal((await fetch(app.url + '/Cargo.toml')).status, 404);
    const abort = new AbortController();
    const stream = await fetch(app.url + '/events?since=0', { signal: abort.signal });
    const chunk = await stream.body.getReader().read();
    assert.match(new TextDecoder().decode(chunk.value), /event: frame/);
    abort.abort();
    await atomic(sidecarPath, { version: 1, links: [] });
    session = await waitFor((s) => s.frames.at(-1)?.changes.removed.includes('proof'));
    const retained = session.frames.length;
    await app.close();
    app = await createLive({ project, monika, port: 0, interval: 25 });
    session = await fetch(app.url + '/api/session').then((r) => r.json());
    assert.equal(session.frames.length, retained);
    assert.equal(session.state.status, 'live');
  } finally {
    if (app) await app.close();
    await rm(project, { recursive: true, force: true });
  }
});

test('Preview uses selected UTF-8 ranges and original line numbers', async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), 'monika-preview-test-'));
  try {
    await exec(monika, ['--root', project, 'init']);
    await writeFile(path.join(project, 'text.txt'), '前置き\r\n参照\r\n中間\r\n参照\r\n末尾');
    const preview = await readPreview({
      monika,
      project,
      mode: 'current',
      endpoint: {
        extension: 'text',
        resource: 'text.txt',
        query: { text: '参照', occurrence: 'all' },
      },
    });
    assert.deepEqual(preview.segments, [
      { text: '参照', startLine: 2 },
      { text: '参照', startLine: 4 },
    ]);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});
