import { canonical, changes } from './model.mjs';

export function validateProjects(value) {
  if (!Array.isArray(value)) throw new Error('projects.json must be an array');
  const ids = new Set();
  for (const project of value) {
    if (
      !project ||
      typeof project !== 'object' ||
      typeof project.id !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(project.id) ||
      ids.has(project.id) ||
      typeof project.title !== 'string' ||
      !project.title.trim() ||
      !Array.isArray(project.directories) ||
      !project.directories.length ||
      !project.directories.every(
        (directory) =>
          typeof directory === 'string' &&
          directory.split('/').every((part) => part && part !== '.' && part !== '..') &&
          !directory.includes('\\') &&
          !directory.includes(':'),
      )
    ) {
      throw new Error('Invalid project: expected unique id, title and relative directories');
    }
    ids.add(project.id);
  }
  return value;
}

export function belongsToProject(link, project) {
  return [link.source, link.target].some((endpoint) =>
    project.directories.some(
      (directory) =>
        endpoint.resource === directory || endpoint.resource?.startsWith(directory + '/'),
    ),
  );
}

// Preserve original frame and Link IDs so previews still resolve the original endpoints.
export function scopeFrames(frames, project) {
  if (!project) return frames;
  const result = [];
  let commentary = {};
  let signature;
  for (const frame of frames) {
    const links = frame.links.filter((link) => belongsToProject(link, project));
    const previous = result.at(-1);
    const ids = new Set(links.map((link) => link.id));
    const previousIds = new Set(previous?.links.map((link) => link.id));
    const focus = (frame.presentation.focus || []).filter(
      (id) => ids.has(id) || previousIds.has(id),
    );
    const narration = frame.narration && focus.length > 0;
    if (narration) {
      commentary = {
        headline: frame.presentation.headline,
        summary: frame.presentation.summary,
        sequence: frame.presentation.sequence,
        focus,
      };
    }
    const presentation = {
      ...commentary,
      title: project.title,
      focus: (commentary.focus || []).filter((id) => ids.has(id)),
      links: Object.fromEntries(
        Object.entries(frame.presentation.links || {}).filter(([id]) => ids.has(id)),
      ),
    };
    const nextSignature = canonical([links, presentation]);
    if (signature === nextSignature) continue;
    signature = nextSignature;
    result.push({
      ...frame,
      links,
      presentation,
      narration: Boolean(narration),
      changes: changes(previous?.links || [], links),
    });
  }
  return result;
}
