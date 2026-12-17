import { Trophy } from 'lucide-react';
import {
  POOL_LABELS, RANKS, RARITY_STYLES, chooseDp, isUnlockedSticker,
  orderedStickers, poolForGender, rankFor, stickerPool,
} from './personal';
import { useProfile } from './PersonalPanel';
import StickerArt from './StickerArt';

/** Sticker shelf + rank ladder — code-split, loads after first paint. */
export function CollectionSection() {
  const profile = useProfile();
  const genz = profile.vibe === 'genz';
  const pool = stickerPool(profile.gender);
  const gallery = orderedStickers(profile.gender, profile.unlockedStickerIds);
  const unlockedInPool = pool.filter((st) => isUnlockedSticker(st.id, profile)).length;
  const rank = rankFor(profile.merges);

  return (
    <section id="collection" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-8 sm:px-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="flex items-center gap-3 font-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-ink/40">
            <span className="text-gold">✦</span>
            <span aria-hidden className="h-px w-10 bg-ink/20" />
            {genz ? 'sticker shelf' : 'Sticker collection'}
          </p>
          <h2 className="mt-2 font-display text-2xl font-semibold tracking-tight sm:text-3xl">
            {genz ? 'collect them all, bestie' : 'Earn an anime character every 2 merges'}
          </h2>
          <p className="mt-2 max-w-xl text-ink/55">
            Original Wersely anime characters — no copyrighted characters. Rewards come from your
            {' '}<strong className="text-ink">{POOL_LABELS[poolForGender(profile.gender)]}</strong> based on your
            optional gender selection; switching pools keeps every character you already earned,
            and any unlocked character can be your DP.
            You have <strong className="text-ink">{unlockedInPool} of {pool.length}</strong> in this pool
            {profile.unlockedStickerIds.length > unlockedInPool
              ? ` (+${profile.unlockedStickerIds.length - unlockedInPool} kept from other pools)` : ''}
            {' '}· {profile.merges} merges · <span className="emoji-bounce inline-block" aria-hidden>{rank.emoji}</span> {rank.name}
          </p>
        </div>
        <a href="#/tool/merge" className="rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95">
          Merge PDFs to earn
        </a>
      </div>

      <div className="mt-5 grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
        {gallery.map((sticker, i) => {
          const open = isUnlockedSticker(sticker.id, profile);
          const isDp = profile.dpStickerId === sticker.id;
          return (
            <div
              key={sticker.id}
              className={`rounded-2xl border bg-white p-3 text-center shadow-card transition ${
                open ? 'border-ink/10 hover:-translate-y-1 hover:shadow-lift' : 'border-ink/5 opacity-80'
              } ${isDp ? 'ring-2 ring-accent' : ''}`}
            >
              <div className={`mx-auto h-24 w-24 ${open && genz ? 'sticker-wiggle' : ''}`}>
                <StickerArt sticker={sticker} locked={!open} />
              </div>
              <p className="mt-3 font-display font-semibold leading-tight">{open ? sticker.name : '???'}</p>
              <span className={`mt-1.5 inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${open ? RARITY_STYLES[sticker.rarity] : 'bg-stone-100 text-stone-500'}`}>
                {open ? `${sticker.rarity} · ${POOL_LABELS[sticker.pool]}` : 'Earn every 2 merges'}
              </span>
              {open && (
                <p className="mt-1.5 text-[11px] leading-snug text-ink/55">{sticker.personality}</p>
              )}
              {open && (
                <button
                  type="button"
                  disabled={isDp}
                  onClick={() => chooseDp(sticker.id)}
                  className={`mt-3 block min-h-[44px] w-full rounded-full py-1.5 text-xs font-semibold transition active:scale-95 ${
                    isDp ? 'bg-accent-soft text-accent' : 'bg-ink text-paper hover:bg-accent'
                  }`}
                >
                  {isDp ? '✓ Your DP' : 'Set as DP'}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* rank ladder */}
      <div className="mt-6 rounded-2xl border border-ink/10 bg-white p-4 shadow-card">
        <p className="flex items-center gap-2 font-display text-xl font-semibold">
          <Trophy className="h-5 w-5 text-gold" /> Rank ladder
        </p>
        <ol className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {RANKS.map((r) => {
            const reached = profile.merges >= r.minMerges;
            const current = r.name === rank.name;
            return (
              <li
                key={r.name}
                className={`flex items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 text-sm ${
                  current ? 'border-accent bg-accent-soft font-semibold' : reached ? 'border-ink/10 bg-paper' : 'border-ink/5 text-ink/40'
                }`}
              >
                <span className="text-lg" aria-hidden><span className="emoji-bounce inline-block">{r.emoji}</span></span>
                <span className="flex-1">{r.name}</span>
                <span className="text-xs tabular-nums text-ink/45">{r.minMerges}+ merges</span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

