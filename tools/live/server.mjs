import http from 'node:http';
import { readFile, mkdir, appendFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseArgs } from 'node:util';
import { canonical, digest, changes, projectGraph, validatePresentation } from './model.mjs';
import { readPreview } from './preview.mjs';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
export async function createLive({
  project,
  monika = 'monika',
  port = 4317,
  interval = 500,
  history = 300,
}) {
  project = path.resolve(project);
  if (!(await stat(project)).isDirectory()) throw new Error('Project must be a directory');
  await exec(monika, ['--version']);
  const directory = path.join(project, '.monika-live');
  await mkdir(directory, { recursive: true });
  const journal = path.join(directory, 'session.jsonl');
  const presentationPath = path.join(directory, 'presentation.json');
  const optional = async (file) => {
    try {
      return await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  };
  let frames = ((await optional(journal)) || '')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .slice(-history);
  let signature = null;
  let state = { status: 'waiting', message: '' };
  const clients = new Set();
  const previewControllers = new Set();
  let stopped = false;
  let timer;
  function broadcast(event, data) {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const response of clients) response.write(message);
  }
  function setState(status, message = '') {
    if (state.status === status && state.message === message) return;
    state = { status, message };
    broadcast('state', state);
  }
  function clientFrame(frame) {
    return {
      id: frame.id,
      time: frame.time,
      presentation: frame.presentation,
      changes: frame.changes,
      narration: frame.narration,
      resource: projectGraph(frame.links, frame.presentation),
      selector: projectGraph(frame.links, frame.presentation, 'selector'),
    };
  }
  async function tick() {
    const sidecar = await optional(path.join(project, 'monika.links.json'));
    const config = await optional(path.join(project, 'monika.json'));
    const presentationText = await optional(presentationPath);
    const nextSignature = digest([sidecar, config, presentationText]);
    if (signature === nextSignature) return;
    signature = nextSignature;
    if (sidecar === null) {
      setState('waiting', 'monika init');
      return;
    }
    let presentation, links;
    try {
      presentation = validatePresentation(presentationText ? JSON.parse(presentationText) : {});
      const result = await exec(monika, ['--root', project, 'links'], {
        maxBuffer: 32 * 1024 * 1024,
      });
      links = result.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch (error) {
      setState('error', error.stderr?.trim() || error.message);
      return;
    }
    // Editors can replace either file while `monika links` runs. Read the completed edit on the next tick.
    if (
      sidecar !== (await optional(path.join(project, 'monika.links.json'))) ||
      config !== (await optional(path.join(project, 'monika.json')))
    ) {
      signature = null;
      setState('updating');
      return;
    }
    setState('live');
    const previous = frames.at(-1);
    if (
      previous &&
      canonical([previous.links, previous.presentation]) === canonical([links, presentation])
    )
      return;
    const frame = {
      id: (previous?.id || 0) + 1,
      time: new Date().toISOString(),
      links,
      presentation,
      changes: changes(previous?.links || [], links),
      narration: Boolean(
        presentation.headline &&
        canonical([
          presentation.sequence,
          presentation.headline,
          presentation.summary,
          presentation.focus,
        ]) !==
          canonical([
            previous?.presentation.sequence,
            previous?.presentation.headline,
            previous?.presentation.summary,
            previous?.presentation.focus,
          ]),
      ),
    };
    await appendFile(journal, JSON.stringify(frame) + '\n');
    frames.push(frame);
    if (frames.length > history) frames.shift();
    broadcast('frame', clientFrame(frame));
  }
  await tick();
  async function schedule() {
    if (stopped) return;
    try {
      await tick();
    } catch (error) {
      setState('error', error.message);
      await close();
      process.exitCode = 1;
      console.error(error);
      return;
    }
    if (!stopped) timer = setTimeout(schedule, interval);
  }
  const assets = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
    ['/preview.js', ['preview.js', 'text/javascript; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ]);
  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
    );
    const url = new URL(request.url, 'http://127.0.0.1');
    const json = (code, body) => {
      response.writeHead(code, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'GET') {
      json(405, { error: 'Read only' });
      return;
    }
    try {
      if (url.pathname === '/api/session') {
        json(200, {
          project: path.basename(project),
          root: project,
          state,
          frames: frames.map(clientFrame),
          history,
        });
      } else if (url.pathname === '/api/link') {
        const frame = frames.find((f) => f.id === Number(url.searchParams.get('frame')));
        const link = frame?.links.find((l) => l.id === url.searchParams.get('id'));
        json(link ? 200 : 404, link || { error: 'Link is no longer in the retained history' });
      } else if (url.pathname === '/api/preview') {
        const frame = frames.find((f) => f.id === Number(url.searchParams.get('frame')));
        const link = frame?.links.find((l) => l.id === url.searchParams.get('id'));
        const end = url.searchParams.get('end');
        const mode = url.searchParams.get('mode') || 'current';
        if (!['source', 'target'].includes(end) || !['current', 'captured'].includes(mode)) {
          json(400, { error: 'Invalid endpoint or mode' });
          return;
        }
        if (!link) {
          json(404, { error: 'Link is no longer in the retained history' });
          return;
        }
        if (mode === 'captured' && !link[end].capture) {
          json(400, { error: 'この端点には Capture がありません' });
          return;
        }
        const abort = new AbortController();
        previewControllers.add(abort);
        abort.signal.addEventListener('abort', () => response.destroy(), { once: true });
        response.on('close', () => {
          if (!response.writableEnded) abort.abort();
        });
        try {
          const preview = await readPreview({
            monika,
            project,
            endpoint: link[end],
            mode,
            signal: abort.signal,
          });
          if (!abort.signal.aborted) json(200, preview);
        } catch (error) {
          if (!abort.signal.aborted) json(422, { error: error.message });
        } finally {
          previewControllers.delete(abort);
        }
      } else if (url.pathname === '/events') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
        response.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
        // Catch edits between the initial fetch and the SSE connection.
        const since = Number(url.searchParams.get('since'));
        for (const frame of frames.filter((f) => f.id > since))
          response.write(`event: frame\ndata: ${JSON.stringify(clientFrame(frame))}\n\n`);
        clients.add(response);
        const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 15000);
        request.on('close', () => {
          clients.delete(response);
          clearInterval(heartbeat);
        });
      } else if (assets.has(url.pathname)) {
        const [file, type] = assets.get(url.pathname);
        response.writeHead(200, { 'Content-Type': type });
        response.end(await readFile(path.join(here, 'public', file)));
      } else json(404, { error: 'Not found' });
    } catch (error) {
      console.error(error);
      if (!response.headersSent) json(500, { error: error.message });
      else response.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  timer = setTimeout(schedule, interval);
  async function close() {
    stopped = true;
    clearTimeout(timer);
    for (const controller of previewControllers) controller.abort();
    for (const response of clients) response.end();
    await new Promise((resolve) => server.close(resolve));
  }
  return { url: `http://127.0.0.1:${server.address().port}`, close, project };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      monika: { type: 'string', default: 'monika' },
      port: { type: 'string', default: '4317' },
      help: { type: 'boolean' },
    },
  });
  if (values.help || positionals.length !== 1) {
    console.log('node tools/live/server.mjs PROJECT [--monika /path/to/monika] [--port 4317]');
    if (!values.help) process.exitCode = 2;
  } else {
    const app = await createLive({
      project: positionals[0],
      monika: values.monika,
      port: Number(values.port),
    });
    console.log(`Monika Live  ${app.url}\nWatching ${app.project}\nCtrl+C to stop`);
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close());
  }
}
