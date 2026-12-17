// Gender-wise anime character reward pools — logic tests.
// Run: node tests/test_stickers.mjs   (uses frontend's esbuild to bundle TS)
import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../frontend/node_modules/esbuild/lib/main.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(mkdtempSync(join(tmpdir(), 'wersely-')), 'personal.mjs');
await build({
  entryPoints: [join(root, 'frontend/src/personal.ts')],
  bundle: true, format: 'esm', outfile, logLevel: 'silent',
});
const P = await import(outfile);

let pass = 0;
const check = (name, cond) => {
  assert.ok(cond, name);
  pass += 1;
  console.log(`PASS  ${name}`);
};

// Three distinct pools, 9 characters each, every rarity tier present.
for (const [gender, pool] of [['female', 'female'], ['male', 'male'],
    ['nonbinary', 'neutral'], ['prefer-not', 'neutral'], [null, 'neutral']]) {
  const stickers = P.stickerPool(gender);
  check(`${gender} -> ${pool} pool of 9`,
    stickers.length === 9 && stickers.every((s) => s.pool === pool));
  for (const rarity of ['Common', 'Rare', 'Epic', 'Legendary']) {
    check(`${pool} pool has ${rarity}`,
      stickers.some((s) => s.rarity === rarity));
  }
  // Reward order is rarity-ascending.
  const order = { Common: 0, Rare: 1, Epic: 2, Legendary: 3 };
  check(`${pool} pool rarity order`,
    stickers.every((s, i) => i === 0 || order[s.rarity] >= order[stickers[i - 1].rarity]));
}
const femaleIds = new Set(P.stickerPool('female').map((s) => s.id));
const maleIds = new Set(P.stickerPool('male').map((s) => s.id));
const neutralIds = new Set(P.stickerPool('nonbinary').map((s) => s.id));
check('pools are distinct (no overlap)',
  [...femaleIds].every((id) => !maleIds.has(id) && !neutralIds.has(id))
  && [...maleIds].every((id) => !neutralIds.has(id)));
check('27 characters, all named with personality lines',
  P.STICKERS.length === 27
  && P.STICKERS.every((s) => s.name && s.personality && s.personality.length > 15));

// Every 2 merges earns the next character from the selected pool.
let unlocked = [];
let reward = P.rewardFor(0, 1, 'female', unlocked);
check('1 merge: no character yet', reward.unlocked === null);
reward = P.rewardFor(1, 2, 'female', unlocked);
check('2 merges: first female-pool character',
  reward.unlocked && reward.unlocked.pool === 'female'
  && reward.unlocked.rarity === 'Common');
unlocked = [reward.unlocked.id];
reward = P.rewardFor(3, 4, 'female', unlocked);
check('4 merges: next female character, not a repeat',
  reward.unlocked && reward.unlocked.pool === 'female'
  && !unlocked.includes(reward.unlocked.id));
unlocked.push(reward.unlocked.id);

// Gender change switches future rewards; already-unlocked are kept.
reward = P.rewardFor(5, 6, 'male', unlocked);
check('after switching to male: next reward is male-pool',
  reward.unlocked && reward.unlocked.pool === 'male');
check('kept characters still in gallery after switch',
  P.orderedStickers('male', unlocked).some((s) => s.id === unlocked[0]));
check('nextPoolSticker skips unlocked',
  !unlocked.includes(P.nextPoolSticker('female', unlocked).id));

// Neutral pool for non-binary / prefer-not / unchosen.
check('nonbinary reward is neutral',
  P.rewardFor(1, 2, 'nonbinary', []).unlocked.pool === 'neutral');
check('prefer-not reward is neutral',
  P.rewardFor(1, 2, 'prefer-not', []).unlocked.pool === 'neutral');

// Pool completion: no more rewards, mergesToNextSticker null.
const allFemale = P.stickerPool('female').map((s) => s.id);
check('completed pool gives no duplicate reward',
  P.rewardFor(17, 18, 'female', allFemale).unlocked === null);
check('mergesToNextSticker null when pool complete',
  P.mergesToNextSticker(18, 'female', allFemale) === null);
check('mergesToNextSticker counts down',
  P.mergesToNextSticker(3, 'female', unlocked) === 1
  && P.mergesToNextSticker(4, 'female', unlocked) === 2);

// Starter DP comes from the selected pool.
for (const gender of ['female', 'male', 'nonbinary', 'prefer-not']) {
  const dp = P.STICKERS.find((s) => s.id === P.defaultDpForGender(gender));
  check(`starter DP for ${gender} is from its pool`,
    dp && dp.pool === P.poolForGender(gender));
}

console.log(`\n${pass} passed, 0 failed`);
