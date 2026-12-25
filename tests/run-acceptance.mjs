// Runs the acceptance suites one after another: all of them, or one of the groups CI runs side by side.
//   npm run test:acceptance                    every suite
//   npm run test:acceptance -- scanner         one group; add --list to see its suites instead
// A suite that no group names is in everything-else, so a new file is never left out. The groups take about two
// minutes each in CI; the time printed after each suite shows when they need evening out.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const named = {
  'agent-board': ['agent-board'],
  scanner: ['scanner', 'ui-v2'],
  'changes-and-onboarding': ['changes', 'daily-scanner', 'onboard-ai'],
};
const suites = readdirSync(new URL('acceptance/', import.meta.url)).filter(name => name.endsWith('.mjs')).map(name => name.slice(0, -4)).sort();

function suitesIn(group) {
  if (!group) return suites;
  const placed = Object.values(named).flat();
  const gone = placed.filter(name => !suites.includes(name));
  if (gone.length) throw new Error(`tests/run-acceptance.mjs names suites that do not exist: ${gone.join(', ')}.`);
  if (group === 'everything-else') return suites.filter(name => !placed.includes(name));
  if (!Object.hasOwn(named, group)) throw new Error(`Unknown group ${group}. Groups: ${Object.keys(named).join(', ')}, everything-else.`);
  return named[group];
}

function run(file) {
  const started = Date.now();
  console.log(file);
  const { status } = spawnSync(process.execPath, [file], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit' });
  console.log(`${file} took ${Math.round((Date.now() - started) / 1000)} s`);
  return status === 0;
}

const args = process.argv.slice(2);
try {
  const files = suitesIn(args.find(arg => arg !== '--list')).map(name => `tests/acceptance/${name}.mjs`);
  if (args.includes('--list')) console.log(files.join('\n'));
  else if (!files.every(run)) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
