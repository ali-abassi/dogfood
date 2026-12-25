import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const dataDir = resolve(root, process.env.DOGFOOD_DATA || 'data');
export const projectsDir = join(dataDir, 'projects');
export const capturesDir = join(dataDir, 'captures');
export const runsDir = join(dataDir, 'runs');

const quoted = path => `'${path.replaceAll("'", `'\\''`)}'`;

// A command to paste in any folder: no npm link needed, and it reads the same data as this process.
export function shellCommand(script) {
  const data = process.env.DOGFOOD_DATA ? `DOGFOOD_DATA=${quoted(dataDir)} ` : '';
  return `${data}node ${quoted(join(root, script))}`;
}
