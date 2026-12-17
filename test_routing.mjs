// Routing smoke check: extract parseRoute + LEGACY from App.tsx and verify
// every page route, tool routes, legacy anchors, and unknown routes.
// Run: node tests/test_routing.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'frontend', 'src', 'App.tsx'),
  'utf8',
);
const legacy = src.match(/const LEGACY[\s\S]*?\n\};/)[0].replace(': Record<string, string>', '');
const parse = src
  .match(/export function parseRoute[\s\S]*?\n\}/)[0]
  .replace('export function parseRoute(hash: string): Route', 'function parseRoute(hash)')
  .replace(": Record<string, Route['page']>", '')
  .replace("({ page } as Route)", '({ page })');
const parseRoute = new Function(`${legacy}\n${parse}\nreturn parseRoute;`)();

let pass = 0, fail = 0;
const check = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  cond ? pass++ : fail++;
};
const page = (h) => parseRoute(h).page;

check('home empty', page('') === 'home');
check('home root', page('#/') === 'home');
for (const p of ['tools', 'friends', 'characters', 'pricing', 'about', 'coming-soon', 'terms', 'privacy', 'rules']) {
  check(`page ${p}`, page(`#/${p}`) === p);
}
check('tool merge', parseRoute('#/tool/merge').page === 'tool' && parseRoute('#/tool/merge').id === 'merge');
check('tool remove-pages', parseRoute('#/tool/remove-pages').id === 'remove-pages');
check('legacy #tools', page('#tools') === 'tools');
check('legacy #collection', page('#collection') === 'characters');
check('legacy #pricing', page('#pricing') === 'pricing');
check('legacy #privacy', page('#privacy') === 'privacy');
check('why alias #/why', page('#/why') === 'about');
check('legacy #why', page('#why') === 'about');
for (const [label, href] of [['Home', '#/'], ['Tools', '#/tools'], ['Characters', '#/characters'], ['Friends', '#/friends'], ['Why Wersely', '#/about'], ['Pricing', '#/pricing']]) {
  check(`nav ${label} -> ${href}`, src.includes(`['${label}', '${href}'`));
}
check('nav click handler wired', (src.match(/onClick=\{goNav\(href\)\}/g) || []).length === 2);
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'frontend', 'src', 'index.css'), 'utf8');
check('page-in never opacity 0', !/@keyframes page-in \{[^}]*opacity: 0/.test(css));
check('unknown -> not-found', page('#/nope') === 'not-found');
check('tool trailing junk -> not-found', page('#/tool/merge/extra') === 'not-found');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
