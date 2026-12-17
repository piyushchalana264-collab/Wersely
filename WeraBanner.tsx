import { useEffect, useRef, useState } from 'react';
import { Bell, Check, ChevronDown, Send, Sparkles, X } from 'lucide-react';
import { useBg } from './BackgroundStudio';

/**
 * Wera AI — SMALL floating popup (not a banner).
 * Compact glass pill pinned near the top of the homepage, dismissible with
 * the dismissal remembered in this browser. Inside: the Wersely "W" logo
 * mark prominently over a premium 3D WebGL orb (fresnel sphere, orbiting
 * particles, depth ring, pointer parallax, glow).
 * - Lazy: this whole module is code-split and the GL context starts on idle.
 * - Light on mobile: DPR cap 1, ~30fps cap, pauses off-screen / tab hidden.
 * - prefers-reduced-motion: one static frame, no float animation.
 * - No WebGL: CSS gradient orb + logo fallback stays visible.
 * - Canvas is pointer-events-none; only the pill's own buttons take clicks,
 *   so it can never block hero content around it.
 * - Colours follow the site theme: Aurora (teal/violet) / Ink Flow
 *   (clay/gold). Custom wallpaper keeps the Aurora palette.
 * Honest status: Wera AI is coming soon — concept only, not live yet.
 */

const DISMISS_KEY = 'wersely-wera-popup-dismissed-v1';
const NOTIFY_KEY = 'wersely-notify-wera-ask-pdf';

const VERT = `
attribute vec2 p;
void main(){ gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAG = `
precision highp float;
uniform vec2  uRes;
uniform float uTime;
uniform vec2  uMouse;   // -1..1 parallax target (smoothed on CPU)
uniform float uInk;     // 0 = Aurora, 1 = Ink Flow

float hash(float n){ return fract(sin(n) * 43758.5453); }

void main(){
  vec2 uv = (gl_FragCoord.xy * 2.0 - uRes) / min(uRes.x, uRes.y);
  float t = uTime;
  // Parallax: orb centre drifts a touch toward the pointer (depth cue).
  vec2 c = uv - uMouse * 0.06;
  float r = length(c);

  vec3 deep, mid, hi, glow;
  if (uInk > 0.5) {          // Ink Flow — clay / gold
    deep = vec3(0.16, 0.09, 0.06);
    mid  = vec3(0.757, 0.373, 0.235);
    hi   = vec3(0.98, 0.80, 0.45);
    glow = vec3(0.788, 0.635, 0.153);
  } else {                   // Aurora — teal / violet
    deep = vec3(0.03, 0.13, 0.20);
    mid  = vec3(0.16, 0.55, 0.62);
    hi   = vec3(0.62, 0.45, 0.98);
    glow = vec3(0.18, 0.84, 0.65);
  }

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  // Soft outer glow halo.
  float halo = exp(-r * r * 2.6) * 0.55;
  col += glow * halo;
  alpha += halo * 0.8;

  // Orbiting depth ring (tilted ellipse, brighter at the front).
  float ang = atan(c.y, c.x);
  vec2 ringP = vec2(c.x, c.y * 3.1);
  float ringD = abs(length(ringP) - 0.86);
  float ring = smoothstep(0.045, 0.0, ringD);
  float ringFront = 0.35 + 0.65 * smoothstep(0.2, -0.6, c.y);
  float ringShimmer = 0.75 + 0.25 * sin(ang * 3.0 - t * 1.4);
  col += hi * ring * ringFront * ringShimmer * 0.9;
  alpha = max(alpha, ring * ringFront * 0.9);

  // The orb: a shaded sphere (normal from circle equation).
  float R = 0.62;
  if (r < R) {
    float z = sqrt(max(0.0, R * R - r * r)) / R;
    vec3 n = normalize(vec3(c / R, z));
    vec3 lightDir = normalize(vec3(-0.45 + uMouse.x * 0.35, 0.65 + uMouse.y * 0.3, 0.8));
    float diff = clamp(dot(n, lightDir), 0.0, 1.0);
    float fres = pow(1.0 - z, 2.4);
    // Flowing energy bands wrapping the sphere.
    float bands = 0.5 + 0.5 * sin((n.x * 3.0 + n.y * 5.0) + t * 0.9
                    + 2.2 * sin(n.y * 4.0 - t * 0.6));
    vec3 body = mix(deep, mid, diff * 0.85 + bands * 0.25);
    body = mix(body, hi, pow(diff, 3.0) * 0.55 + bands * fres * 0.5);
    body += hi * fres * 0.85;                       // rim light
    float spec = pow(clamp(dot(reflect(-lightDir, n), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 42.0);
    body += vec3(1.0) * spec * 0.85;                // glass highlight
    float edge = smoothstep(R, R - 0.035, r);
    col = mix(col, body, edge);
    alpha = max(alpha, edge);
  }

  // Orbiting particles at varied depths (parallax offsets differ per depth).
  for (int i = 0; i < 26; i++) {
    float fi = float(i);
    float seed = hash(fi * 7.13);
    float depth = 0.35 + seed * 0.95;               // nearer = bigger/brighter
    float speed = (0.25 + seed * 0.5) * (mod(fi, 2.0) < 1.0 ? 1.0 : -1.0);
    float a = seed * 6.2831 + t * speed;
    float orbit = 0.72 + hash(fi * 3.7) * 0.24;
    vec2 pp = vec2(cos(a) * orbit, sin(a) * orbit * 0.42)
              + uMouse * 0.05 * depth;
    float d = length(uv - pp);
    float size = 0.012 + depth * 0.02;
    float spark = smoothstep(size, 0.0, d);
    float twinkle = 0.6 + 0.4 * sin(t * (1.5 + seed * 2.0) + seed * 40.0);
    col += mix(glow, hi, seed) * spark * twinkle * depth;
    alpha = max(alpha, spark * 0.9);
  }

  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

/** Wersely/Wera logo mark: premium geometric W monogram on an orbit arc
 *  with a gold spark — same mark as header, Coming Soon and favicon. */
function WeraLogoMark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true" fill="none">
      {/* orbit arc — the orb ring the W monogram rides on */}
      <path d="M7 41 C16 55 48 55 57 37" stroke="#C9A227" strokeWidth="3"
        strokeLinecap="round" opacity="0.95" />
      {/* refined geometric W: four clean diagonals, rounded joins */}
      <path d="M11 13 L22.5 47 L32 21 L41.5 47 L53 13" stroke="currentColor"
        strokeWidth="6.5" strokeLinecap="round" strokeLinejoin="round" />
      {/* Wera spark */}
      <circle cx="53" cy="9" r="3.4" fill="#C9A227" />
    </svg>
  );
}

function WeraOrb({ ink }: { ink: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inkRef = useRef(ink);
  inkRef.current = ink;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let cleanup = () => {};

    const start = () => {
      if (disposed) return;
      const gl = canvas.getContext('webgl', {
        antialias: true, alpha: true, powerPreference: 'low-power',
      });
      if (!gl) return; // CSS gradient fallback orb stays visible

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
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
      gl.useProgram(prog);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'p');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      const uRes = gl.getUniformLocation(prog, 'uRes');
      const uTime = gl.getUniformLocation(prog, 'uTime');
      const uMouse = gl.getUniformLocation(prog, 'uMouse');
      const uInk = gl.getUniformLocation(prog, 'uInk');

      const coarse = window.matchMedia('(pointer: coarse)').matches;
      const small = Math.min(window.innerWidth, window.innerHeight) < 820;
      const lowPower = coarse || small;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const mouse = { x: 0, y: 0 };
      const target = { x: 0, y: 0 };
      let raf = 0;
      let running = false;
      let visible = true;
      let lastFrame = 0;
      const t0 = performance.now();

      const resize = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, lowPower ? 1 : 1.75);
        const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
        const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0, 0, w, h);
        }
      };
      const draw = (now: number) => {
        resize();
        mouse.x += (target.x - mouse.x) * 0.06;
        mouse.y += (target.y - mouse.y) * 0.06;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform1f(uTime, reduced ? 4.2 : (now - t0) / 1000);
        gl.uniform2f(uMouse, mouse.x, mouse.y);
        gl.uniform1f(uInk, inkRef.current ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };
      const loop = (now: number) => {
        if (!lowPower || now - lastFrame >= 33) { // ~30fps cap on phones
          lastFrame = now;
          draw(now);
        }
        if (running) raf = requestAnimationFrame(loop);
      };
      const play = () => {
        if (running || reduced || !visible || document.hidden) return;
        running = true;
        raf = requestAnimationFrame(loop);
      };
      const pause = () => { running = false; cancelAnimationFrame(raf); };

      // Parallax follows the pointer anywhere near the popup (passive,
      // never intercepts clicks — canvas itself is pointer-events-none).
      const onPointer = (e: PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        target.x = Math.max(-1, Math.min(1, (e.clientX - cx) / 260));
        target.y = Math.max(-1, Math.min(1, (cy - e.clientY) / 260));
      };
      const onVis = () => (document.hidden ? pause() : play());
      const io = new IntersectionObserver(
        ([entry]) => { visible = entry.isIntersecting; if (visible) play(); else pause(); },
        { threshold: 0.02 },
      );

      window.addEventListener('pointermove', onPointer, { passive: true });
      document.addEventListener('visibilitychange', onVis);
      window.addEventListener('resize', resize);
      io.observe(canvas);
      resize();
      if (reduced) draw(performance.now()); // one static frame
      else play();

      cleanup = () => {
        pause();
        io.disconnect();
        window.removeEventListener('pointermove', onPointer);
        document.removeEventListener('visibilitychange', onVis);
        window.removeEventListener('resize', resize);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      };
    };

    // Lazy start: wait for idle so the popup never delays first paint.
    const idle = (window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    });
    let idleId = 0;
    let timer = 0;
    if (idle.requestIdleCallback) idleId = idle.requestIdleCallback(start, { timeout: 1200 });
    else timer = window.setTimeout(start, 350);

    return () => {
      disposed = true;
      if (idleId && idle.cancelIdleCallback) idle.cancelIdleCallback(idleId);
      if (timer) window.clearTimeout(timer);
      cleanup();
    };
  }, []);

  return (
    <span
      aria-hidden="true"
      className={`wera-orb relative grid h-14 w-14 shrink-0 place-items-center rounded-full ${
        ink ? 'wera-orb-ink' : 'wera-orb-aurora'
      }`}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full select-none"
      />
      {/* Prominent Wersely/Wera logo mark riding on the orb */}
      <WeraLogoMark className="relative z-10 h-7 w-7 text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.55)]" />
    </span>
  );
}

export default function WeraPopup() {
  const bg = useBg();
  const ink = bg.preset === 'ink';
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
  });
  const [open, setOpen] = useState(false);
  const [notified, setNotified] = useState(() => {
    try { return localStorage.getItem(NOTIFY_KEY) === '1'; } catch { return false; }
  });
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState(false);

  if (dismissed) return null;

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* session only */ }
  };

  const notify = async (): Promise<boolean> => {
    if (notified) return true;
    if (busy) return false;
    setBusy(true);
    try {
      let deviceId = localStorage.getItem('wersely-device-id');
      if (!deviceId) {
        deviceId = `dev-${Math.random().toString(36).slice(2)}-${Date.now()}`;
        localStorage.setItem('wersely-device-id', deviceId);
      }
      const token = localStorage.getItem('wersely-social-token');
      const res = await fetch('/api/social/coming-soon/interest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ feature_id: 'wera-ask-pdf', device_id: deviceId }),
      });
      if (res.ok) {
        setNotified(true);
        try { localStorage.setItem(NOTIFY_KEY, '1'); } catch { /* ignore */ }
        setBusy(false);
        return true;
      }
    } catch { /* best-effort; Coming Soon page has per-capability Notify me */ }
    setBusy(false);
    return false;
  };

  // Ask Wera: honest interest capture only — Wera is not live, so no
  // fake AI answer is ever shown and the question itself is not sent
  // or stored anywhere; submitting registers Notify-me interest.
  const askWera = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim() || busy) return;
    await notify();
    setAsked(true);
  };

  return (
    <div className="pointer-events-none fixed inset-x-0 top-[68px] z-30 flex justify-center px-3 sm:justify-end sm:px-5">
      <div
        role="complementary"
        aria-label="Wera AI coming soon"
        className={`wera-popup pointer-events-auto w-full max-w-[340px] rounded-[26px] border border-white/25 text-white shadow-[0_18px_50px_-12px_rgba(20,10,40,0.65)] backdrop-blur-xl ${
          ink
            ? 'bg-[linear-gradient(145deg,rgba(42,29,22,0.88),rgba(120,52,28,0.82)_55%,rgba(90,64,10,0.85))]'
            : 'bg-[linear-gradient(145deg,rgba(8,38,48,0.88),rgba(24,80,92,0.80)_45%,rgba(62,36,120,0.86))]'
        }`}
      >
        <div className="flex items-center gap-3 px-3.5 py-3">
          <WeraOrb ink={ink} />
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="min-w-0 flex-1 text-left"
          >
            <span className="flex items-center gap-2">
              <span className="font-display text-[17px] font-semibold leading-none tracking-tight">
                Wera <span className="italic text-white/85">AI</span>
              </span>
              <span className="rounded-full bg-white/20 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider">
                Coming soon
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-white/70 transition-transform ${open ? 'rotate-180' : ''}`}
                aria-hidden
              />
            </span>
            <span className="mt-1 block truncate text-[12px] leading-snug text-white/75">
              Ask Wera about anything…
            </span>
          </button>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Dismiss Wera AI popup"
            className="grid h-8 w-8 shrink-0 place-items-center self-start rounded-full text-white/70 transition hover:bg-white/15 hover:text-white active:scale-90"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {open && (
          <div className="px-4 pb-4 pt-0.5">
            <p className="text-[12.5px] leading-relaxed text-white/80">
              Wera is coming to Wersely — ask your PDF, summarise, translate,
              write, build resumes, presentations, websites and posters, and
              study smarter. Concept preview only, not live yet.
            </p>
            {asked ? (
              <div role="status" className="mt-3 rounded-2xl bg-white/15 px-3.5 py-3 text-[12.5px] leading-relaxed text-white">
                <span className="flex items-center gap-1.5 font-bold">
                  <Sparkles className="h-4 w-4" aria-hidden /> Wera is coming soon ✨
                </span>
                <span className="mt-1 block text-white/80">
                  {notified
                    ? 'You’re on the Notify-me list — we’ll tell you the moment Wera can answer. Your question stayed on this device; nothing was sent or stored.'
                    : 'Wera can’t answer yet. Tap Notify me and we’ll tell you the moment she can. Your question stayed on this device; nothing was sent or stored.'}
                </span>
              </div>
            ) : (
              <form onSubmit={askWera} className="mt-3">
                <label htmlFor="wera-ask" className="sr-only">Ask Wera about anything</label>
                <div className="flex items-center gap-1.5 rounded-full bg-white/95 p-1 pl-3.5 shadow-inner">
                  <Sparkles className="h-4 w-4 shrink-0 text-violet-600" aria-hidden />
                  <input
                    id="wera-ask"
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder="Ask Wera about anything…"
                    maxLength={240}
                    autoComplete="off"
                    className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink/45"
                  />
                  <button
                    type="submit"
                    disabled={!question.trim() || busy}
                    aria-label="Ask Wera"
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-ink text-paper transition hover:bg-accent active:scale-90 disabled:opacity-40"
                  >
                    <Send className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </form>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={notify}
                disabled={notified || busy}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-white px-4 py-2 text-[13px] font-bold text-ink shadow transition hover:bg-white/90 active:scale-95 disabled:opacity-80"
              >
                {notified
                  ? <><Check className="h-4 w-4" aria-hidden /> You’re on the list</>
                  : <><Bell className="h-4 w-4" aria-hidden /> Notify me</>}
              </button>
              <a
                href="#/coming-soon"
                className="inline-flex min-h-[40px] items-center rounded-full border border-white/35 px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-white/15 active:scale-95"
              >
                See preview →
              </a>
            </div>
          </div>
        )}

        {!open && (
          <div className="flex items-center justify-between gap-2 px-4 pb-3.5">
            <span className="flex items-center gap-1.5 text-[11px] font-medium text-white/65">
              <WeraLogoMark className="h-3.5 w-3.5 text-white/80" />
              by Wersely
            </span>
            <button
              type="button"
              onClick={notify}
              disabled={notified || busy}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-[12.5px] font-bold text-ink shadow transition hover:bg-white/90 active:scale-95 disabled:opacity-80"
            >
              {notified
                ? <><Check className="h-3.5 w-3.5" aria-hidden /> On the list</>
                : <><Bell className="h-3.5 w-3.5" aria-hidden /> Notify me</>}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
