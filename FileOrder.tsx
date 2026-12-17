import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, GripVertical, Plus, X } from 'lucide-react';

/**
 * Drag-to-reorder file cards (pointer events: mouse + touch).
 * The order shown here is the order files are appended to FormData,
 * so the merged / converted output follows exactly what the user arranged.
 * Keyboard fallback: focus a card and use ← / → (Home/End jump), or the
 * move-earlier / move-later buttons.
 */

function fmtSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(2)} MB`;
}

const moved = <T,>(arr: T[], from: number, to: number): T[] => {
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
};

interface DragState {
  from: number;
  to: number;
  dx: number;
  dy: number;
  active: boolean; // passed the movement threshold
}

export default function FileOrder({
  files,
  onChange,
  onAddMore,
  kind,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  onAddMore: () => void;
  kind: 'pdf' | 'image';
}) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  const startRef = useRef<{ x: number; y: number; centers: { x: number; y: number }[] } | null>(null);

  // Image thumbnails (revoked on change/unmount)
  useEffect(() => {
    if (kind !== 'image') return;
    const urls: Record<string, string> = {};
    files.forEach((f, i) => {
      urls[`${i}-${f.name}-${f.size}`] = URL.createObjectURL(f);
    });
    setThumbs(urls);
    return () => Object.values(urls).forEach((u) => URL.revokeObjectURL(u));
  }, [files, kind]);

  const preview = drag?.active ? moved(files, drag.from, drag.to) : files;
  const previewPos = (originalIndex: number) =>
    drag?.active ? preview.indexOf(files[originalIndex]) : originalIndex;

  const onPointerDown = (e: React.PointerEvent, index: number) => {
    if ((e.target as HTMLElement).closest('button')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const centers = itemRefs.current.map((el) => {
      const r = el?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 };
    });
    startRef.current = { x: e.clientX, y: e.clientY, centers };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ from: index, to: index, dx: 0, dy: 0, active: false });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag || !startRef.current) return;
    const dx = e.clientX - startRef.current.x;
    const dy = e.clientY - startRef.current.y;
    const active = drag.active || Math.hypot(dx, dy) > 6;
    let to = drag.to;
    if (active) {
      // nearest card centre to the pointer = insertion slot
      let best = Infinity;
      startRef.current.centers.forEach((c, i) => {
        const d = (c.x - e.clientX) ** 2 + (c.y - e.clientY) ** 2;
        if (d < best) { best = d; to = i; }
      });
    }
    setDrag({ ...drag, dx, dy, to, active });
  };

  const onPointerUp = () => {
    if (drag?.active && drag.to !== drag.from) onChange(moved(files, drag.from, drag.to));
    setDrag(null);
    startRef.current = null;
  };

  const moveBy = (index: number, delta: number) => {
    const to = Math.min(files.length - 1, Math.max(0, index + delta));
    if (to !== index) onChange(moved(files, index, to));
  };

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); moveBy(index, -1); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); moveBy(index, 1); }
    else if (e.key === 'Home') { e.preventDefault(); onChange(moved(files, index, 0)); }
    else if (e.key === 'End') { e.preventDefault(); onChange(moved(files, index, files.length - 1)); }
  };

  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">
          {kind === 'pdf' ? 'Merge order' : 'Page order'}
          <span className="ml-2 font-normal text-ink/50">
            Drag cards to reorder — <strong className="text-ink">1 {kind === 'pdf' ? 'merges' : 'becomes page 1'} first</strong>
          </span>
        </p>
        <button
          type="button"
          onClick={onAddMore}
          className="inline-flex items-center gap-1.5 rounded-full border border-ink/10 bg-white px-3.5 py-1.5 text-sm font-semibold shadow-card transition hover:border-accent/50 hover:text-accent"
        >
          <Plus className="h-4 w-4" /> Add more
        </button>
      </div>

      <ol
        aria-label={kind === 'pdf' ? 'Files in merge order. Drag to reorder.' : 'Images in page order. Drag to reorder.'}
        className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3"
      >
        {files.map((f, i) => {
          const isDragged = drag?.active && drag.from === i;
          const isTarget = drag?.active && drag.to === i && drag.from !== i;
          const pos = previewPos(i);
          const thumb = thumbs[`${i}-${f.name}-${f.size}`];
          return (
            <li
              key={`${f.name}-${f.size}-${f.lastModified}-${i}`}
              ref={(el) => { itemRefs.current[i] = el; }}
              tabIndex={0}
              role="listitem"
              aria-label={`${f.name}, position ${pos + 1} of ${files.length}. Use arrow keys to reorder.`}
              onKeyDown={(e) => onKeyDown(e, i)}
              onPointerDown={(e) => onPointerDown(e, i)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              style={
                isDragged
                  ? { transform: `translate(${drag.dx}px, ${drag.dy}px) rotate(-1.2deg) scale(1.03)`, zIndex: 30 }
                  : undefined
              }
              className={[
                'group relative touch-none select-none rounded-2xl border bg-white p-3 outline-none transition-shadow duration-150',
                'focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2',
                isDragged
                  ? 'cursor-grabbing border-accent shadow-[0_24px_48px_-16px_rgba(11,13,18,0.35)]'
                  : 'cursor-grab border-ink/10 shadow-card hover:border-accent/40 hover:shadow-lift',
                isTarget ? 'border-dashed border-accent bg-accent-soft/50 ring-2 ring-accent/30' : '',
              ].join(' ')}
            >
              {/* live order badge */}
              <span
                aria-hidden
                className={`absolute -left-2 -top-2 z-10 grid h-7 min-w-7 place-items-center rounded-full px-1.5 text-[13px] font-bold tabular-nums shadow-card transition-colors ${
                  pos === 0 ? 'bg-gold text-ink' : 'bg-ink text-paper'
                }`}
              >
                {pos + 1}
              </span>
              {isTarget && (
                <span className="pointer-events-none absolute inset-x-3 -top-px z-10 h-[3px] rounded-full bg-accent" aria-hidden />
              )}

              {/* page visual */}
              <div className="relative mx-auto aspect-[3/4] w-full max-w-[110px] overflow-hidden rounded-md border border-ink/10 bg-paper shadow-[2px_3px_0_rgba(11,13,18,0.08)]">
                {kind === 'image' && thumb ? (
                  <img src={thumb} alt="" draggable={false} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full flex-col p-2.5" aria-hidden>
                    <span className="text-[9px] font-bold uppercase tracking-[0.14em] text-red-600">PDF</span>
                    <span className="mt-2 space-y-1.5">
                      {[92, 100, 84, 96, 64].map((w, j) => (
                        <span key={j} className="block h-1 rounded bg-ink/15" style={{ width: `${w}%` }} />
                      ))}
                    </span>
                    <span className="mt-auto font-display text-lg font-semibold text-ink/25">W</span>
                  </div>
                )}
              </div>

              <p className="mt-2.5 truncate text-center text-[13px] font-medium leading-tight" title={f.name}>
                {f.name}
              </p>
              <p className="mt-0.5 text-center text-xs tabular-nums text-ink/45">{fmtSize(f.size)}</p>

              <div className="mt-2 flex items-center justify-between">
                <GripVertical className="h-4 w-4 text-ink/30" aria-hidden />
                <span className="flex items-center gap-0.5">
                  <button
                    type="button"
                    aria-label={`Move ${f.name} earlier`}
                    disabled={i === 0}
                    onClick={() => moveBy(i, -1)}
                    className="grid min-h-[44px] min-w-[44px] place-items-center rounded-md text-ink/45 transition hover:bg-ink/5 hover:text-ink disabled:opacity-25"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${f.name} later`}
                    disabled={i === files.length - 1}
                    onClick={() => moveBy(i, 1)}
                    className="grid min-h-[44px] min-w-[44px] place-items-center rounded-md text-ink/45 transition hover:bg-ink/5 hover:text-ink disabled:opacity-25"
                  >
                    <ArrowRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${f.name}`}
                    onClick={() => onChange(files.filter((_, j) => j !== i))}
                    className="rounded-md p-1 text-ink/45 transition hover:bg-red-50 hover:text-red-600"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </span>
              </div>
            </li>
          );
        })}
      </ol>

      {files.length > 1 && (
        <p className="mt-3 truncate text-xs text-ink/50" aria-live="polite">
          Order: {preview.map((f, i) => `${i + 1}. ${f.name}`).join('  →  ')}
        </p>
      )}
    </div>
  );
}
