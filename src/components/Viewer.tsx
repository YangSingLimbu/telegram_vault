"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Item, contentUrl, fmtDuration, fmtSize, isImage, isVideo, thumbUrl, viewUrl } from "@/lib/client";
import { Icon } from "./Icon";
import { ActionSheet, Group, Row, Sep, Sheet } from "./Sheet";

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
  const [zoom, setZoom] = useState<{ s: number; x: number; y: number }>({ s: 1, x: 0, y: 0 });
  const [drag, setDrag] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const [loaded, setLoaded] = useState(false);
  const [touching, setTouching] = useState(false);
  const touch = useRef<{ x: number; y: number; zx: number; zy: number; axis: "x" | "y" | null } | null>(null);
  const lastTap = useRef(0);
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const go = useCallback((i: number) => {
    if (i < 0 || i >= items.length) return;
    setZoom({ s: 1, x: 0, y: 0 });
    setLoaded(false);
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
      if (e.key === "ArrowLeft") go(index - 1);
      if (e.key === "ArrowRight") go(index + 1);
    };
    window.addEventListener("keydown", k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }, [index, go, onClose, info, confirm]);

  // ---- gestures
  const zoomed = zoom.s > 1;
  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) { touch.current = null; return; }
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, zx: zoom.x, zy: zoom.y, axis: null };
    setTouching(true);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const t = touch.current;
    if (!t || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - t.x, dy = e.touches[0].clientY - t.y;
    if (zoomed) { setZoom((z) => ({ ...z, x: t.zx + dx, y: t.zy + dy })); return; }
    if (!t.axis && Math.hypot(dx, dy) > 8) t.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    if (t.axis === "x") setDrag({ dx, dy: 0 });
    if (t.axis === "y" && dy > 0) setDrag({ dx: 0, dy });
  };
  const onTouchEnd = () => {
    const t = touch.current;
    touch.current = null;
    setTouching(false);
    if (!t || zoomed) return;
    const w = window.innerWidth;
    if (t.axis === "x" && Math.abs(drag.dx) > w * 0.18) go(index + (drag.dx < 0 ? 1 : -1));
    if (t.axis === "y" && drag.dy > 110) onClose();
    setDrag({ dx: 0, dy: 0 });
  };

  const onTap = (e: React.MouseEvent) => {
    if (video) return;
    const now = Date.now();
    if (now - lastTap.current < 280) {
      if (tapTimer.current) clearTimeout(tapTimer.current);
      lastTap.current = 0;
      if (!isImage(item.mime) && !item.needsPreview) return;
      if (zoomed) setZoom({ s: 1, x: 0, y: 0 });
      else {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const cx = e.clientX - r.left - r.width / 2, cy = e.clientY - r.top - r.height / 2;
        setZoom({ s: 2.5, x: -cx * 1.5, y: -cy * 1.5 });
      }
      return;
    }
    lastTap.current = now;
    tapTimer.current = setTimeout(() => setChrome((c) => !c), 280);
  };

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
      <div className="relative flex flex-1 touch-none select-none items-center justify-center"
        onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onClick={onTap}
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
            style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`, transition: touching ? "none" : "transform .35s var(--ease-ios)" }}>
            {item.hasThumb && !loaded && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumbUrl(item.id)} alt="" aria-hidden className="absolute max-h-full max-w-full object-contain" />
            )}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={viewUrl(item)} alt={item.name} draggable={false} onLoad={() => setLoaded(true)}
              className={`relative max-h-full max-w-full object-contain transition-opacity duration-300 ${loaded ? "opacity-100" : "opacity-0"}`} />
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
