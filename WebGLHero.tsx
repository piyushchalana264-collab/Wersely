import { useEffect, useRef } from 'react';

/**
 * Real WebGL fragment-shader backdrop: domain-warped flowing "ink"
 * contours in Wersely ink / violet / gold, gently attracted to the pointer.
 * - Pauses when off-screen or tab hidden (IntersectionObserver + visibility)
 * - prefers-reduced-motion: renders a single static frame, no animation
 * - No WebGL: silently leaves the CSS fallback gradient visible
 */
const VERT = `
attribute vec2 p;
void main(){ gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAG = `
precision highp float;
uniform vec2  uRes;
uniform float uTime;
uniform vec2  uMouse;   // 0..1, y up
uniform float uMotion;  // 0 = static frame
uniform float uOctaves; // fewer on phones
uniform vec3  uAccent;  // follows Corporate/Gen Z vibe

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), u.x),
             mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), u.x), u.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  for(int i = 0; i < 5; i++){
    if(float(i) >= uOctaves) break;
    v += a * noise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    a *= 0.5;
  }
  return v;
}

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = uv;
  p.x *= uRes.x / uRes.y;
  float t = uTime * 0.045 * uMotion + 3.7;

  // pointer bends the flow field
  vec2 m = uMouse; m.x *= uRes.x / uRes.y;
  float md = distance(p, m);
  float pull = exp(-md * md * 2.4) * 0.55;

  // domain warp: ink suspended in water
  vec2 q = vec2(fbm(p * 1.35 + vec2(0.0, t)),
                fbm(p * 1.35 + vec2(5.2, -t * 0.8)));
  vec2 r = vec2(fbm(p * 1.35 + 2.6 * q + vec2(1.7, 9.2) + t * 0.6 + pull),
                fbm(p * 1.35 + 2.6 * q + vec2(8.3, 2.8) - t * 0.5));
  float f = fbm(p * 1.35 + 2.8 * r);

  vec3 ink    = vec3(0.043, 0.051, 0.071);   // #0B0D12
  vec3 deep   = vec3(0.075, 0.063, 0.149);   // ink-violet shadow
  vec3 violet = uAccent;
  vec3 gold   = vec3(0.788, 0.635, 0.153);   // #C9A227
  vec3 paper  = vec3(0.980, 0.973, 0.941);

  vec3 col = mix(ink, deep, smoothstep(0.15, 0.75, f));
  col = mix(col, violet, smoothstep(0.52, 0.92, f) * 0.55);
  col = mix(col, gold,   smoothstep(0.78, 1.05, f + pull * 0.35) * 0.38);

  // fine topographic contour lines, like ink settling on paper
  float contour = abs(fract(f * 14.0) - 0.5);
  float line = smoothstep(0.46, 0.5, contour);
  col += paper * line * 0.045;

  // soft light following the pointer
  col += violet * exp(-md * md * 3.0) * 0.16;
  col += gold   * exp(-md * md * 9.0) * 0.10;

  // vignette keeps edges quiet so type stays readable
  float vig = smoothstep(1.25, 0.35, distance(uv, vec2(0.5, 0.45)));
  col *= mix(0.72, 1.0, vig);

  // film grain
  col += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) * 0.028;

  gl_FragColor = vec4(col, 1.0);
}
`;

export default function WebGLHero({ className = '' }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
    if (!gl) return; // CSS fallback stays visible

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
    const uMotion = gl.getUniformLocation(prog, 'uMotion');
    const uOctaves = gl.getUniformLocation(prog, 'uOctaves');
    const uAccent = gl.getUniformLocation(prog, 'uAccent');
    // Reduced quality on phones/tablets keeps 60fps scrolling everywhere:
    // lower DPR cap, fewer shader octaves, 30fps shader cap.
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const smallScreen = Math.min(window.innerWidth, window.innerHeight) < 820;
    const lowPower = coarse || smallScreen;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mouse = { x: 0.72, y: 0.62 };
    const target = { ...mouse };
    let raf = 0;
    let running = false;
    let visible = true;
    const start = performance.now();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, lowPower ? 1 : 1.5);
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
      mouse.x += (target.x - mouse.x) * 0.045;
      mouse.y += (target.y - mouse.y) * 0.045;
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (now - start) / 1000);
      gl.uniform2f(uMouse, mouse.x, mouse.y);
      gl.uniform1f(uMotion, reduced ? 0 : 1);
      gl.uniform1f(uOctaves, lowPower ? 3 : 5);
      const genz = document.documentElement.dataset.vibe === 'genz';
      if (genz) gl.uniform3f(uAccent, 0.486, 0.227, 0.929); // violet
      else gl.uniform3f(uAccent, 0.757, 0.373, 0.235); // warm clay
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    let lastFrame = 0;
    const loop = (now: number) => {
      // Cap shader at ~30fps on phones — the flow is slow, scroll stays 60fps.
      if (!lowPower || now - lastFrame >= 33) {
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
    const pause = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    const onPointer = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      target.x = (e.clientX - rect.left) / rect.width;
      target.y = 1 - (e.clientY - rect.top) / rect.height;
    };
    const onVis = () => (document.hidden ? pause() : play());
    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        if (visible) play();
        else pause();
      },
      { threshold: 0.02 },
    );

    canvas.parentElement?.addEventListener('pointermove', onPointer, { passive: true });
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', resize);
    io.observe(canvas);

    resize();
    if (reduced) draw(performance.now()); // one static frame
    else play();

    return () => {
      pause();
      io.disconnect();
      canvas.parentElement?.removeEventListener('pointermove', onPointer);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('resize', resize);
      window.removeEventListener('orientationchange', resize);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, []);

  // Decorative only — must never swallow clicks meant for hero content.
  return <canvas ref={canvasRef} aria-hidden="true" className={`pointer-events-none select-none ${className}`} />;
}
