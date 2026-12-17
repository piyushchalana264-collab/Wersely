import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Settings, Shuffle, Sparkles, X } from 'lucide-react';
import {
  GENDER_OPTIONS, MERGE_EVENT, MOODS, TOOL_EVENT, chooseDp, setGender, PROFILE_EVENT, RARITY_STYLES, STICKERS,
  greetingForDate, loadProfile, localDateKey, memeAt,
  memeIndexForDate, mergesToNextSticker, moodById, nextRank, POOL_LABELS, rankFor, stickerPool,
  rankProgress, timeGreeting, updateProfile,
  type Gender, type MergeReward, type Profile, type ToolCelebration, type Vibe,
} from './personal';
import StickerArt, { AnimatedDpToggle } from './StickerArt';
import {
  REGIONS, detectRegion, festivalGreeting, festivalToday,
  formatFestivalDate, upcomingFestivals, type Region,
} from './festivals';

/** Live profile state, synced across every component via custom events. */
export function useProfile(): Profile {
  const [profile, setProfile] = useState<Profile>(() => loadProfile());
  useEffect(() => {
    const onProfile = (e: Event) => setProfile((e as CustomEvent<Profile>).detail);
    const onStorage = () => setProfile(loadProfile());
    window.addEventListener(PROFILE_EVENT, onProfile);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(PROFILE_EVENT, onProfile);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return profile;
}

export function Avatar({ profile, size = 'h-11 w-11' }: { profile: Profile; size?: string }) {
  const sticker = STICKERS.find((s) => s.id === profile.dpStickerId);
  if (sticker) {
    return (
      <span className={`inline-block shrink-0 overflow-hidden rounded-full ring-2 ring-white/70 ${size}`} title={sticker.name}>
        <StickerArt sticker={sticker} />
      </span>
    );
  }
  return (
    <span
      className={`grid shrink-0 place-items-center rounded-full bg-accent font-display font-semibold text-white ring-2 ring-white/70 ${size}`}
      aria-hidden
    >
      {(profile.username.trim()[0] || 'W').toUpperCase()}
    </span>
  );
}

export function VibeToggle({ profile, dark = false }: { profile: Profile; dark?: boolean }) {
  const set = (vibe: Vibe) => updateProfile({ vibe });
  const base = 'min-h-[36px] rounded-full px-3 py-1.5 text-xs font-semibold transition active:scale-95';
  const active = dark ? 'bg-paper text-ink shadow' : 'bg-ink text-paper shadow';
  const idle = dark ? 'text-paper/60 hover:text-paper' : 'text-ink/55 hover:text-ink';
  return (
    <div
      className={`inline-flex items-center gap-1 rounded-full border p-1 ${dark ? 'border-paper/25 bg-paper/10' : 'border-ink/10 bg-white'}`}
      role="group"
      aria-label="Vibe: Corporate or Gen Z"
    >
      <button type="button" onClick={() => set('corporate')} aria-pressed={profile.vibe === 'corporate'} className={`${base} ${profile.vibe === 'corporate' ? active : idle}`}>
        <span className="emoji-sway inline-block" aria-hidden>💼</span> Corporate
      </button>
      <button type="button" onClick={() => set('genz')} aria-pressed={profile.vibe === 'genz'} className={`${base} ${profile.vibe === 'genz' ? active : idle}`}>
        <span className="emoji-twinkle inline-block" aria-hidden>✨</span> Gen Z
      </button>
    </div>
  );
}

export function GreetingPanel() {
  const profile = useProfile();
  const [draft, setDraft] = useState(profile.username);
  const [genderDraft, setGenderDraft] = useState<string>(profile.gender || '');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [rankOpen, setRankOpen] = useState(false);
  const today = localDateKey();
  const mood = profile.moodDate === today ? moodById(profile.moodId) : undefined;
  const genz = profile.vibe === 'genz';
  const rank = rankFor(profile.merges);
  const upcoming = nextRank(profile.merges);
  const toSticker = mergesToNextSticker(profile.merges, profile.gender, profile.unlockedStickerIds);
  const accent = mood?.accent || (genz ? '#7C3AED' : '#C15F3C');
  const emoji = mood?.emoji || (genz ? '✨' : '👋');
  const region: Region = profile.region || detectRegion();
  const fest = festivalToday(region);
  const nextFests = upcomingFestivals(region, 3);

  const moodChips = (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pick today's mood">
      {MOODS.map((m) => {
        const selected = mood?.id === m.id;
        return (
          <button key={m.id} type="button" aria-pressed={selected}
            onClick={() => updateProfile({ moodId: m.id, moodDate: today })}
            className={`inline-flex min-h-[36px] items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition active:scale-90 ${
              selected ? 'border-transparent text-white shadow' : 'border-ink/15 bg-white hover:border-ink/35'}`}
            style={selected ? { backgroundColor: m.accent } : undefined}>
            <span className={`inline-block ${selected ? m.animation : ''}`} aria-hidden>{m.emoji}</span>
            {m.label}
          </button>
        );
      })}
    </div>
  );

  const genderSelect = (
    <select value={genderDraft} aria-label="Gender (optional, private)"
      onChange={(e) => {
        setGenderDraft(e.target.value);
        if (profile.setupDone) setGender((e.target.value || null) as Gender | null);
      }}
      className="min-h-[36px] rounded-full border border-ink/15 bg-white px-2.5 py-1 text-xs font-semibold outline-none focus:border-accent">
      <option value="">Gender (optional)</option>
      {GENDER_OPTIONS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
    </select>
  );

  const regionSelect = (
    <select value={region} aria-label="Your region for festival greetings"
      onChange={(e) => updateProfile({ region: e.target.value as Region })}
      className="min-h-[36px] rounded-full border border-ink/15 bg-white px-2.5 py-1 text-xs font-semibold outline-none focus:border-accent">
      {REGIONS.map((r) => <option key={r.id} value={r.id}>{r.flag} {r.label}</option>)}
    </select>
  );

  const openToggle = (
    <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink/65">
      <input type="checkbox" checked={profile.socialOpen}
        onChange={(e) => updateProfile({ socialOpen: e.target.checked })}
        className="h-4 w-4 accent-[#b45309]" />
      Open to add friends on Wersely Social
    </label>
  );

  // One-time setup: asked once on first visit, never again prominently.
  // Skipping counts as answered; everything stays editable in settings.
  if (!profile.setupDone) {
    const finish = (apply: boolean) => {
      if (apply) {
        setGender((genderDraft || null) as Gender | null);
        updateProfile({ username: draft.trim().slice(0, 24), setupDone: true });
      } else {
        updateProfile({ setupDone: true });
      }
    };
    return (
      <section aria-label="Make Wersely yours"
        className="rounded-2xl bg-[#FAF6EF] p-4 text-ink shadow-lift sm:p-5"
        style={{ boxShadow: `0 18px 44px -22px ${accent}66, 0 2px 8px rgba(32,26,23,.12)` }}>
        <p className="font-display text-lg font-semibold tracking-tight">
          <span className="emoji-wave inline-block" aria-hidden>👋</span> Make Wersely yours
          <span className="ml-2 align-middle text-xs font-normal text-ink/45">20 seconds · asked once · all optional</span>
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={24}
            placeholder="Your username" aria-label="Your username"
            className="min-w-0 flex-1 basis-40 rounded-full border border-ink/15 bg-white px-3.5 py-2 text-sm outline-none focus:border-accent" />
          {genderSelect}
          <VibeToggle profile={profile} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          {moodChips}
          {openToggle}
        </div>
        <p className="mt-2 text-[11px] text-ink/45">
          Gender is private (never shown to others, only suggests DP/stickers).
          Everything can be changed later in settings.
        </p>
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={() => finish(true)}
            className="min-h-[40px] rounded-full bg-ink px-5 py-2 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95">
            Done ✨
          </button>
          <button type="button" onClick={() => finish(false)}
            className="min-h-[40px] rounded-full border border-ink/15 bg-white px-5 py-2 text-sm font-semibold transition hover:border-ink/40 active:scale-95">
            Skip for now
          </button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Your Wersely greeting"
      className="rounded-2xl bg-[#FAF6EF] p-4 text-ink shadow-lift"
      style={{ boxShadow: `0 18px 44px -22px ${accent}66, 0 2px 8px rgba(32,26,23,.12)` }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Avatar profile={profile} size="h-10 w-10" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-lg font-semibold leading-tight tracking-tight">
            {timeGreeting()}{profile.username ? `, ${profile.username}` : ''}{' '}
            <span className={`inline-block ${mood?.animation || 'emoji-wave'}`} role="img" aria-label="greeting emoji">{emoji}</span>
          </p>
          <p className="truncate text-xs text-ink/55">
            {fest
              ? `${fest.emoji} ${festivalGreeting(fest, profile.username)}`
              : mood ? mood.line : `“${greetingForDate().split(' — ')[0]}.”`}
          </p>
        </div>
        {/* Small, catchy rank chip — tap to expand collection progress */}
        <button type="button" onClick={() => setRankOpen((v) => !v)} aria-expanded={rankOpen}
          className="inline-flex items-center gap-2 rounded-full border border-ink/10 bg-white py-1 pl-1 pr-3 shadow-card transition hover:border-accent/60 active:scale-95"
          title="Your rank and sticker progress">
          <Avatar profile={profile} size="h-7 w-7" />
          <span className="text-left leading-tight">
            <span className="block text-xs font-bold">
              <span className="emoji-bounce inline-block" aria-hidden>{rank.emoji}</span> {rank.name}
            </span>
            <span className="mt-0.5 block h-1.5 w-20 overflow-hidden rounded-full bg-ink/10" role="progressbar"
              aria-valuenow={Math.round(rankProgress(profile.merges) * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Rank progress">
              <span className="block h-full w-full origin-left rounded-full transition-transform duration-700"
                style={{ transform: `scaleX(${Math.max(0.04, rankProgress(profile.merges))})`, backgroundColor: accent }} />
            </span>
          </span>
          <span className="text-[11px] font-semibold text-ink/50">
            {toSticker === null ? '🎉 shelf full' : `🎴 ${toSticker} to sticker`}
          </span>
          <ChevronDown className={`h-3.5 w-3.5 text-ink/40 transition-transform ${rankOpen ? 'rotate-180' : ''}`} />
        </button>
        <button type="button" onClick={() => setSettingsOpen((v) => !v)} aria-expanded={settingsOpen}
          aria-label="Profile settings" title="Profile settings"
          className="grid min-h-[40px] min-w-[40px] place-items-center rounded-full border border-ink/10 bg-white text-ink/55 shadow-card transition hover:text-ink active:scale-95">
          <Settings className="h-4 w-4" />
        </button>
      </div>

      {rankOpen && (
        <p className="mt-2.5 rounded-xl bg-white/70 px-3 py-2 text-xs text-ink/65">
          {profile.merges} merge{profile.merges === 1 ? '' : 's'} ·{' '}
          {profile.unlockedStickerIds.length} characters earned · {stickerPool(profile.gender).length} in your pool ·{' '}
          {upcoming
            ? `${upcoming.minMerges - profile.merges} merges to ${upcoming.emoji} ${upcoming.name}`
            : 'Top rank reached 👑'}{' '}
          · <a href="#/characters" className="font-semibold text-accent hover:underline">View collection</a>
        </p>
      )}

      {settingsOpen && (
        <div className="mt-3 space-y-2.5 border-t border-ink/10 pt-3">
          <form className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              // Username is selected only once: this form can set it only
              // when setup was skipped without one; afterwards it locks.
              if (!profile.username) {
                updateProfile({ username: draft.trim().slice(0, 24) });
              }
            }}>
            {profile.username ? (
              <span className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-ink/10 bg-white px-3.5 py-1.5 text-sm font-semibold"
                title="Username is permanent">
                🔒 {profile.username}
                <span className="text-[11px] font-normal text-ink/45">permanent</span>
              </span>
            ) : (
              <>
                <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={24}
                  placeholder="Choose your username (once)" aria-label="Choose your username once"
                  className="min-w-0 flex-1 basis-36 rounded-full border border-ink/15 bg-white px-3.5 py-1.5 text-sm outline-none focus:border-accent" />
                <button type="submit" className="min-h-[36px] rounded-full bg-ink px-4 py-1.5 text-xs font-semibold text-paper transition hover:bg-accent active:scale-95">
                  Set once 🔒
                </button>
              </>
            )}
            {genderSelect}
            {regionSelect}
            <VibeToggle profile={profile} />
          </form>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {moodChips}
            {openToggle}
          </div>
          <div className="text-sm"><AnimatedDpToggle /></div>
          <p className="text-[11px] text-ink/45">
            Next festivals: {nextFests.map((f) => `${f.emoji} ${f.name} · ${formatFestivalDate(f)}`).join('  ·  ')}
            {' '}· Gender stays private; only your DP shows.
          </p>
        </div>
      )}
    </section>
  );
}

export function MemeCard() {
  const profile = useProfile();
  const genz = profile.vibe === 'genz';
  const [open, setOpen] = useState(false);
  const todayIndex = useMemo(() => memeIndexForDate(), []);
  const [index, setIndex] = useState(todayIndex);
  const [copied, setCopied] = useState(false);
  const meme = memeAt(index);
  const isToday = index === todayIndex;

  const shuffle = useCallback(() => {
    setCopied(false);
    setIndex((prev) => {
      let next = Math.floor(Math.random() * 2000);
      if (next === prev) next = (next + 1) % 2000;
      return next;
    });
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${meme.emoji} ${meme.text} — via Wersely`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        className="flex min-h-[52px] w-full items-center gap-3 rounded-2xl border border-ink/10 bg-white px-4 py-2.5 text-left shadow-card transition hover:border-accent/50 active:scale-[0.99]"
      >
        <span className="emoji-bounce inline-block text-2xl" aria-hidden>{meme.emoji}</span>
        <span className="flex-1">
          <span className="block font-display text-base font-semibold tracking-tight">
            {genz ? 'need a smile?' : 'Need a smile?'}
          </span>
          <span className="block text-xs text-ink/45">
            {genz ? "today's corporate meme, no pressure" : "Today's corporate meme — only if you want it"}
          </span>
        </span>
        <span className="text-sm font-semibold text-accent">Show me →</span>
      </button>
    );
  }

  return (
    <section aria-label="Meme of the day" className="relative overflow-hidden rounded-2xl border border-ink/10 bg-white p-4 shadow-card sm:p-5">
      <span aria-hidden className="pointer-events-none absolute -right-4 -top-6 select-none font-display text-[120px] italic leading-none text-accent-soft">
        ”
      </span>
      <div className="relative flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2.5 text-xs font-bold uppercase tracking-[0.18em] text-ink/45">
          <span className="emoji-bounce inline-block text-xl" aria-hidden>{meme.emoji}</span>
          {genz ? 'meme of the day fr' : 'Meme of the day'}
          <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-[11px] font-bold normal-case tracking-normal text-accent">
            {meme.category}
          </span>
          {!isToday && <span className="text-[11px] normal-case tracking-normal text-ink/40">(shuffled)</span>}
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={shuffle} className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-ink/15 bg-white px-3.5 py-1.5 text-xs font-semibold transition hover:border-accent hover:text-accent active:scale-90">
            <Shuffle className="h-3.5 w-3.5" /> Shuffle
          </button>
          <button type="button" onClick={copy} className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-xs font-semibold text-paper transition hover:bg-accent active:scale-90">
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied!' : 'Copy'}
          </button>
          <button type="button" onClick={() => setOpen(false)} aria-expanded={true}
            className="inline-flex min-h-[44px] items-center rounded-full border border-ink/15 bg-white px-3.5 py-1.5 text-xs font-semibold transition hover:border-ink/40 active:scale-90">
            Hide
          </button>
        </div>
      </div>
      <p key={index} className="meme-in relative mt-3 max-w-2xl font-display text-xl font-medium leading-snug tracking-tight text-ink sm:text-2xl">
        {meme.text}
      </p>
      <p className="relative mt-3 text-xs text-ink/40">
        One of 2,000 original corporate memes — a new one every day. Safe for the group chat and the boardroom.
      </p>
    </section>
  );
}

export function CelebrationOverlay() {
  const [celebration, setCelebration] = useState<ToolCelebration | null>(null);
  const timer = useRef<number>();

  useEffect(() => {
    const show = (detail: ToolCelebration) => {
      setCelebration(detail);
      window.clearTimeout(timer.current);
      // Sticker unlocks stay a little longer; plain celebrations are snappy.
      const hasReward = Boolean(detail.reward?.unlocked || detail.reward?.rankUp);
      timer.current = window.setTimeout(
        () => setCelebration(null), hasReward ? 12000 : 6000);
    };
    const onTool = (e: Event) => show((e as CustomEvent<ToolCelebration>).detail);
    const onMerge = (e: Event) => {
      const reward = (e as CustomEvent<MergeReward>).detail;
      if (reward.unlocked || reward.rankUp) {
        show({ toolName: 'Merge PDF', emoji: '🎉',
          line: 'Beautifully done — your document is ready!', reward });
      }
    };
    window.addEventListener(TOOL_EVENT, onTool);
    window.addEventListener(MERGE_EVENT, onMerge);
    return () => {
      window.removeEventListener(TOOL_EVENT, onTool);
      window.removeEventListener(MERGE_EVENT, onMerge);
      window.clearTimeout(timer.current);
    };
  }, []);

  if (!celebration) return null;
  const { toolName, emoji, line, reward } = celebration;
  const unlocked = reward?.unlocked || null;
  const rankUp = reward?.rankUp || null;

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/60 p-5 backdrop-blur-sm"
      role="dialog" aria-modal="true" aria-label={`${toolName} complete`}
      onClick={() => setCelebration(null)}
      onKeyDown={(e) => e.key === 'Escape' && setCelebration(null)}>
      <div className="celebration-pop relative w-full max-w-sm overflow-hidden rounded-3xl bg-[#FAF6EF] p-7 text-center shadow-lift" onClick={(e) => e.stopPropagation()}>
        <div aria-hidden className="pointer-events-none absolute inset-0">
          {['🎉', '✨', '⭐', '🎊', '💫', '🌟', '🎈', '🥳'].map((e, i) => (
            <span key={i} className="confetti-emoji absolute text-2xl"
              style={{ left: `${6 + i * 12}%`, animationDelay: `${i * 0.16}s` }}>
              {e}
            </span>
          ))}
        </div>
        <button
          type="button"
          aria-label="Close celebration"
          onClick={() => setCelebration(null)}
          className="absolute right-4 top-4 grid min-h-[44px] min-w-[44px] place-items-center rounded-full border border-ink/10 bg-white text-ink/50 hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
        <p className="relative text-7xl leading-none" aria-hidden>
          <span className="emoji-big">{emoji}</span>
        </p>
        <h2 className="relative mt-4 font-display text-3xl font-semibold tracking-tight">
          {toolName} complete!
        </h2>
        <p className="relative mt-1.5 text-ink/60">{line}</p>
        {reward && (
          <p className="relative mt-3 flex items-center justify-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-accent">
            <Sparkles className="h-4 w-4" /> {reward.merges} merges complete
          </p>
        )}
        {unlocked && (
          <>
            <div className="sticker-pop relative mx-auto mt-5 h-44 w-44">
              <StickerArt sticker={unlocked} />
            </div>
            <h3 className="relative mt-4 font-display text-2xl font-semibold tracking-tight">
              <span className="emoji-bounce inline-block" aria-hidden>🎴</span> New character earned!
            </h3>
            <p className="relative mt-1.5 text-ink/60">
              <strong className="text-ink">{unlocked.name}</strong>{' '}
              <span className={`ml-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${RARITY_STYLES[unlocked.rarity]}`}>{unlocked.rarity}</span>{' '}
              <span className="text-xs font-semibold text-ink/45">{POOL_LABELS[unlocked.pool]}</span>
            </p>
            <p className="relative mx-auto mt-2 max-w-xs text-sm italic leading-snug text-ink/65">
              “{unlocked.personality}”
            </p>
          </>
        )}
        {rankUp && (
          <p className="relative mt-3 font-display text-xl font-semibold">
            <span className="emoji-bounce inline-block" aria-hidden>{rankUp.emoji}</span>{' '}
            Rank up — you are now a {rankUp.name}!
          </p>
        )}
        <div className="relative mt-6 flex gap-2">
          {unlocked && (
            <button
              type="button"
              onClick={() => { chooseDp(unlocked.id); setCelebration(null); }}
              className="min-h-[44px] flex-1 rounded-full bg-ink py-2.5 text-sm font-semibold text-paper transition hover:bg-accent active:scale-95"
            >
              Set as my DP
            </button>
          )}
          <button
            type="button"
            onClick={() => setCelebration(null)}
            className="min-h-[44px] flex-1 rounded-full border border-ink/15 bg-white py-2.5 text-sm font-semibold transition hover:border-ink/40 active:scale-95"
          >
            {unlocked ? 'Keep collecting' : 'Lovely, thanks!'}
          </button>
        </div>
      </div>
    </div>
  );
}
