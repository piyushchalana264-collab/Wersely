import { useEffect, useState } from 'react';
import type { Sticker } from './personal';

/** Animated DP preference (device-local, on by default). Earned
 * characters gently bob/blink/sparkle everywhere they appear as a DP;
 * rarity adds flair. CSS transform/opacity only (performance-light),
 * and prefers-reduced-motion disables it in index.css. */
export const ANIMATED_DP_KEY = 'wersely-animated-dp';
export const ANIMATED_DP_EVENT = 'wersely-animated-dp-change';

export function animatedDpEnabled(): boolean {
  try { return localStorage.getItem(ANIMATED_DP_KEY) !== 'off'; }
  catch { return true; }
}

export function setAnimatedDp(on: boolean) {
  try { localStorage.setItem(ANIMATED_DP_KEY, on ? 'on' : 'off'); }
  catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent(ANIMATED_DP_EVENT, { detail: on }));
}

export function useAnimatedDp(): boolean {
  const [on, setOn] = useState<boolean>(() => animatedDpEnabled());
  useEffect(() => {
    const handler = (e: Event) =>
      setOn((e as CustomEvent<boolean>).detail);
    const onStorage = () => setOn(animatedDpEnabled());
    window.addEventListener(ANIMATED_DP_EVENT, handler);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(ANIMATED_DP_EVENT, handler);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return on;
}

export function AnimatedDpToggle() {
  const on = useAnimatedDp();
  return (
    <label className="flex items-start gap-2.5">
      <input type="checkbox" checked={on}
        onChange={(e) => setAnimatedDp(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[#b45309]" />
      <span>
        <span aria-hidden>✨</span> Animated DP character
        <span className="block text-xs text-ink/55">
          Your earned character gently moves everywhere. Turn off for a
          still DP (reduced-motion settings are always respected).
        </span>
      </span>
    </label>
  );
}

/**
 * Original chibi mascot stickers, drawn as inline SVG.
 * Every character is a Wersely original — no copyrighted designs.
 */
export default function StickerArt({
  sticker,
  locked = false,
  className = 'h-full w-full',
  animated,
}: {
  sticker: Sticker;
  locked?: boolean;
  className?: string;
  /** Defaults to the user's Animated DP setting; locked never moves. */
  animated?: boolean;
}) {
  const prefOn = useAnimatedDp();
  const moving = !locked && (animated ?? prefOn);
  const rarityClass = `dp-${sticker.rarity.toLowerCase()}`;
  const ink = '#2B2118';
  const skin = '#FFE3C9';
  const hair = locked ? '#8A8378' : sticker.hair;
  const ear = locked ? '#8A8378' : sticker.earColor;
  const bg = locked ? '#E7E0D2' : sticker.bg;
  const blush = locked ? '#B9B0A0' : sticker.blush;

  return (
    <svg viewBox="0 0 120 120"
      className={`${className}${moving ? ` dp-anim ${rarityClass}` : ''}`}
      role="img" aria-label={locked ? 'Locked sticker' : sticker.name}>
      {/* sticker blob background with white die-cut border */}
      <circle cx="60" cy="60" r="56" fill="#FFFFFF" />
      <circle cx="60" cy="60" r="50" fill={bg} />
      <circle className="dp-sparkle" cx="38" cy="34" r="3" fill="#FFFFFF" opacity="0.8" />
      <circle className="dp-sparkle" cx="88" cy="42" r="2.2" fill="#FFFFFF" opacity="0.8" />
      <circle className="dp-sparkle" cx="92" cy="82" r="2.6" fill="#FFFFFF" opacity="0.7" />

      {/* ears */}
      {sticker.ears === 'cat' && (
        <>
          <path d="M34 44 L30 20 L52 32 Z" fill={ear} stroke="#FFFFFF" strokeWidth="3" strokeLinejoin="round" />
          <path d="M86 44 L90 20 L68 32 Z" fill={ear} stroke="#FFFFFF" strokeWidth="3" strokeLinejoin="round" />
          <path d="M37 38 L35 27 L46 33 Z" fill={blush} />
          <path d="M83 38 L85 27 L74 33 Z" fill={blush} />
        </>
      )}
      {sticker.ears === 'bunny' && (
        <>
          <ellipse cx="42" cy="24" rx="8" ry="18" fill={ear} stroke="#FFFFFF" strokeWidth="3" transform="rotate(-10 42 24)" />
          <ellipse cx="78" cy="24" rx="8" ry="18" fill={ear} stroke="#FFFFFF" strokeWidth="3" transform="rotate(10 78 24)" />
          <ellipse cx="42" cy="26" rx="3.5" ry="11" fill={blush} transform="rotate(-10 42 26)" />
          <ellipse cx="78" cy="26" rx="3.5" ry="11" fill={blush} transform="rotate(10 78 26)" />
        </>
      )}
      {sticker.ears === 'fox' && (
        <>
          <path d="M32 46 L26 16 L54 30 Z" fill={ear} stroke="#FFFFFF" strokeWidth="3" strokeLinejoin="round" />
          <path d="M88 46 L94 16 L66 30 Z" fill={ear} stroke="#FFFFFF" strokeWidth="3" strokeLinejoin="round" />
          <path d="M35 38 L32 24 L47 31 Z" fill="#FFFFFF" opacity="0.85" />
          <path d="M85 38 L88 24 L73 31 Z" fill="#FFFFFF" opacity="0.85" />
        </>
      )}
      {sticker.ears === 'bear' && (
        <>
          <circle cx="36" cy="36" r="12" fill={ear} stroke="#FFFFFF" strokeWidth="3" />
          <circle cx="84" cy="36" r="12" fill={ear} stroke="#FFFFFF" strokeWidth="3" />
          <circle cx="36" cy="36" r="5.5" fill={blush} />
          <circle cx="84" cy="36" r="5.5" fill={blush} />
        </>
      )}

      {/* face */}
      <circle cx="60" cy="66" r="30" fill={locked ? '#CFC7B8' : skin} stroke="#FFFFFF" strokeWidth="3" />
      {/* hair fringe */}
      <path
        d="M30 62 Q28 34 60 34 Q92 34 90 62 Q82 46 72 52 Q64 42 54 50 Q42 42 30 62 Z"
        fill={hair}
      />
      <circle cx="60" cy="36" r="5" fill={hair} />

      {/* eyes (blink when animated) */}
      <g className="dp-eyes">
      {locked ? (
        <>
          <circle cx="48" cy="68" r="2.6" fill={ink} opacity="0.55" />
          <circle cx="72" cy="68" r="2.6" fill={ink} opacity="0.55" />
        </>
      ) : sticker.happyEyes ? (
        <>
          <path d="M42 68 Q48 61 54 68" fill="none" stroke={ink} strokeWidth="3" strokeLinecap="round" />
          <path d="M66 68 Q72 61 78 68" fill="none" stroke={ink} strokeWidth="3" strokeLinecap="round" />
        </>
      ) : (
        <>
          <ellipse cx="48" cy="68" rx="3.4" ry="4.6" fill={ink} />
          <ellipse cx="72" cy="68" rx="3.4" ry="4.6" fill={ink} />
          <circle cx="49.4" cy="66.2" r="1.3" fill="#FFFFFF" />
          <circle cx="73.4" cy="66.2" r="1.3" fill="#FFFFFF" />
        </>
      )}

      </g>

      {/* blush + mouth */}
      <ellipse cx="40" cy="78" rx="6" ry="3.6" fill={blush} opacity="0.85" />
      <ellipse cx="80" cy="78" rx="6" ry="3.6" fill={blush} opacity="0.85" />
      {locked ? (
        <path d="M55 80 Q60 77 65 80" fill="none" stroke={ink} strokeWidth="2.4" strokeLinecap="round" opacity="0.55" />
      ) : (
        <path d="M54 79 Q60 85 66 79 Q60 82 54 79 Z" fill={ink} />
      )}

      {/* accessories (wave on Epic/Legendary) */}
      <g className="dp-accessory">
      {!locked && sticker.accessory === 'star' && (
        <path d="M88 30 l2.6 5.6 6 .7 -4.5 4.1 1.2 5.9 -5.3-3 -5.3 3 1.2-5.9 -4.5-4.1 6-.7 Z" fill="#F2C94C" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round" />
      )}
      {!locked && sticker.accessory === 'leaf' && (
        <path d="M84 26 Q98 24 97 38 Q84 40 84 26 Z" fill="#6FA287" stroke="#FFFFFF" strokeWidth="1.6" />
      )}
      {!locked && sticker.accessory === 'moon' && (
        <path d="M94 24 a11 11 0 1 0 6 18 a13 13 0 0 1-6-18 Z" fill="#F2C94C" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round" />
      )}
      {!locked && sticker.accessory === 'bell' && (
        <>
          <path d="M46 94 Q60 100 74 94" fill="none" stroke="#C15F3C" strokeWidth="3.4" strokeLinecap="round" />
          <circle cx="60" cy="99" r="5.5" fill="#F2C94C" stroke="#FFFFFF" strokeWidth="1.6" />
          <circle cx="60" cy="101" r="1.4" fill={ink} />
        </>
      )}
      {!locked && sticker.accessory === 'ribbon' && (
        <>
          <path d="M84 34 L70 26 Q68 38 80 40 Z" fill="#E56B8C" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M84 34 L98 26 Q100 38 88 40 Z" fill="#E56B8C" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round" />
          <circle cx="84" cy="34" r="4" fill="#C94F74" stroke="#FFFFFF" strokeWidth="1.6" />
        </>
      )}
      {!locked && sticker.accessory === 'glasses' && (
        <>
          <circle cx="48" cy="68" r="10" fill="none" stroke={ink} strokeWidth="2.6" />
          <circle cx="72" cy="68" r="10" fill="none" stroke={ink} strokeWidth="2.6" />
          <path d="M58 68 L62 68" stroke={ink} strokeWidth="2.6" strokeLinecap="round" />
        </>
      )}
      {!locked && sticker.accessory === 'flower' && (
        <g fill="#F49AB4" stroke="#FFFFFF" strokeWidth="1.4">
          <circle cx="88" cy="28" r="5" />
          <circle cx="96" cy="34" r="5" />
          <circle cx="92" cy="42" r="5" />
          <circle cx="82" cy="40" r="5" />
          <circle cx="89" cy="35" r="3.4" fill="#F2C94C" />
        </g>
      )}
      {!locked && sticker.accessory === 'crown' && (
        <path d="M46 30 L50 18 L58 27 L64 15 L70 27 L78 18 L80 30 Z" fill="#F2C94C" stroke="#FFFFFF" strokeWidth="1.8" strokeLinejoin="round" transform="translate(-2 -4)" />
      )}

      </g>

      {locked && (
        <text x="60" y="104" textAnchor="middle" fontSize="17" fontWeight="700" fill="#8A8378" fontFamily="Georgia, serif">
          ?
        </text>
      )}
    </svg>
  );
}
