// GitHub Pages serves index.html directly. Keep the browser and background
// worker on the same scoring implementation as the standalone modules.
import {readFileSync, writeFileSync} from 'node:fs';

const root = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');
const html = read('index.html');
const start = '// BEGIN generated duo scorer';
const end = '// END generated duo scorer';
const from = html.indexOf(start), to = html.indexOf(end);
if (from < 0 || to <= from) throw new Error('Missing duo bundle markers');

const role = read('static/role-performance.mjs');
const duo = read('static/duo-performance.mjs').replace(
  /^import \{scoreRoleGames\} from '\.\/role-performance\.mjs(?:\?[^']*)?';\s*/, ''
);
const source = (role + '\n' + duo).replace(/^export (?=const |function)/gm, '').trimEnd();
if (/^(?:import|export)\b/m.test(source) || /<\/script/i.test(source)) {
  throw new Error('Unexpected module syntax in duo bundle');
}
const bundle = `${start} — run node scripts/build_duo_bundle.mjs to update
function scoreDuos(stacks) {
${source.replace(/^(?=.)/gm, '  ')}
  return duoPerformance(stacks);
}
`;
const next = html.slice(0, from) + bundle + html.slice(to);
if (process.argv.includes('--check')) {
  if (next !== html) throw new Error('Stale duo bundle. Run node scripts/build_duo_bundle.mjs');
} else if (next !== html) {
  writeFileSync(new URL('index.html', root), next);
}
