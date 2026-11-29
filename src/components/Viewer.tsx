"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Item, contentUrl, fmtDuration, fmtSize, isImage, isVideo, thumbUrl, viewUrl } from "@/lib/client";
import { Icon } from "./Icon";
import { ActionSheet, Group, Row, Sep, Sheet } from "./Sheet";

type Zoom = { s: number; x: number; y: number };
type Gesture = {
  mode: "pinch" | "pan" | "swipe";
  z0: Zoom; d0: number; m0: { x: number; y: number };
  x0: number; y0: number; t0: number; moved: boolean; axis: "x" | "y" | null;
};
const MAX_ZOOM = 6;
const MIN_ZOOM = 0.7;

export function Viewer({ items, total, onNearEnd, index, setIndex, onClose, onDelete }: {
  items: Item[];
  /** Total number of items in this view, including pages not loaded yet. */
  total: number;
  /** Called when the user gets close to the last loaded item. */
  onNearEnd: () => void;
  index: number;
  setIndex: (i: number) => void;
  onClose: () => void;
  onDelete: (item: Item) => Promise<void>;
}) {
  const item = items[index];
  const video = isVideo(item.mime);
  const [chrome, setChrome] = useState(true);
  const [info, setInfo] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [zoom, setZoom] = useState<Zoom>({ s: 1, x: 0, y: 0 });
  const [drag, setDrag] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const [loaded, setLoaded] = useState(false);
  const [touching, setTouching] = useState(false);
  const [hiRes, setHiRes] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number }>({ t: 0, x: 0, y: 0 });
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoomRef = useRef(zoom);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);

  const go = useCallback((i: number) => {
    if (i < 0 || i >= items.length) return;
    setZoom({ s: 1, x: 0, y: 0 });
    setLoaded(false);
    setHiRes(false);
    setIndex(i);
  }, [items.length, setIndex]);

  // Fetch the next page before the user swipes past the last loaded item.
  useEffect(() => {
    if (index >= items.length - 6) onNearEnd();
  }, [index, items.length, onNearEnd]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (info || confirm) return;
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && zoomRef.current.s <= 1.01) go(index - 1);
      if (e.key === "ArrowRight" && zoomRef.current.s <= 1.01) go(index + 1);
    };
    window.addEventListener("keydown", k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }, [index, go, onClose, info, confirm]);

  // ---- zoom & gestures (pointer events: touch, mouse, pen)
  const zoomable = !video && (isImage(item.mime) || item.needsPreview);
  const zoomed = zoom.s > 1.01;
  // Full-resolution original for deep zoom, when it's a reasonable size and browsers can show it.
  const canHiRes = item.needsPreview && item.size <= 40 * 1024 * 1024 && !/hei[cf]/i.test(item.mime + item.name);

  /** Center of the stage in client coordinates. */
  const center = () => {
    const r = stageRef.current!.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
  };

  /** Keep the zoomed photo covering the screen (no empty gaps when panning). */
  const clamp = useCallback((z: Zoom): Zoom => {
    const img = imgRef.current, st = stageRef.current;
    if (!img || !st || z.s <= 1) return { s: Math.max(1, z.s), x: 0, y: 0 };
    const mx = Math.max(0, (img.offsetWidth * z.s - st.clientWidth) / 2);
    const my = Math.max(0, (img.offsetHeight * z.s - st.clientHeight) / 2);
    return { s: z.s, x: Math.min(mx, Math.max(-mx, z.x)), y: Math.min(my, Math.max(-my, z.y)) };
  }, []);

  /** Zoom to scale `ns` keeping the point under (fx, fy) (relative to stage center) fixed. */
  const zoomAt = useCallback((z: Zoom, ns: number, fx: number, fy: number): Zoom => {
    const s2 = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, ns));
    return { s: s2, x: fx - (s2 / z.s) * (fx - z.x), y: fy - (s2 / z.s) * (fy - z.y) };
  }, []);

  /** After a zoom gesture settles, load the full-resolution original if zoomed in deep. */
  const settleHiRes = useCallback(() => {
    setTimeout(() => { if (zoomRef.current.s >= 2 && canHiRes) setHiRes(true); }, 50);
  }, [canHiRes]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // Let buttons inside the stage (desktop prev/next arrows) receive their own clicks.
    if ((e.target as HTMLElement).closest("button, a")) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!video) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setTouching(true);
    const pts = [...pointers.current.values()];
    const z = zoomRef.current;
    if (pts.length === 2 && zoomable) {
      const { cx, cy } = center();
      gesture.current = {
        mode: "pinch", z0: z, d0: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        m0: { x: (pts[0].x + pts[1].x) / 2 - cx, y: (pts[0].y + pts[1].y) / 2 - cy }, x0: 0, y0: 0, t0: e.timeStamp, moved: true, axis: null,
      };
      setDrag({ dx: 0, dy: 0 });
    } else if (pts.length === 1) {
      gesture.current = { mode: z.s > 1.01 ? "pan" : "swipe", z0: z, d0: 0, m0: { x: 0, y: 0 }, x0: e.clientX, y0: e.clientY, t0: e.timeStamp, moved: false, axis: null };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    if (g.mode === "pinch" && pts.length >= 2) {
      const { cx, cy } = center();
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const m = { x: (pts[0].x + pts[1].x) / 2 - cx, y: (pts[0].y + pts[1].y) / 2 - cy };
      // scale around the starting midpoint, then follow the fingers as they move
      const z = zoomAt(g.z0, g.z0.s * (d / g.d0), g.m0.x, g.m0.y);
      setZoom({ s: z.s, x: z.x + (m.x - g.m0.x), y: z.y + (m.y - g.m0.y) });
      return;
    }
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (Math.hypot(dx, dy) > 8) g.moved = true;
    if (g.mode === "pan") { setZoom({ ...g.z0, x: g.z0.x + dx, y: g.z0.y + dy }); return; }
    if (g.mode === "swipe" && e.pointerType !== "mouse") {
      if (!g.axis && g.moved) g.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (g.axis === "x") setDrag({ dx, dy: 0 });
      if (g.axis === "y" && dy > 0) setDrag({ dx: 0, dy });
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const g = gesture.current;
    const remaining = [...pointers.current.values()];
    if (g?.mode === "pinch") {
      if (remaining.length === 1) {
        // one finger left: continue as a pan from here
        gesture.current = { mode: "pan", z0: zoomRef.current, d0: 0, m0: { x: 0, y: 0 }, x0: remaining[0].x, y0: remaining[0].y, t0: e.timeStamp, moved: true, axis: null };
        return;
      }
      gesture.current = null;
      setTouching(false);
      setZoom((z) => clamp(z.s < 1 ? { s: 1, x: 0, y: 0 } : z));
      settleHiRes();
      return;
    }
    if (remaining.length) return;
    gesture.current = null;
    setTouching(false);
    if (!g) return;

    if (g.mode === "pan") { setZoom((z) => clamp(z)); settleHiRes(); }
    if (g.mode === "swipe" && g.axis) {
      const w = window.innerWidth;
      if (g.axis === "x" && Math.abs(drag.dx) > w * 0.18) go(index + (drag.dx < 0 ? 1 : -1));
      if (g.axis === "y" && drag.dy > 110) onClose();
      setDrag({ dx: 0, dy: 0 });
      return;
    }
    if (!g.moved && e.timeStamp - g.t0 < 350) handleTap(e.clientX, e.clientY, e.timeStamp);
  };

  const handleTap = (x: number, y: number, now: number) => {
    if (video) return;
    const last = lastTap.current;
    if (now - last.t < 300 && Math.hypot(x - last.x, y - last.y) < 40) {
      if (tapTimer.current) clearTimeout(tapTimer.current);
      lastTap.current = { t: 0, x: 0, y: 0 };
      if (!zoomable) return;
      const { cx, cy } = center();
      setZoom((z) => (z.s > 1.01 ? { s: 1, x: 0, y: 0 } : clamp(zoomAt(z, 2.5, x - cx, y - cy))));
      settleHiRes();
      return;
    }
    lastTap.current = { t: now, x, y };
    tapTimer.current = setTimeout(() => setChrome((c) => !c), 300);
  };

  // Mouse wheel / trackpad pinch (ctrl+wheel) zooms toward the cursor.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !zoomable) return;
    let settle: ReturnType<typeof setTimeout> | null = null;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const fx = e.clientX - r.left - r.width / 2, fy = e.clientY - r.top - r.height / 2;
      const k = e.ctrlKey ? 0.012 : 0.0025;
      setTouching(true);
      setZoom((z) => zoomAt(z, z.s * Math.exp(-e.deltaY * k), fx, fy));
      if (settle) clearTimeout(settle);
      settle = setTimeout(() => { setTouching(false); setZoom((z) => clamp(z)); settleHiRes(); }, 160);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => { el.removeEventListener("wheel", onWheel); if (settle) clearTimeout(settle); };
  }, [zoomable, zoomAt, clamp, settleHiRes]);

  // Keyboard zoom on desktop: + / - / 0
  useEffect(() => {
    if (!zoomable) return;
    const k = (e: KeyboardEvent) => {
      if (info || confirm) return;
      if (e.key === "+" || e.key === "=") { setZoom((z) => clamp(zoomAt(z, z.s * 1.5, 0, 0))); settleHiRes(); }
      if (e.key === "-") setZoom((z) => clamp(zoomAt(z, z.s / 1.5, 0, 0)));
      if (e.key === "0") setZoom({ s: 1, x: 0, y: 0 });
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [zoomable, zoomAt, clamp, info, confirm, settleHiRes]);

  const date = new Date(item.createdAt);
  const immersive = !chrome && !video;
  const dragProgress = Math.min(1, drag.dy / 400);

  return (
    <div className="anim-fade fixed inset-0 z-40 flex flex-col overflow-hidden transition-colors duration-300"
      style={{ background: immersive || video ? "#000" : "var(--bg)", opacity: 1 - dragProgress * 0.6 }}>
      {/* navigation bar */}
      <header className={`material hairline-b pt-safe absolute inset-x-0 top-0 z-10 transition-opacity duration-300 ${chrome ? "opacity-100" : "pointer-events-none opacity-0"} ${video ? "dark" : ""}`}
        style={video ? { background: "rgba(20,20,22,.7)", color: "#fff" } : undefined}>
        <div className="relative flex h-11 items-center px-2">
          <button onClick={onClose} className="press flex h-11 items-center gap-0.5 pr-2 text-tint" aria-label="Back">
            <Icon name="chevronLeft" size={26} strokeWidth={2.2} />
            <span className="t-body hidden sm:inline">Library</span>
          </button>
          <div className="pointer-events-none absolute inset-x-24 text-center">
            <p className="t-subhead truncate font-semibold leading-tight">
              {date.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}
            </p>
            <p className={`t-caption-2 ${video ? "text-white/60" : "text-label-2"}`}>
              {date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
            </p>
          </div>
          <span className={`t-footnote ml-auto pr-3 ${video ? "text-white/60" : "text-label-2"}`}>{(index + 1).toLocaleString()} / {Math.max(total, items.length).toLocaleString()}</span>
        </div>
      </header>

      {/* media */}
      <div ref={stageRef} className={`relative flex flex-1 select-none items-center justify-center overflow-hidden ${video ? "" : "touch-none"} ${zoomed ? "cursor-grab active:cursor-grabbing" : zoomable ? "cursor-zoom-in" : ""}`}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        style={{
          transform: `translate(${drag.dx}px, ${drag.dy}px) scale(${1 - dragProgress * 0.25})`,
          transition: touching ? "none" : "transform .35s var(--ease-ios)",
        }}>
        {video ? (
          <video key={item.id} src={contentUrl(item.id)} controls autoPlay playsInline preload="metadata"
            poster={item.hasThumb ? thumbUrl(item.id) : undefined}
            className="anim-fade max-h-full max-w-full" style={{ maxHeight: "calc(100dvh - 140px)" }} />
        ) : isImage(item.mime) || item.needsPreview ? (
          <div key={item.id} className="relative flex size-full items-center justify-center"
            style={{ transform: `translate3d(${zoom.x}px, ${zoom.y}px, 0) scale(${zoom.s})`, transition: touching ? "none" : "transform .35s var(--ease-ios)", willChange: "transform" }}>
            {item.hasThumb && !loaded && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumbUrl(item.id)} alt="" aria-hidden className="absolute max-h-full max-w-full object-contain" />
            )}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img ref={imgRef} src={viewUrl(item)} alt={item.name} draggable={false} onLoad={() => setLoaded(true)}
              className={`relative max-h-full max-w-full object-contain transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0"}`} />
            {hiRes && (
              // Full-resolution original fades in over the preview when zooming deep.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={contentUrl(item.id)} alt="" aria-hidden draggable={false}
                onLoad={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = "1"; }}
                className="pointer-events-none absolute max-h-full max-w-full object-contain opacity-0 transition-opacity duration-300" />
            )}
            {!loaded && <span className="absolute size-6 animate-spin rounded-full border-2 border-label-3 border-t-label-2" />}
          </div>
        ) : (
          <div className="text-center text-label-2">
            <Icon name="photo" size={48} className="mx-auto mb-3 text-label-3" />
            <p className="t-subhead">No preview available</p>
          </div>
        )}

        {/* desktop paging */}
        {index > 0 && (
          <button onClick={(e) => { e.stopPropagation(); go(index - 1); }} aria-label="Previous"
            className={`material shadow-float press absolute left-5 top-1/2 hidden size-11 -translate-y-1/2 place-items-center rounded-full transition-opacity lg:grid ${chrome ? "opacity-100" : "opacity-0"}`}>
            <Icon name="chevronLeft" size={22} strokeWidth={2.2} />
          </button>
        )}
        {index < items.length - 1 && (
          <button onClick={(e) => { e.stopPropagation(); go(index + 1); }} aria-label="Next"
            className={`material shadow-float press absolute right-5 top-1/2 hidden size-11 -translate-y-1/2 place-items-center rounded-full transition-opacity lg:grid ${chrome ? "opacity-100" : "opacity-0"}`}>
            <Icon name="chevronRight" size={22} strokeWidth={2.2} />
          </button>
        )}
      </div>

      {/* toolbar */}
      <footer className={`material hairline-t pb-safe absolute inset-x-0 bottom-0 z-10 transition-opacity duration-300 ${chrome ? "opacity-100" : "pointer-events-none opacity-0"}`}
        style={video ? { background: "rgba(20,20,22,.7)" } : undefined}>
        <div className="mx-auto flex h-[49px] max-w-xl items-center justify-between px-4">
          <a href={contentUrl(item.id, true)} download className="press grid size-11 place-items-center text-tint" aria-label="Download">
            <Icon name="download" size={25} />
          </a>
          <button onClick={() => setInfo(true)} className="press grid size-11 place-items-center text-tint" aria-label="Info">
            <Icon name="info" size={25} />
          </button>
          <button onClick={() => setConfirm(true)} className="press grid size-11 place-items-center text-tint" aria-label="Delete">
            <Icon name="trash" size={25} />
          </button>
        </div>
      </footer>

      {info && (
        <Sheet title="Info" onClose={() => setInfo(false)}>
          <p className="t-headline mb-1 break-all px-1">{item.name}</p>
          <p className="t-footnote mb-5 px-1 text-label-2">
            {date.toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" })}
          </p>
          <Group>
            <Row label="Size" value={fmtSize(item.size)} />
            <Sep />
            <Row label="Type" value={item.mime.split("/")[1]?.toUpperCase() || item.mime} />
            {item.duration ? <><Sep /><Row label="Length" value={fmtDuration(item.duration)} /></> : null}
            <Sep />
            <Row label="Stored in" value={item.parts > 1 ? `${item.parts} parts` : "1 part"} />
          </Group>
          <Group footer={item.backedUp ? "A second copy is kept in your backup channel." : "This item has no backup copy yet."}>
            <Row label="Backup" value={
              <span className={`inline-flex items-center gap-1.5 ${item.backedUp ? "text-green" : "text-orange"}`}>
                <Icon name={item.backedUp ? "check" : "exclamation"} size={16} strokeWidth={2.4} />
                {item.backedUp ? "Protected" : "Missing"}
              </span>
            } />
          </Group>
        </Sheet>
      )}

      {confirm && (
        <ActionSheet
          message={`This ${video ? "video" : "photo"} will be deleted from Vault and from both Telegram channels. This can’t be undone.`}
          actions={[{
            label: `Delete ${video ? "Video" : "Photo"}`, destructive: true,
            onClick: async () => { await onDelete(item); setConfirm(false); },
          }]}
          onClose={() => setConfirm(false)} />
      )}
    </div>
  );
}
