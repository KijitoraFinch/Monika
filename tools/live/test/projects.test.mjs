import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validateProjects, scopeFrames } from '../projects.mjs';
import { createLive } from '../server.mjs';

const projects = [
  { id: 'a', title: 'A', directories: ['projects/a'] },
  { id: 'b', title: 'B', directories: ['projects/b'] },
  { id: 'empty', title: 'Empty', directories: ['projects/empty'] },
];
const end = (resource) => ({ extension: 'text', resource });
const a = {
  id: 'a-link',
  source: end('projects/a/code.txt'),
  target: end('shared.txt'),
};
const b = {
  id: 'b-link',
  source: end('projects/b/code.txt'),
  target: end('shared.txt'),
};
const similarlyNamed = {
  id: 'other',
  source: end('projects/ab/code.txt'),
  target: end('shared.txt'),
};
const frame = (id, links, presentation = {}, narration = false) => ({
  id,
  time: new Date(id * 1000).toISOString(),
  links,
  presentation,
  narration,
});

test('Project history retains external endpoints, excludes unrelated changes and preserves its narration', () => {
  const raw = [
    frame(1, [a, b, similarlyNamed]),
    frame(2, [a, b, similarlyNamed], { headline: 'A work', focus: ['a-link'] }, true),
    frame(3, [a, b, similarlyNamed], { headline: 'B work', focus: ['b-link'] }, true),
    frame(4, [a, { ...b, annotation: 'B change' }]),
    frame(5, [{ ...a, source: { ...a.source, capture: 'saved' } }, b]),
    frame(6, [b]),
  ];
  const selected = scopeFrames(raw, projects[0]);
  assert.deepEqual(
    selected.map((f) => f.id),
    [1, 2, 5, 6],
  );
  assert.equal(selected[0].links[0].target.resource, 'shared.txt');
  assert.equal(selected[2].presentation.headline, 'A work');
  assert.equal(selected[2].narration, false);
  assert.deepEqual(selected[2].changes.changed, ['a-link']);
  assert.deepEqual(selected[3].changes.removed, ['a-link']);
  assert.equal(selected[3].links.length, 0);
  assert.deepEqual(selected[3].presentation.focus, []);
  assert.equal(scopeFrames(raw, null), raw);
  assert.equal(scopeFrames(raw, projects[2]).length, 1);
  assert.equal(raw[2].presentation.headline, 'B work');
});

test('Project settings reject ambiguous IDs and non-relative directories', () => {
  assert.deepEqual(validateProjects(projects), projects);
  assert.throws(() => validateProjects([projects[0], projects[0]]));
  for (const directory of ['../a', '/a', 'a/', 'a//b', 'a/../b', 'https://example.com']) {
    assert.throws(() => validateProjects([{ ...projects[0], directories: [directory] }]));
  }
});

test('Scoped session, live SSE, reconnect and preview follow the same project', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'monika-projects-'));
  const monika = process.env.MONIKA_BIN || path.resolve('target/debug/monika');
  const exec = promisify(execFile);
  const abort = new AbortController();
  let app;
  try {
    await exec(monika, ['--root', root, 'init']);
    await mkdir(path.join(root, '.monika-live'));
    await writeFile(path.join(root, '.monika-live/projects.json'), JSON.stringify(projects));
    await writeFile(path.join(root, 'shared.txt'), 'Shared reference.');
    const save = async (links) => {
      const file = path.join(root, 'monika.links.json');
      await writeFile(file + '.tmp', JSON.stringify({ version: 1, links }));
      await rename(file + '.tmp', file);
    };
    await save([a, b]);
    app = await createLive({ project: root, monika, port: 0, interval: 20 });
    const session = async (id = 'a') =>
      fetch(app.url + '/api/session?project=' + id).then((r) => r.json());
    let initial = await session();
    assert.equal(initial.projects.length, 3);
    assert.equal(initial.frames.at(-1).resource.edges.length, 1);
    assert.equal(initial.frames.at(-1).selector.edges.length, 1);
    assert.equal((await session('empty')).frames.at(-1).resource.nodes.length, 0);
    assert.equal((await fetch(app.url + '/api/session?project=missing')).status, 404);
    const stream = await fetch(app.url + '/events?project=a&since=' + initial.latestId, {
      signal: abort.signal,
    });
    const reader = stream.body.getReader();
    let streamed = '';
    const consume = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          streamed += new TextDecoder().decode(value);
        }
      } catch (error) {
        if (!abort.signal.aborted) throw error;
      }
    })();
    const waitFor = async (predicate) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (await predicate()) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('Live project update timed out');
    };
    await save([a, { ...b, annotation: 'other project edit' }]);
    await waitFor(async () => (await session()).latestId > initial.latestId);
    assert.equal((await session()).frames.at(-1).id, initial.frames.at(-1).id);
    await save([{ ...a, annotation: 'own project edit' }, b]);
    await waitFor(() => streamed.includes('own project edit'));
    assert.ok(!streamed.includes('other project edit'));
    const updated = (await session()).frames.at(-1);
    const preview = await fetch(
      app.url + `/api/preview?frame=${updated.id}&id=a-link&end=target`,
    ).then((r) => r.json());
    assert.equal(preview.segments[0].text, 'Shared reference.');
    await save([b]);
    await waitFor(() => streamed.includes('"removed":["a-link"]'));
    abort.abort();
    await consume;
    await app.close();
    app = await createLive({ project: root, monika, port: 0, interval: 20 });
    initial = await session();
    assert.equal(initial.frames.at(-1).resource.edges.length, 0);
    assert.deepEqual(initial.frames.at(-1).changes.removed, ['a-link']);
  } finally {
    abort.abort();
    if (app) await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
