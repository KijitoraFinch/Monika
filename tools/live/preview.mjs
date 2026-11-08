import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

export async function readPreview({ monika, project, endpoint, mode, signal }) {
  const result = await new Promise((resolve, reject) => {
    const args = ['--root', project, 'read'];
    if (mode === 'captured') args.push('--captured');
    const child = execFile(
      monika,
      args,
      { signal, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolve(JSON.parse(stdout));
      },
    );
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify(endpoint));
  });
  const content = result.region.content;
  const text =
    typeof content?.text === 'string'
      ? content.text
      : Array.isArray(content?.html)
        ? content.html.join('\n\n')
        : JSON.stringify(content, null, 2);
  let segments = [{ text, startLine: null }];
  const resource = result.selector.resource;
  // Line numbers are only meaningful against the exact bytes used by Monika.
  if (
    mode === 'current' &&
    result.region.domain === 'monika.bytes.v1' &&
    resource &&
    !/^[a-z][a-z0-9+.-]*:/i.test(resource)
  ) {
    let bytes;
    try {
      bytes = await readFile(path.resolve(project, resource));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const identity = result.region.identity;
    const observation = result.observations[identity.observation];
    if (
      bytes &&
      observation &&
      createHash('sha256').update(bytes).digest('hex') === observation.content_hash
    ) {
      segments = identity.ranges.map(([start, end]) => ({
        startLine:
          1 +
          (
            bytes
              .subarray(0, start)
              .toString('utf8')
              .match(/\r\n|\r|\n/g) || []
          ).length,
        text: bytes.subarray(start, end).toString('utf8'),
      }));
    }
  }
  return {
    selector: result.selector,
    mode,
    segments,
    capture: result.capture || null,
    capturedAt: result.captured_at
      ? new Date(Number(BigInt(result.captured_at) / 1000000n)).toISOString()
      : null,
    readAt: new Date().toISOString(),
  };
}
