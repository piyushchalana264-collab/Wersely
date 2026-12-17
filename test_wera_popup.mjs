// Wera AI popup check: SMALL floating dismissible pill (not a banner),
// Wersely logo mark over a 3D WebGL orb, Notify me, theme-aware.
// Run: node tests/test_wera_popup.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'frontend/src/App.tsx'), 'utf8');
const wera = readFileSync(join(root, 'frontend/src/WeraBanner.tsx'), 'utf8');
const css = readFileSync(join(root, 'frontend/src/index.css'), 'utf8');
const favicon = readFileSync(join(root, 'frontend/public/favicon.svg'), 'utf8');
let pass = 0, fail = 0;
const check = (n, c) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}`); c ? pass++ : fail++; };

check('old full-width Wera banner strip removed',
  !app.includes('bg-gradient-to-r from-violet-700 via-fuchsia-600'));
check('popup lazy-loaded in App', app.includes("lazy(() => import('./WeraBanner'))"));
check('popup rendered on homepage', app.includes('<WeraPopup />'));
check('compact floating pill (fixed, max-w 340, pointer-events safe)',
  wera.includes('fixed inset-x-0 top-[68px]') && wera.includes('max-w-[340px]')
  && wera.includes('pointer-events-none') && wera.includes('pointer-events-auto'));
check('dismissible + dismissal remembered',
  wera.includes('wersely-wera-popup-dismissed-v1')
  && wera.includes('aria-label="Dismiss Wera AI popup"'));
check('Notify me posts real interest endpoint',
  wera.includes("feature_id: 'wera-ask-pdf'")
  && wera.includes('/api/social/coming-soon/interest'));
check('Wersely W logo mark prominent on orb + by Wersely',
  wera.includes('WeraLogoMark') && wera.includes('by Wersely')
  && wera.includes('M11 13 L22.5 47 L32 21'));
check('real WebGL orb shader (fresnel sphere + particles + ring)',
  wera.includes("getContext('webgl'") && wera.includes('fres')
  && wera.includes('Orbiting particles') && wera.includes('depth ring'));
check('pointer parallax', wera.includes('uMouse') && wera.includes('onPointer'));
check('lazy idle start', wera.includes('requestIdleCallback'));
check('mobile light: DPR cap + 30fps cap',
  wera.includes('lowPower ? 1 : 1.75') && wera.includes('>= 33'));
check('pauses off-screen/hidden',
  wera.includes('IntersectionObserver') && wera.includes('visibilitychange'));
check('reduced-motion static frame',
  wera.includes('prefers-reduced-motion: reduce') && css.includes('.wera-popup { animation: none; }'));
check('static CSS orb fallback both themes',
  css.includes('.wera-orb-aurora') && css.includes('.wera-orb-ink'));
check('theme-aware via useBg preset ink/aurora',
  wera.includes('useBg()') && wera.includes("bg.preset === 'ink'"));
check('canvas never blocks clicks',
  wera.includes('pointer-events-none absolute inset-0'));
check('honest coming-soon copy, not live',
  wera.includes('Coming soon') && wera.includes('not live yet'));
check('Ask Wera about anything input present',
  wera.includes('Ask Wera about anything') && wera.includes('id="wera-ask"'));
check('no suggestion chips', !/chip/i.test(wera));
check('submit = coming soon + notify capture, no fake answer',
  wera.includes('Wera is coming soon') && wera.includes('no') && wera.includes('fake AI answer')
  && wera.includes('nothing was sent or stored'));
check('premium geometric W/orb logo in popup, header, coming soon, favicon',
  wera.includes('M11 13 L22.5 47 L32 21') && app.includes('M11 13 L22.5 47 L32 21')
  && favicon.includes('M11 13 L22.5 47 L32 21') && favicon.includes('C9A227'));
check('old chunky W logo gone everywhere',
  !wera.includes('M6 12 L18 54') && !app.includes('M6 12 L18 54') && !favicon.includes('M8 14 L19 50'));
check('no personal name in popup', !/Piyush/i.test(wera));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
