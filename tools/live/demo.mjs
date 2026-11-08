/** Rehearsal: real Monika Links over copies of Monika's own sources. */
import { mkdir, copyFile, writeFile, rename, access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
const exec = promisify(execFile);
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    monika: { type: 'string', default: 'monika' },
    play: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
if (values.help || positionals.length !== 1) {
  console.log('node tools/live/demo.mjs EMPTY_PROJECT --monika /path/to/monika [--play]');
  process.exit(values.help ? 0 : 2);
}
const project = path.resolve(positionals[0]);
await mkdir(project, { recursive: true });
try {
  await access(path.join(project, 'monika.links.json'));
  throw new Error('Use a new directory; the rehearsal never overwrites an existing Sidecar.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
await exec(values.monika, ['--root', project, 'init']);
const files = [
  'src/workspace.rs',
  'src/model.rs',
  'src/sidecar.rs',
  'src/operations.rs',
  'src/observations.rs',
  'src/bundled/code.rs',
  'tests/observation_reads.rs',
  'tests/cli.rs',
];
for (const file of files) {
  await mkdir(path.dirname(path.join(project, file)), { recursive: true });
  await copyFile(path.join(repo, file), path.join(project, file));
}
await mkdir(path.join(project, 'docs'), { recursive: true });
await mkdir(path.join(project, 'data'), { recursive: true });
await writeFile(
  path.join(project, 'docs/design.md'),
  '# Link\nSidecar が Link の正本。名前を展開し Resource を正規化する。\n# Observation\n一回の操作で Resource ごとに固定した状態を共有する。\n# Capture\n解決した内容を保存し、現在との差を検査する。\n',
);
await writeFile(
  path.join(project, 'docs/decisions.md'),
  '# Resource\nResource はプロジェクトからの相対パスで保存する。\n# Retention\nSidecar が参照する Capture を保持する。\n# Extension\n拡張は固定した Observation から Region を解決する。\n',
);
await writeFile(
  path.join(project, 'data/contracts.json'),
  JSON.stringify(
    {
      exit_codes: { success: 0, changed: 1, error: 2 },
      capture: { source: 'Sidecar', immutable: true },
    },
    null,
    2,
  ),
);
const selector = (resource, extension = 'code', query = null) => ({ resource, extension, query });
const doc = (section) => selector('docs/design.md', 'markdown', { section });
const decision = (section) => selector('docs/decisions.md', 'markdown', { section });
const code = (resource, symbol) =>
  selector(
    resource,
    'code',
    symbol
      ? {
          symbol,
          ...(['Link', 'Capture', 'Observation'].includes(symbol) ? { kind: 'struct' } : {}),
        }
      : null,
  );
const link = (id, source, target, relation, reason) => ({
  id,
  source,
  target,
  annotation: { relation, reason },
});
const batches = [
  {
    headline: '宣言と実装が、つながる。',
    summary: 'Link の正本は Sidecar。保存形式と名前の展開を結び、設計の根拠を辿れるようにする。',
    links: [
      link(
        'link-model',
        doc('Link'),
        code('src/model.rs', 'Link'),
        'defines',
        'Link は source・target・annotation を持つ。',
      ),
      link(
        'link-sidecar',
        doc('Link'),
        code('src/sidecar.rs', 'canonical_link'),
        'implemented-by',
        '名前の展開と Resource の正規化を行う。',
      ),
      link(
        'sidecar-model',
        code('src/sidecar.rs', 'canonical_link'),
        code('src/model.rs', 'Link'),
        'uses',
        'Link の端点を正規化する。',
      ),
    ],
  },
  {
    headline: 'パスが変わっても、関係は残る。',
    summary: 'Resource はプロジェクト相対。正規化の実装と CLI の試験を同じ判断に結び付ける。',
    links: [
      link(
        'resource-workspace',
        decision('Resource'),
        code('src/workspace.rs', 'normalize_resource'),
        'implemented-by',
        'ローカルの Resource をプロジェクトルートからの相対パスへ正規化する。',
      ),
      link(
        'sidecar-workspace',
        code('src/sidecar.rs', 'canonical_link'),
        code('src/workspace.rs', 'normalize_resource'),
        'depends-on',
        '名前を展開した端点の Resource を正規化する。',
      ),
      link(
        'resource-test',
        decision('Resource'),
        code('tests/cli.rs'),
        'tested-by',
        'CLI の試験が Resource の扱いを確認する。',
      ),
    ],
  },
  {
    headline: '同じ入力から、同じ判断へ。',
    summary: 'Observation は一回の観測を固定する。保存形式・観測の処理・試験がひとつの束になる。',
    links: [
      link(
        'observation-model',
        doc('Observation'),
        code('src/model.rs', 'Observation'),
        'defines',
        '内容のハッシュと観測時刻、提供元の状態を保存する。',
      ),
      link(
        'observation-runtime',
        doc('Observation'),
        code('src/observations.rs'),
        'implemented-by',
        '観測した内容を管理する。',
      ),
      link(
        'observation-test',
        doc('Observation'),
        code('tests/observation_reads.rs'),
        'tested-by',
        '固定した観測を使う振る舞いを確認する。',
      ),
      link(
        'observation-consumer',
        code('src/observations.rs'),
        code('src/operations.rs'),
        'supplies',
        '操作へ固定した入力を渡す。',
      ),
    ],
  },
  {
    headline: '確認した瞬間を、残す。',
    summary: 'Capture と Sidecar を結ぶ。引用した内容を固定し、保持の根拠も Link として保存する。',
    links: [
      link(
        'capture-model',
        doc('Capture'),
        code('src/model.rs', 'Capture'),
        'defines',
        '解決した Region と使った Observation のメタデータを保存する。',
      ),
      link(
        'capture-operation',
        doc('Capture'),
        code('src/operations.rs'),
        'implemented-by',
        'Capture の保存と現在との差の検査を行う。',
      ),
      link(
        'capture-retention',
        decision('Retention'),
        code('src/sidecar.rs', 'record_captures'),
        'implemented-by',
        '端点の Capture ID を Sidecar に記録する。',
      ),
      link(
        'capture-contract',
        doc('Capture'),
        selector('data/contracts.json', 'json', { pointer: '/capture' }),
        'specified-by',
        '保存した内容はその時点の記録として保持する。',
      ),
    ],
  },
  {
    headline: '拡張しても、ひとつのグラフ。',
    summary:
      'コードの構文・文書の節・構造化データを同じ Link で扱う。実装と根拠を横断して眺められる。',
    links: [
      link(
        'extension-code',
        decision('Extension'),
        code('src/bundled/code.rs'),
        'implemented-by',
        'Tree-sitter で構文を解釈する。',
      ),
      link(
        'extension-observation',
        code('src/bundled/code.rs'),
        code('src/model.rs', 'Observation'),
        'reads',
        '固定した Observation に基づいてコードを解釈する。',
      ),
      link(
        'cli-contract',
        code('tests/cli.rs'),
        selector('data/contracts.json', 'json', { pointer: '/exit_codes' }),
        'checks',
        '成功・検査不合格・実行失敗を終了コードで区別する。',
      ),
      link(
        'capture-observation',
        code('src/model.rs', 'Capture'),
        code('src/model.rs', 'Observation'),
        'records',
        'Capture が使った Observation のメタデータを持つ。',
      ),
    ],
  },
];
const displayDir = path.join(project, '.monika-live');
await mkdir(displayDir, { recursive: true });
let links = [];
for (const [index, batch] of batches.entries()) {
  if (values.play) await new Promise((resolve) => setTimeout(resolve, 4500));
  links.push(...batch.links);
  const sidecar = path.join(project, 'monika.links.json');
  await writeFile(sidecar + '.tmp', JSON.stringify({ version: 1, links }, null, 2));
  await rename(sidecar + '.tmp', sidecar);
  const presentation = {
    title: '設計から、実装へ。',
    mode: 'rehearsal',
    headline: batch.headline,
    summary: batch.summary,
    focus: batch.links.slice(0, 2).map((l) => l.id),
    sequence: index + 1,
    links: Object.fromEntries(
      links.map((l) => [l.id, { label: l.annotation.relation, summary: l.annotation.reason }]),
    ),
  };
  const target = path.join(displayDir, 'presentation.json');
  await writeFile(target + '.tmp', JSON.stringify(presentation, null, 2));
  await rename(target + '.tmp', target);
  console.log(`${index + 1}/${batches.length} ${batch.headline}`);
}
await exec(values.monika, ['--root', project, 'links']);
await exec(values.monika, [
  '--root',
  project,
  'capture',
  '--link',
  'capture-model',
  '--endpoint',
  'both',
]);
console.log(`Rehearsal ready: ${project}`);
