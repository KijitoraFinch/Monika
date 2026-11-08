import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { validatePresentation } from './model.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    headline: { type: 'string' },
    summary: { type: 'string' },
    focus: { type: 'string', multiple: true },
    title: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
if (values.help || positionals.length !== 1) {
  console.log(
    'node tools/live/present.mjs PROJECT --headline "…" --summary "…" --focus LINK_ID\n  --json: merge presentation JSON from stdin; links: {ID: {label, summary}}',
  );
  if (!values.help) process.exitCode = 2;
} else {
  const directory = path.resolve(positionals[0], '.monika-live');
  await mkdir(directory, { recursive: true });
  const destination = path.join(directory, 'presentation.json');
  let previous = {};
  try {
    previous = validatePresentation(JSON.parse(await readFile(destination, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let patch = {};
  if (values.json) {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    patch = validatePresentation(JSON.parse(input));
  }
  for (const field of ['headline', 'summary', 'focus', 'title'])
    if (values[field] !== undefined) patch[field] = values[field];
  const result = validatePresentation({
    ...previous,
    ...patch,
    links: { ...previous.links, ...patch.links },
    sequence: (previous.sequence || 0) + 1,
  });
  const temporary = destination + `.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(result, null, 2) + '\n');
  await rename(temporary, destination);
  console.log(destination);
}
