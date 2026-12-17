// Theme check: only Aurora (default) + Ink Flow built-in presets remain,
// own-wallpaper upload + mascot kept, removed presets migrate to Aurora.
// Run: node tests/test_themes.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bg = readFileSync(join(root, 'frontend/src/BackgroundStudio.tsx'), 'utf8');
const app = readFileSync(join(root, 'frontend/src/App.tsx'), 'utf8');
const readme = readFileSync(join(root, 'README.md'), 'utf8');
const legal = readFileSync(join(root, 'frontend/src/Legal.tsx'), 'utf8');
let pass = 0, fail = 0;
const check = (n, c) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); c ? pass++ : fail++; };

check('preset type is aurora|ink|custom only',
  bg.includes("export type BgPreset = 'aurora' | 'ink' | 'custom';"));
const presets = [...bg.matchAll(/\{ id: '(\w+)', name: '([^']+)'/g)].map(m => m[1]);
check('exactly two built-in presets', presets.length === 2);
check('presets are aurora + ink', presets.join(',') === 'aurora,ink');
check('default preset is aurora', /preset: 'aurora', intensity/.test(bg));
check('reset note says Aurora default', bg.includes('Back to Aurora, the default theme.'));
for (const gone of ['Nebula Drift', 'Calm Paper', 'Sakura Petals', 'Starfield',
  'Ocean Waves', 'Sunset Mesh', 'Geometric Grid']) {
  check(`removed theme absent: ${gone}`, !bg.includes(gone) && !app.includes(gone));
}
check('own wallpaper upload kept', bg.includes("preset: 'custom'") && bg.includes('Your wallpaper'));
check('mascot kept', bg.includes('Anime mascot accent') && bg.includes('mascotId'));
check('removed presets migrate to aurora',
  bg.includes("saved.preset !== 'aurora'") && bg.includes("saved.preset = 'aurora'"));
check('shader has ink + aurora branches only',
  bg.includes('// Ink Flow') && bg.includes('// Aurora (default)'));
for (const gone of ['Wallpaper Gallery', 'wallpaper gallery', 'built-in wallpapers',
  'original Wersely art', 'free to use', 'wallpaper picker']) {
  check(`wallpaper gallery copy absent: ${gone}`,
    !bg.includes(gone) && !app.includes(gone) && !readme.includes(gone) && !legal.includes(gone));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
