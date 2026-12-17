import { useEffect, useRef, useState } from 'react';
import { ImagePlus, RotateCcw, Sparkles, X } from 'lucide-react';
import { STICKERS } from './personal';
import StickerArt from './StickerArt';

// Background Studio: site-wide WebGL shader presets, your own uploaded
// image, and an original Wersely anime mascot accent. Everything is stored
// only in this browser (localStorage) — no uploads to any server, and every
// mascot is an original Wersely character (zero copyrighted content).

// Only two built-in themes: Aurora (default) and Ink Flow — plus the
// user's own uploaded wallpaper.
export type BgPreset = 'aurora' | 'ink' | 'custom';

export interface BgSettings {
  preset: BgPreset;
  intensity: number; // 0..1 colour/motion strength
  blur: number; // px, custom image + shader softening
  dim: number; // 0..0.85 readability overlay
  mascot: boolean;
  mascotId: string;
  customImage: string | null; // data URL, stored locally only
}

const KEY = 'wersely-bg-v1';
const EVENT = 'wersely:bg';
const DEFAULTS: BgSettings = {
  // Default theme: Aurora — flowing WebGL aurora ribbons.
  preset: 'aurora', intensity: 0.75, blur: 0, dim: 0.28,
  mascot: false, mascotId: 'momo', customImage: null,
};

export const PRESETS: { id: BgPreset; name: string; thumb: string }[] = [
  { id: 'aurora', name: 'Aurora ✨', thumb: 'linear-gradient(160deg,#0B2B33,#2FA37C 50%,#7C5CD6)' },
  { id: 'ink', name: 'Ink Flow', thumb: 'linear-gradient(140deg,#2A1D16,#C15F3C 55%,#C9A227)' },
];

const MODE: Record<string, number> = { ink: 1, aurora: 2 };

export function loadBg(): BgSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const saved = { ...DEFAULTS, ...(JSON.parse(raw) as Partial<BgSettings>) };
    // Removed presets (Nebula/Sakura/etc.) migrate to the Aurora default;
    // a custom preset without its image does too.
    if (saved.preset !== 'aurora' && saved.preset !== 'ink'
      && !(saved.preset === 'custom' && saved.customImage)) {
      saved.preset = 'aurora';
    }
    return saved;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveBg(next: BgSettings): BgSettings {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Quota (large custom image): keep settings, drop the image copy.
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...next, customImage: null }));
    } catch { /* private mode — session only */ }
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  return next;
}

export function useBg(): BgSettings {
  const [bg, setBg] = useState<BgSettings>(() => loadBg());
  useEffect(() => {
    const on = (e: Event) => setBg((e as CustomEvent<BgSettings>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return bg;
}

export function openBackgroundStudio() {
  window.dispatchEvent(new CustomEvent('wersely:open-bg'));
}

const FRAG = `
precision mediump float;
uniform vec2 u_res; uniform float u_time; uniform float u_mode;
uniform float u_intensity; uniform vec2 u_mouse;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x),
             mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  for(int i=0;i<4;i++){ v += a*noise(p); p = p*2.03 + 11.7; a *= 0.5; }
  return v;
}
void main(){
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = uv; p.x *= u_res.x / u_res.y;
  float t = u_time * 0.05;
  vec3 paper = vec3(0.980, 0.965, 0.937);
  vec3 col = paper;
  if (u_mode < 1.5) {                       // Ink Flow
    vec2 q = vec2(fbm(p*2.2+t), fbm(p*2.2+vec2(5.2,1.3)-t));
    float n = fbm(p*2.2 + q*2.4 + u_mouse*0.35);
    col = mix(vec3(0.13,0.09,0.07), vec3(0.757,0.373,0.235), smoothstep(0.25,0.75,n));
    col = mix(col, vec3(0.788,0.635,0.153), smoothstep(0.62,0.92,n)*0.8);
  } else {                                  // Aurora (default)
    float band = sin(uv.x*4.0 + fbm(p*2.0+t)*5.0 + t*2.0)*0.5+0.5;
    float curtain = smoothstep(0.15,0.85,uv.y) * band;
    col = mix(vec3(0.043,0.169,0.20), vec3(0.184,0.639,0.486), curtain);
    col = mix(col, vec3(0.486,0.361,0.839), curtain*fbm(p*3.0-t));
    col += hash(floor(gl_FragCoord.xy/2.0)) > 0.997 ? 0.6 : 0.0;
  }
  col = mix(paper, col, clamp(u_intensity, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
}`;
const VERT = 'attribute vec2 a; void main(){ gl_Position = vec4(a,0.0,1.0); }';

function ShaderCanvas({ bg }: { bg: BgSettings }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(bg);
  stateRef.current = bg;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false });
    if (!gl) return;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mouse = { x: 0.5, y: 0.5 };
    const onMouse = (e: PointerEvent) => {
      mouse.x = e.clientX / window.innerWidth;
      mouse.y = 1 - e.clientY / window.innerHeight;
    };
    window.addEventListener('pointermove', onMouse, { passive: true });
    window.addEventListener('pointerdown', onMouse, { passive: true });

    let raf = 0;
    let last = 0;
    const isPhone = window.innerWidth < 820;
    const frameMs = isPhone ? 1000 / 30 : 0; // ~30fps cap on phones
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden) return;
      if (frameMs && now - last < frameMs) return;
      last = now;
      const dpr = Math.min(window.devicePixelRatio || 1, isPhone ? 1 : 1.5);
      const w = Math.floor(window.innerWidth * dpr);
      const h = Math.floor(window.innerHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
      const s = stateRef.current;
      gl.uniform2f(u('u_res'), w, h);
      gl.uniform1f(u('u_time'), reduced ? 12 : now / 1000);
      gl.uniform1f(u('u_mode'), MODE[s.preset] ?? MODE.aurora);
      gl.uniform1f(u('u_intensity'), s.intensity);
      gl.uniform2f(u('u_mouse'), mouse.x, mouse.y);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (reduced) cancelAnimationFrame(raf);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMouse);
      window.removeEventListener('pointerdown', onMouse);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className="pointer-events-none h-full w-full select-none"
      style={bg.blur ? { filter: `blur(${bg.blur}px)`, transform: 'scale(1.06)' } : undefined}
    />
  );
}

/** Fixed site-wide background + readability overlay + mascot accent. */
export function SiteBackground() {
  const bg = useBg();
  const mascot = STICKERS.find((s) => s.id === bg.mascotId) || STICKERS[0];
  return (
    <>
      <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        {bg.preset === 'custom' && bg.customImage ? (
          <img
            src={bg.customImage}
            alt=""
            className="pointer-events-none h-full w-full select-none object-cover"
            style={{ filter: bg.blur ? `blur(${bg.blur}px)` : undefined, transform: bg.blur ? 'scale(1.06)' : undefined }}
          />
        ) : (
          <ShaderCanvas bg={bg} />
        )}
        {/* readability overlay — tools stay legible over every background */}
        <div className="pointer-events-none absolute inset-0 bg-paper" style={{ opacity: bg.dim }} />
      </div>
      {bg.mascot && (
        <button
          type="button"
          onClick={openBackgroundStudio}
          title={`${mascot.name} — open Background Studio`}
          aria-label="Open Background Studio"
          className="mascot-float fixed bottom-5 right-5 z-30 h-16 w-16 overflow-hidden rounded-full shadow-lift ring-2 ring-white/80 transition hover:scale-105 sm:h-20 sm:w-20"
          style={{ marginBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
          <StickerArt sticker={mascot} />
        </button>
      )}
    </>
  );
}

export function BackgroundStudio() {
  const bg = useBg();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener('wersely:open-bg', on);
    return () => window.removeEventListener('wersely:open-bg', on);
  }, []);

  if (!open) return null;
  const patch = (p: Partial<BgSettings>) => saveBg({ ...loadBg(), ...p });

  const onUpload = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setNote('Please choose an image file.'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      patch({ preset: 'custom', customImage: dataUrl });
      setNote('Wallpaper saved in this browser only — never uploaded. Please only add wallpapers you have the rights to use.');
    };
    img.onerror = () => setNote('That image could not be read.');
    img.src = url;
  };

  const slider = (label: string, value: number, min: number, max: number, step: number,
    apply: (v: number) => void, format: (v: number) => string) => (
    <label className="block">
      <span className="flex items-center justify-between text-sm font-semibold">
        {label}<span className="text-ink/45">{format(value)}</span>
      </span>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => apply(Number(e.target.value))}
        className="mt-1.5 w-full accent-[#C15F3C]"
        aria-label={label}
      />
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 grid place-items-end bg-ink/55 backdrop-blur-sm sm:place-items-center sm:p-5"
      role="dialog" aria-modal="true" aria-label="Background Studio"
      onClick={() => setOpen(false)}>
      <div
        className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-[#FAF6EF] p-6 shadow-lift sm:rounded-3xl sm:p-7"
        onClick={(e) => e.stopPropagation()}
        style={{ paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom, 0px))' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-2xl font-semibold tracking-tight">
              <Sparkles className="h-5 w-5 text-accent" /> Background Studio
            </h2>
            <p className="mt-1 text-sm text-ink/55">
              Make Wersely yours — Aurora or Ink Flow, your own wallpaper, or a mascot friend.
              Saved on this device only.
            </p>
          </div>
          <button type="button" aria-label="Close Background Studio" onClick={() => setOpen(false)}
            className="grid min-h-[44px] min-w-[44px] place-items-center rounded-full border border-ink/10 bg-white text-ink/55 hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-3 gap-2.5">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" onClick={() => patch({ preset: p.id })}
              aria-pressed={bg.preset === p.id}
              className={`group overflow-hidden rounded-2xl border-2 text-left transition active:scale-95 ${
                bg.preset === p.id ? 'border-accent shadow-lift' : 'border-transparent hover:border-ink/25'}`}>
              <span aria-hidden className="block h-14 w-full" style={{ background: p.thumb }} />
              <span className="block bg-white px-2.5 py-1.5 text-xs font-semibold">{p.name}</span>
            </button>
          ))}
          <button type="button" onClick={() => fileRef.current?.click()}
            aria-pressed={bg.preset === 'custom'}
            className={`overflow-hidden rounded-2xl border-2 text-left transition active:scale-95 ${
              bg.preset === 'custom' ? 'border-accent shadow-lift' : 'border-dashed border-ink/25 hover:border-accent'}`}>
            <span className="grid h-14 w-full place-items-center bg-white text-accent">
              <ImagePlus className="h-6 w-6" />
            </span>
            <span className="block bg-white px-2.5 py-1.5 text-xs font-semibold">Your wallpaper</span>
          </button>
          <input ref={fileRef} type="file" accept="image/*" className="hidden"
            onChange={(e) => { onUpload(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        {note && <p className="mt-3 text-xs font-medium text-ink/60">{note}</p>}

        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {slider('Intensity', bg.intensity, 0, 1, 0.01, (v) => patch({ intensity: v }),
            (v) => `${Math.round(v * 100)}%`)}
          {slider('Blur', bg.blur, 0, 18, 1, (v) => patch({ blur: v }), (v) => `${v}px`)}
          {slider('Readability dim', bg.dim, 0, 0.85, 0.01, (v) => patch({ dim: v }),
            (v) => `${Math.round(v * 100)}%`)}
        </div>

        <div className="mt-6 border-t border-ink/10 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold">
              Anime mascot accent
              <span className="ml-2 font-normal text-ink/50">original Wersely characters only</span>
            </p>
            <button type="button" aria-pressed={bg.mascot}
              onClick={() => patch({ mascot: !bg.mascot })}
              className={`min-h-[44px] rounded-full px-4 py-2 text-sm font-semibold transition active:scale-95 ${
                bg.mascot ? 'bg-ink text-paper' : 'border border-ink/15 bg-white'}`}>
              {bg.mascot ? <>Mascot on <span className="emoji-twinkle inline-block" aria-hidden>✨</span></> : 'Mascot off'}
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {STICKERS.map((s) => (
              <button key={s.id} type="button" title={s.name} aria-label={`Mascot ${s.name}`}
                aria-pressed={bg.mascotId === s.id}
                onClick={() => patch({ mascotId: s.id, mascot: true })}
                className={`h-12 w-12 overflow-hidden rounded-full transition active:scale-90 ${
                  bg.mascotId === s.id ? 'ring-[3px] ring-accent' : 'ring-1 ring-ink/10 hover:ring-ink/35'}`}>
                <StickerArt sticker={s} />
              </button>
            ))}
          </div>
        </div>

        <button type="button"
          onClick={() => { saveBg({ ...DEFAULTS }); setNote('Back to Aurora, the default theme.'); }}
          className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-full border border-ink/15 bg-white px-4 py-2 text-sm font-semibold transition hover:border-ink/40 active:scale-95">
          <RotateCcw className="h-4 w-4" /> Reset background
        </button>
      </div>
    </div>
  );
}
