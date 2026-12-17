// Wersely personalization: username, daily greetings, moods, stickers, ranks.
// Everything lives in localStorage on the user's own device — no account,
// no server storage, nothing about the person leaves the browser.

import type { Region } from './festivals';

export type Vibe = 'corporate' | 'genz';
/** Optional, never required. Used only to theme the starter DP and the
 * order sticker rewards arrive in — every sticker stays available to
 * everyone, and any unlocked sticker can be anyone's DP. */
export type Gender = 'female' | 'male' | 'nonbinary' | 'prefer-not';
export const GENDER_OPTIONS: { id: Gender; label: string }[] = [
  { id: 'female', label: 'Female' },
  { id: 'male', label: 'Male' },
  { id: 'nonbinary', label: 'Non-binary' },
  { id: 'prefer-not', label: 'Prefer not to say' },
];

export interface Profile {
  // Selected only once (one-time setup, or Social profile creation) and
  // then permanent — settings show it locked; only an empty (skipped)
  // username may still be set, once. Matches the Social username, which
  // the server likewise never allows changing.
  username: string;
  dpStickerId: string | null;
  merges: number;
  moodId: string | null;
  moodDate: string | null; // local YYYY-MM-DD the mood was picked
  vibe: Vibe;
  region: Region | null; // null = auto-detect from timezone/locale
  gender: Gender | null; // optional; null = not chosen, stored only if chosen
  dpManuallyChosen: boolean; // true once the user picks their own DP
  setupDone: boolean; // one-time questions asked once; skipping counts
  socialOpen: boolean; // preferred "open to add friends" for Wersely Social
  unlockedStickerIds: string[]; // kept forever, even if gender pool changes
}

export const PROFILE_KEY = 'wersely-profile-v1';
export const PROFILE_EVENT = 'wersely:profile';
export const MERGE_EVENT = 'wersely:merge-complete';
export const TOOL_EVENT = 'wersely:tool-complete';

const EMPTY: Profile = { username: '', dpStickerId: null, merges: 0, moodId: null, moodDate: null, vibe: 'corporate', region: null, gender: null, dpManuallyChosen: false, setupDone: false, socialOpen: true, unlockedStickerIds: [] };

export function loadProfile(): Profile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<Profile>;
    return {
      username: typeof parsed.username === 'string' ? parsed.username.slice(0, 24) : '',
      dpStickerId: typeof parsed.dpStickerId === 'string' ? parsed.dpStickerId : null,
      merges: Number.isFinite(parsed.merges) ? Math.max(0, Math.floor(parsed.merges as number)) : 0,
      moodId: typeof parsed.moodId === 'string' ? parsed.moodId : null,
      moodDate: typeof parsed.moodDate === 'string' ? parsed.moodDate : null,
      vibe: parsed.vibe === 'genz' ? 'genz' : 'corporate',
      region: (typeof parsed.region === 'string' ? parsed.region : null) as Region | null,
      gender: (['female', 'male', 'nonbinary', 'prefer-not'] as const)
        .includes(parsed.gender as Gender) ? (parsed.gender as Gender) : null,
      dpManuallyChosen: parsed.dpManuallyChosen === true,
      // Existing users who already personalised are never re-asked.
      setupDone: parsed.setupDone === true
        || (parsed.setupDone === undefined && Boolean(
          parsed.username || parsed.merges || parsed.moodId || parsed.gender)),
      socialOpen: parsed.socialOpen !== false,
      unlockedStickerIds: Array.isArray(parsed.unlockedStickerIds)
        ? parsed.unlockedStickerIds.filter((x): x is string => typeof x === 'string')
        // Migration: derive from merge count using the legacy reward order.
        : legacyUnlockedIds(
            Number.isFinite(parsed.merges) ? Math.max(0, Math.floor(parsed.merges as number)) : 0,
            (['female', 'male', 'nonbinary', 'prefer-not'] as const)
              .includes(parsed.gender as Gender) ? (parsed.gender as Gender) : null),
    };
  } catch {
    return { ...EMPTY };
  }
}

export function saveProfile(profile: Profile): Profile {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    /* private mode etc. — personalization is optional */
  }
  window.dispatchEvent(new CustomEvent(PROFILE_EVENT, { detail: profile }));
  return profile;
}

export function updateProfile(patch: Partial<Profile>): Profile {
  return saveProfile({ ...loadProfile(), ...patch });
}

// ---------------------------------------------------------------- greetings
// 10 openings × 10 middles × 10 closings = exactly 1000 unique messages.
// One message per day, chosen deterministically from the local date, so the
// same day always shows the same greeting and tomorrow brings a new one.

const OPENINGS = [
  'Today has a quiet kind of magic',
  'A fresh page is open in front of you',
  'Your documents missed you',
  'Something good is quietly brewing',
  'The day is yours to shape',
  'A small win is closer than it looks',
  'Your ideas deserve a tidy home',
  'Momentum loves a gentle start',
  'This is a fine day to finish things',
  'Calm focus looks good on you',
];

const MIDDLES = [
  'one careful step will carry you far',
  'every page you tidy makes room to breathe',
  'the next small task is the only one that matters',
  'your future self is already grateful',
  'good work grows from unhurried moments',
  'a clear desk makes a clear mind',
  'you have handled harder days than this',
  'tiny progress still counts as progress',
  'the details will take care of themselves',
  'a deep breath is a perfectly good beginning',
];

const CLOSINGS = [
  "Let's make it count.",
  'One document at a time.',
  "You've got this.",
  'Start where you are.',
  'Make it gentle, make it done.',
  'Your pace is the right pace.',
  "Here's to a smooth day.",
  'Small steps, lovely results.',
  "Begin whenever you're ready.",
  'Today, we finish beautifully.',
];

export function greetingAt(index: number): string {
  const i = ((index % 1000) + 1000) % 1000;
  const opening = OPENINGS[Math.floor(i / 100)];
  const middle = MIDDLES[Math.floor(i / 10) % 10];
  const closing = CLOSINGS[i % 10];
  return `${opening} — ${middle}. ${closing}`;
}

export function allGreetings(): string[] {
  return Array.from({ length: 1000 }, (_, i) => greetingAt(i));
}

export function localDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Day number in local time, so the greeting flips at local midnight. */
export function greetingIndexForDate(date = new Date()): number {
  const localMidnight = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayNumber = Math.round(
    (localMidnight.getTime() - localMidnight.getTimezoneOffset() * 60000) / 86400000,
  );
  return ((dayNumber % 1000) + 1000) % 1000;
}

export function greetingForDate(date = new Date()): string {
  return greetingAt(greetingIndexForDate(date));
}

export function timeGreeting(date = new Date()): 'Good morning' | 'Good afternoon' | 'Good evening' {
  const h = date.getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

// ------------------------------------------------------------------- moods

export interface Mood {
  id: string;
  label: string;
  emoji: string;
  animation: string; // CSS class from index.css
  accent: string;
  soft: string;
  line: string; // how the greeting adapts
}

export const MOODS: Mood[] = [
  { id: 'happy', label: 'Happy', emoji: '😊', animation: 'emoji-bounce', accent: '#C15F3C', soft: '#F8E9DE', line: 'That smile suits you. Let’s turn it into finished pages.' },
  { id: 'excited', label: 'Excited', emoji: '✨', animation: 'emoji-twinkle', accent: '#6D4BD8', soft: '#EFEAFB', line: 'Big energy today — perfect for clearing the pile.' },
  { id: 'calm', label: 'Calm', emoji: '🌿', animation: 'emoji-sway', accent: '#4C7A57', soft: '#E7F0E4', line: 'Slow and steady. We’ll keep everything gentle.' },
  { id: 'focused', label: 'Focused', emoji: '🎯', animation: 'emoji-pulse', accent: '#2F5D8A', soft: '#E3EDF6', line: 'Locked in. One tool, one document, done.' },
  { id: 'sleepy', label: 'Sleepy', emoji: '🌙', animation: 'emoji-float', accent: '#5B5EA6', soft: '#E8E9F5', line: 'Low battery mode is fine. Small steps only.' },
  { id: 'stressed', label: 'Stressed', emoji: '🫧', animation: 'emoji-wobble', accent: '#B7791F', soft: '#F7ECD2', line: 'Breathe out. We’ll untangle it one page at a time.' },
];

export function moodById(id: string | null): Mood | undefined {
  return MOODS.find((m) => m.id === id);
}

// ---------------------------------------------------------------- stickers
// Original chibi mascots drawn as inline SVG (see StickerArt.tsx).
// No copyrighted characters — every sticker is a Wersely original.

export type Rarity = 'Common' | 'Rare' | 'Epic' | 'Legendary';
export type Ears = 'cat' | 'bunny' | 'fox' | 'bear' | 'none';
export type Accessory = 'star' | 'leaf' | 'moon' | 'bell' | 'ribbon' | 'glasses' | 'flower' | 'crown' | 'none';

export type StickerTheme = 'sakura' | 'nebula' | 'meadow';
/** Gender-wise reward pools: distinct original anime sets per selection.
 * Non-binary / prefer-not-to-say / unchosen share the neutral pool. */
export type StickerPool = 'female' | 'male' | 'neutral';

export interface Sticker {
  id: string;
  name: string;
  rarity: Rarity;
  theme: StickerTheme;
  pool: StickerPool;
  bg: string;
  hair: string;
  ears: Ears;
  earColor: string;
  accessory: Accessory;
  blush: string;
  happyEyes: boolean;
  personality: string; // one-line character personality, shown on reveal
}

export const STICKERS: Sticker[] = [
  { id: 'momo', theme: 'sakura', pool: 'female', name: 'Momo the Paper Cat', rarity: 'Common', bg: '#FDEBD7', hair: '#E8A15C', ears: 'cat', earColor: '#E8A15C', accessory: 'bell', blush: '#F6A48F', happyEyes: true, personality: 'Sweet paper-cat who naps on warm printouts and wakes for chai.' },
  { id: 'piko', theme: 'meadow', pool: 'neutral', name: 'Piko', rarity: 'Common', bg: '#E3F0E4', hair: '#7BAF7E', ears: 'none', earColor: '#7BAF7E', accessory: 'leaf', blush: '#F2B8A0', happyEyes: false, personality: 'Gentle sprout-sprite who cheers for every finished page.' },
  { id: 'boba', theme: 'meadow', pool: 'neutral', name: 'Boba', rarity: 'Common', bg: '#F3E7D8', hair: '#8A5A3B', ears: 'bear', earColor: '#8A5A3B', accessory: 'none', blush: '#EFA08C', happyEyes: true, personality: 'Cozy bear buddy; believes every problem is smaller after a snack.' },
  { id: 'nori', theme: 'nebula', pool: 'male', name: 'Nori', rarity: 'Common', bg: '#E1EBF5', hair: '#3E5C76', ears: 'cat', earColor: '#3E5C76', accessory: 'star', blush: '#F2B8A0', happyEyes: false, personality: 'Calm star-cat who organises files by moonlight.' },
  { id: 'hana', theme: 'sakura', pool: 'female', name: 'Hana', rarity: 'Rare', bg: '#FBE7EE', hair: '#D96C8A', ears: 'bunny', earColor: '#F3B8CB', accessory: 'flower', blush: '#F49AB4', happyEyes: true, personality: 'Bunny gardener who plants bookmarks and grows good moods.' },
  { id: 'taro', theme: 'nebula', pool: 'male', name: 'Taro', rarity: 'Rare', bg: '#E9E4F6', hair: '#6D4BD8', ears: 'fox', earColor: '#8B6FE0', accessory: 'glasses', blush: '#F2B8A0', happyEyes: false, personality: 'Clever fox scholar; reads footnotes for fun.' },
  { id: 'miso', theme: 'sakura', pool: 'female', name: 'Miso', rarity: 'Rare', bg: '#FFF3D6', hair: '#D9A441', ears: 'cat', earColor: '#D9A441', accessory: 'ribbon', blush: '#F6A48F', happyEyes: true, personality: 'Sunny cat chef who seasons documents with a little sparkle.' },
  { id: 'yuki', theme: 'meadow', pool: 'neutral', name: 'Yuki', rarity: 'Rare', bg: '#E6F4F8', hair: '#9FC6D8', ears: 'bunny', earColor: '#C7E2EE', accessory: 'moon', blush: '#F4B8C4', happyEyes: false, personality: 'Quiet snow bunny who loves tidy folders and soft landings.' },
  { id: 'poko', theme: 'nebula', pool: 'male', name: 'Poko', rarity: 'Epic', bg: '#FDE8D8', hair: '#C15F3C', ears: 'fox', earColor: '#D97B52', accessory: 'star', blush: '#F2997F', happyEyes: true, personality: 'Bold little fox explorer, first to try every new tool.' },
  { id: 'lulu', theme: 'sakura', pool: 'female', name: 'Lulu', rarity: 'Epic', bg: '#EFE3F7', hair: '#9B59B6', ears: 'cat', earColor: '#9B59B6', accessory: 'ribbon', blush: '#F0A6C0', happyEyes: true, personality: 'Dreamy cat artist painting margins with ribbons and stars.' },
  { id: 'sora', theme: 'nebula', pool: 'male', name: 'Sora', rarity: 'Epic', bg: '#DDEBF7', hair: '#2F5D8A', ears: 'none', earColor: '#2F5D8A', accessory: 'glasses', blush: '#F2B8A0', happyEyes: false, personality: 'Sky-minded thinker who sees the whole document at a glance.' },
  { id: 'mochi', theme: 'meadow', pool: 'neutral', name: 'Mochi', rarity: 'Epic', bg: '#F9EDE4', hair: '#E5C9A8', ears: 'bear', earColor: '#E5C9A8', accessory: 'flower', blush: '#F6A48F', happyEyes: true, personality: 'Soft bear hug in character form; professional encourager.' },
  { id: 'astra', theme: 'nebula', pool: 'male', name: 'Astra', rarity: 'Legendary', bg: '#E4E0F5', hair: '#4B3F8F', ears: 'cat', earColor: '#4B3F8F', accessory: 'moon', blush: '#EFA8C8', happyEyes: false, personality: 'Moonlit guardian of archives, keeper of legendary pages.' },
  { id: 'sol', theme: 'meadow', pool: 'neutral', name: 'Sol', rarity: 'Legendary', bg: '#FFF0C9', hair: '#E8B33C', ears: 'fox', earColor: '#E8B33C', accessory: 'crown', blush: '#F6A48F', happyEyes: true, personality: 'Radiant fox of sunrise deadlines — never misses a golden hour.' },
  { id: 'wersely-chan', theme: 'sakura', pool: 'female', name: 'Wersely-chan', rarity: 'Legendary', bg: '#F8E9DE', hair: '#201A17', ears: 'cat', earColor: '#201A17', accessory: 'crown', blush: '#F2997F', happyEyes: true, personality: 'The heart of Wersely; celebrates every document you finish.' },
  // Female pool additions (sakura)
  { id: 'sakura', theme: 'sakura', pool: 'female', name: 'Sakura', rarity: 'Common', bg: '#FDE7EF', hair: '#E57AA2', ears: 'bunny', earColor: '#F6C3D4', accessory: 'flower', blush: '#F49AB4', happyEyes: true, personality: 'Cheerful blossom girl who turns Mondays pink.' },
  { id: 'rin', theme: 'sakura', pool: 'female', name: 'Rin', rarity: 'Common', bg: '#F3E8F7', hair: '#7E57A8', ears: 'cat', earColor: '#7E57A8', accessory: 'bell', blush: '#F0A6C0', happyEyes: false, personality: 'Cool, kind cat-girl DJ of focus playlists and clean desks.' },
  { id: 'akari', theme: 'sakura', pool: 'female', name: 'Akari', rarity: 'Rare', bg: '#FFF1DE', hair: '#D96C4A', ears: 'fox', earColor: '#E08A63', accessory: 'ribbon', blush: '#F6A48F', happyEyes: true, personality: 'Warm fox girl whose smile fixes bad days and bad formatting.' },
  { id: 'himari', theme: 'sakura', pool: 'female', name: 'Himari', rarity: 'Epic', bg: '#FFF6D9', hair: '#C99A2E', ears: 'bunny', earColor: '#EAD28A', accessory: 'star', blush: '#F4B183', happyEyes: true, personality: 'Sunflower-hearted bunny girl, champion of big dreams.' },
  // Male pool additions (nebula)
  { id: 'kai', theme: 'nebula', pool: 'male', name: 'Kai', rarity: 'Common', bg: '#E2EEF7', hair: '#2E6E8E', ears: 'fox', earColor: '#4A90B5', accessory: 'none', blush: '#F2B8A0', happyEyes: false, personality: 'Ocean-calm fox boy who surfs deadlines without splashing.' },
  { id: 'ren', theme: 'nebula', pool: 'male', name: 'Ren', rarity: 'Common', bg: '#E7EAF6', hair: '#3B3F6B', ears: 'cat', earColor: '#3B3F6B', accessory: 'star', blush: '#F2B8A0', happyEyes: true, personality: 'Quiet star-cat boy; loyal, sharp, always has a spare pen.' },
  { id: 'daichi', theme: 'nebula', pool: 'male', name: 'Daichi', rarity: 'Rare', bg: '#E4F0E6', hair: '#4A7A52', ears: 'bear', earColor: '#4A7A52', accessory: 'leaf', blush: '#EFA08C', happyEyes: true, personality: 'Grounded bear boy who carries heavy files like feathers.' },
  { id: 'yoru', theme: 'nebula', pool: 'male', name: 'Yoru', rarity: 'Rare', bg: '#E9E6F5', hair: '#2C2A4A', ears: 'cat', earColor: '#2C2A4A', accessory: 'moon', blush: '#D9A7C7', happyEyes: false, personality: 'Night-owl cat boy who finishes work while the city sleeps.' },
  // Neutral pool additions (meadow)
  { id: 'sprout', theme: 'meadow', pool: 'neutral', name: 'Sprout', rarity: 'Common', bg: '#EAF4E2', hair: '#6FA85C', ears: 'none', earColor: '#6FA85C', accessory: 'leaf', blush: '#F2B8A0', happyEyes: true, personality: 'Tiny optimist growing one good habit at a time.' },
  { id: 'pebble', theme: 'meadow', pool: 'neutral', name: 'Pebble', rarity: 'Rare', bg: '#EDEAE4', hair: '#8A8378', ears: 'bear', earColor: '#8A8378', accessory: 'none', blush: '#EFA08C', happyEyes: false, personality: 'Steady little bear; small, solid, unshakeable.' },
  { id: 'breeze', theme: 'meadow', pool: 'neutral', name: 'Breeze', rarity: 'Rare', bg: '#E2F2F0', hair: '#4E9A94', ears: 'bunny', earColor: '#9FD3CE', accessory: 'star', blush: '#F4B8C4', happyEyes: true, personality: 'Free-spirited bunny who makes heavy days feel lighter.' },
  { id: 'fern', theme: 'meadow', pool: 'neutral', name: 'Fern', rarity: 'Epic', bg: '#E6F0E4', hair: '#3F7A4E', ears: 'fox', earColor: '#5C9A6B', accessory: 'flower', blush: '#F2B8A0', happyEyes: false, personality: 'Forest-wise fox who knows every shortcut through the pages.' },
];

export const RARITY_STYLES: Record<Rarity, string> = {
  Common: 'bg-stone-200 text-stone-700',
  Rare: 'bg-sky-100 text-sky-800',
  Epic: 'bg-violet-100 text-violet-800',
  Legendary: 'bg-amber-100 text-amber-800',
};

const RARITY_ORDER: Record<Rarity, number> = {
  Common: 0, Rare: 1, Epic: 2, Legendary: 3,
};

/** Which reward pool a gender selection draws from. */
export function poolForGender(gender: Gender | null): StickerPool {
  if (gender === 'female') return 'female';
  if (gender === 'male') return 'male';
  return 'neutral'; // non-binary, prefer-not-to-say, or not chosen
}

export const POOL_LABELS: Record<StickerPool, string> = {
  female: 'Sakura pool 🌸',
  male: 'Nebula pool 🌌',
  neutral: 'Meadow pool 🌿',
};

/** One pool in reward order: Common → Rare → Epic → Legendary. */
export function stickerPool(gender: Gender | null): Sticker[] {
  const pool = poolForGender(gender);
  return STICKERS.filter((st) => st.pool === pool)
    .sort((a, b) => RARITY_ORDER[a.rarity] - RARITY_ORDER[b.rarity]);
}

/** Legacy (pre-pool) reward order, only for migrating old profiles. */
function legacyUnlockedIds(merges: number, gender: Gender | null): string[] {
  const theme = themeForGender(gender);
  const ordered = STICKERS.map((sticker, index) => ({ sticker, index }))
    .sort((a, b) =>
      RARITY_ORDER[a.sticker.rarity] - RARITY_ORDER[b.sticker.rarity]
      || Number(b.sticker.theme === theme) - Number(a.sticker.theme === theme)
      || a.index - b.index)
    .map(({ sticker }) => sticker);
  return ordered.slice(0, Math.floor(merges / 2)).map((st) => st.id);
}

/** Next sticker a merge reward would unlock from the selected pool. */
export function nextPoolSticker(
  gender: Gender | null, unlockedIds: string[],
): Sticker | null {
  return stickerPool(gender).find((st) => !unlockedIds.includes(st.id)) ?? null;
}

/** Unlocked count: explicit ids when known, else legacy merge-derived. */
export function unlockedCount(merges: number, unlockedIds?: string[]): number {
  if (unlockedIds) return unlockedIds.length;
  return Math.min(Math.floor(merges / 2), STICKERS.length);
}

export function isUnlockedSticker(stickerId: string, profile: Profile): boolean {
  return profile.unlockedStickerIds.includes(stickerId)
    || profile.dpStickerId === stickerId;
}

/** Merges still needed for the next sticker, or null when pool complete. */
export function mergesToNextSticker(
  merges: number, gender: Gender | null = null, unlockedIds?: string[],
): number | null {
  if (unlockedIds && !nextPoolSticker(gender, unlockedIds)) return null;
  if (!unlockedIds && unlockedCount(merges) >= STICKERS.length) return null;
  return merges % 2 === 0 ? 2 : 1;
}

/** Mascot theme matching a selection (art direction per pool). */
export function themeForGender(gender: Gender | null): StickerTheme | null {
  if (gender === 'female') return 'sakura';
  if (gender === 'male') return 'nebula';
  if (gender === 'nonbinary' || gender === 'prefer-not') return 'meadow';
  return null;
}

/**
 * Collection display order: current gender pool first (reward order),
 * then any already-unlocked stickers from other pools (kept forever).
 */
export function orderedStickers(
  gender: Gender | null, unlockedIds: string[] = [],
): Sticker[] {
  const pool = stickerPool(gender);
  const extras = STICKERS.filter(
    (st) => st.pool !== poolForGender(gender) && unlockedIds.includes(st.id));
  return [...pool, ...extras];
}

/** Starter DP auto-assigned from the selected gender pool. */
export function defaultDpForGender(gender: Gender | null): string | null {
  if (gender === 'female') return 'momo';
  if (gender === 'male') return 'nori';
  if (gender === 'nonbinary') return 'piko';
  if (gender === 'prefer-not') return 'boba';
  return null;
}

/**
 * Set (or clear) the optional gender. Future sticker rewards switch to
 * the new gender pool; already-unlocked stickers are always kept.
 * Assigns the pool starter DP unless the user picked their own DP.
 * Clearing never takes a DP or sticker away.
 */
export function setGender(gender: Gender | null): Profile {
  const profile = loadProfile();
  const patch: Partial<Profile> = { gender };
  if (gender && !profile.dpManuallyChosen) {
    patch.dpStickerId = defaultDpForGender(gender);
  }
  return updateProfile(patch);
}

/** Manually choose any unlocked sticker as DP (any gender, any sticker). */
export function chooseDp(stickerId: string): Profile {
  return updateProfile({ dpStickerId: stickerId, dpManuallyChosen: true });
}

// ------------------------------------------------------------------- ranks

export interface Rank {
  name: string;
  emoji: string;
  minMerges: number;
}

export const RANKS: Rank[] = [
  { name: 'Page Rookie', emoji: '🌱', minMerges: 0 },
  { name: 'Paper Pal', emoji: '📄', minMerges: 2 },
  { name: 'Merge Apprentice', emoji: '🧩', minMerges: 4 },
  { name: 'Document Ranger', emoji: '🧭', minMerges: 6 },
  { name: 'PDF Knight', emoji: '🛡️', minMerges: 10 },
  { name: 'Archive Ace', emoji: '🗂️', minMerges: 14 },
  { name: 'Grand Archivist', emoji: '📚', minMerges: 20 },
  { name: 'Legend of Pages', emoji: '👑', minMerges: 30 },
];

export function rankFor(merges: number): Rank {
  let current = RANKS[0];
  for (const rank of RANKS) if (merges >= rank.minMerges) current = rank;
  return current;
}

export function nextRank(merges: number): Rank | null {
  return RANKS.find((r) => r.minMerges > merges) ?? null;
}

/** 0..1 progress from the current rank threshold toward the next rank. */
export function rankProgress(merges: number): number {
  const current = rankFor(merges);
  const next = nextRank(merges);
  if (!next) return 1;
  return Math.min(1, Math.max(0, (merges - current.minMerges) / (next.minMerges - current.minMerges)));
}

// ------------------------------------------------------------- merge reward

export interface MergeReward {
  merges: number;
  unlocked: Sticker | null;
  rankUp: Rank | null;
}

/** Pure unlock/rank logic: every 2 merges earns the next character
 * from the selected gender pool (already-unlocked are skipped/kept). */
export function rewardFor(before: number, after: number,
  gender: Gender | null = null, unlockedIds: string[] = []): MergeReward {
  const earned = Math.floor(after / 2) > Math.floor(before / 2);
  const unlocked = earned ? nextPoolSticker(gender, unlockedIds) : null;
  const rankUp = rankFor(after).name !== rankFor(before).name ? rankFor(after) : null;
  return { merges: after, unlocked, rankUp };
}

/** Record one real, completed merge download and broadcast the reward. */
export function recordMerge(announce = true): MergeReward {
  const profile = loadProfile();
  const reward = rewardFor(profile.merges, profile.merges + 1,
    profile.gender, profile.unlockedStickerIds);
  saveProfile({
    ...profile,
    merges: reward.merges,
    unlockedStickerIds: reward.unlocked
      ? [...profile.unlockedStickerIds, reward.unlocked.id]
      : profile.unlockedStickerIds,
  });
  if (announce) {
    window.dispatchEvent(new CustomEvent(MERGE_EVENT, { detail: reward }));
  }
  return reward;
}

// ------------------------------------------------------------------- memes
// 20 setups × 10 middles × 10 endings = exactly 2000 unique, original,
// safe-for-work corporate / Gen-Z meme messages. Text only, no copied memes.

export interface Meme {
  text: string;
  category: string;
  emoji: string;
}

const MEME_SETUPS: { category: string; emoji: string; text: string }[] = [
  { category: 'Meetings', emoji: '📅', text: 'When the meeting could have been an email' },
  { category: 'Meetings', emoji: '🎥', text: 'When someone says "quick sync" and opens a 47-slide deck' },
  { category: 'Deadlines', emoji: '⏰', text: 'When the deadline was yesterday but the brief arrived today' },
  { category: 'Deadlines', emoji: '🔥', text: 'When "urgent" appears in the subject line for the third time' },
  { category: 'PDF Life', emoji: '📄', text: 'When the file is named final_FINAL_v7_REAL.pdf' },
  { category: 'PDF Life', emoji: '🗂️', text: 'When someone sends 19 PDFs instead of one merged file' },
  { category: 'PDF Life', emoji: '✍️', text: 'When the PDF needs one tiny edit and nobody has the source file' },
  { category: 'Printers', emoji: '🖨️', text: 'When the printer works for everyone except you' },
  { category: 'Printers', emoji: '📠', text: 'When the printer says "PC LOAD LETTER" in 2026' },
  { category: 'Mondays', emoji: '☕', text: 'When Monday arrives before your coffee does' },
  { category: 'Mondays', emoji: '🌧️', text: 'When your calendar is full before 9 AM on a Monday' },
  { category: 'Email', emoji: '📧', text: 'When you reply-all by accident and realise instantly' },
  { category: 'Email', emoji: '📬', text: 'When "per my last email" is doing heavy lifting' },
  { category: 'Wi-Fi', emoji: '📶', text: 'When the Wi-Fi drops right as you unmute to speak' },
  { category: 'Wi-Fi', emoji: '🧊', text: 'When your screen freezes mid-sentence on a video call' },
  { category: 'Office Life', emoji: '💼', text: 'When "let’s circle back" means nobody knows the answer' },
  { category: 'Office Life', emoji: '🪑', text: 'When the one free meeting room gets booked as you reach it' },
  { category: 'Gen Z at Work', emoji: '💀', text: 'When the spreadsheet has 40 tabs and zero labels' },
  { category: 'Gen Z at Work', emoji: '🫠', text: 'When you nod in the meeting and understand nothing' },
  { category: 'Gen Z at Work', emoji: '✨', text: 'When you finish the task early and act busy like a professional' },
];

const MEME_MIDDLES = [
  'and everyone just stares at the screen',
  'but somehow it is still your problem',
  'and the group chat goes silent',
  'while your coffee goes cold',
  'and nobody wants to make eye contact',
  'but the show must go on',
  'and you smile like this is totally fine',
  'while someone says "just five more minutes"',
  'and the to-do list grows by two',
  'but you handle it like a main character',
];

const MEME_ENDINGS = [
  '— productivity has left the chat.',
  '— corporate life is a comedy show.',
  '— this meeting is now a core memory.',
  '— send help, or snacks.',
  '— and that is why we merge PDFs first.',
  '— HR has been notified (lovingly).',
  '— the vibes are surviving, barely.',
  '— another day, another plot twist.',
  '— your calendar sends its regards.',
  '— we move. We always move.',
];

export function memeAt(index: number): Meme {
  const i = ((index % 2000) + 2000) % 2000;
  const setup = MEME_SETUPS[Math.floor(i / 100)];
  const middle = MEME_MIDDLES[Math.floor(i / 10) % 10];
  const ending = MEME_ENDINGS[i % 10];
  return {
    text: `${setup.text}, ${middle} ${ending}`,
    category: setup.category,
    emoji: setup.emoji,
  };
}

export function allMemes(): Meme[] {
  return Array.from({ length: 2000 }, (_, i) => memeAt(i));
}

/** Deterministic meme of the day (offset from the greeting so they differ). */
export function memeIndexForDate(date = new Date()): number {
  const localMidnight = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayNumber = Math.round(
    (localMidnight.getTime() - localMidnight.getTimezoneOffset() * 60000) / 86400000,
  );
  return (((dayNumber * 7 + 13) % 2000) + 2000) % 2000;
}

export function memeForDate(date = new Date()): Meme {
  return memeAt(memeIndexForDate(date));
}


export interface ToolCelebration {
  toolName: string;
  emoji: string;
  line: string;
  reward: MergeReward | null;
}

const CELEBRATION_EMOJI = ['🎉', '🥳', '🚀', '🌟', '🎊', '😄', '🏆', '💫'];
const CELEBRATION_LINES = [
  'Beautifully done — your document is ready!',
  'That was smooth. Enjoy your file!',
  'Done and dusted. Great work!',
  'Your PDF just levelled up!',
  'Perfectly handled, as promised.',
];

/** Big live-emoji celebration for ANY completed tool task. */
export function celebrateTool(toolName: string, reward: MergeReward | null = null) {
  const pick = <T,>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];
  const detail: ToolCelebration = {
    toolName,
    emoji: pick(CELEBRATION_EMOJI),
    line: pick(CELEBRATION_LINES),
    reward,
  };
  window.dispatchEvent(new CustomEvent(TOOL_EVENT, { detail }));
  return detail;
}
