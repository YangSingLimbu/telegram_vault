"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Item, Me, Task, api, contentUrl, dayLabel, fmtDuration, fmtSize, haptic, isImage, isVideo,
  makeThumb, sendFile, thumbUrl, viewUrl,
} from "@/lib/client";
import { Icon, IconName } from "./Icon";
import { Segmented } from "./Segmented";
import { ActionSheet, Group, Hud, Row, Sep, Sheet } from "./Sheet";
import { Viewer } from "./Viewer";

type Filter = "all" | "photos" | "videos";
type Summary = { photos: number; videos: number; photoBytes: number; videoBytes: number; unprotected: number };
type Page = { items: Item[]; nextCursor: number | null; summary?: Summary };
const PAGE = 120;

function summaryLabel(p: number, v: number) {
  const parts = [];
  if (p) parts.push(`${p.toLocaleString()} ${p === 1 ? "Photo" : "Photos"}`);
  if (v) parts.push(`${v.toLocaleString()} ${v === 1 ? "Video" : "Videos"}`);
  return parts.join(", ");
}

export function Library({ onSignedOut }: { onSignedOut: () => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [filter, setFilterState] = useState<Filter>("all");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const reqId = useRef(0);
  const [viewer, setViewer] = useState<number | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [account, setAccount] = useState(false);
  const [uploadsOpen, setUploadsOpen] = useState(false);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [hud, setHud] = useState<{ text: string; icon?: IconName } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const titleRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const queue = useRef<{ key: string; file: File }[]>([]);
  const active = useRef(0);
  const hudTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback((text: string, icon?: IconName) => {
    setHud({ text, icon });
    if (hudTimer.current) clearTimeout(hudTimer.current);
    hudTimer.current = setTimeout(() => setHud(null), 2000);
  }, []);

  const handleError = useCallback((e: unknown) => {
    if ((e as { status?: number }).status === 401) onSignedOut();
    else flash((e as Error).message, "exclamation");
  }, [flash, onSignedOut]);

  // ---------------------------------------------------------------- paging
  const fetchPage = useCallback((f: Filter, after: number | null) =>
    api<Page>(`/api/files?filter=${f}&limit=${PAGE}${after ? `&cursor=${after}` : ""}`), []);

  /** First page for a filter (also used to pick up new uploads without losing scrolled pages). */
  const refresh = useCallback((f: Filter, reset: boolean) => {
    const id = ++reqId.current;
    if (reset) { setItems(null); setCursor(null); }
    fetchPage(f, null).then((d) => {
      if (id !== reqId.current) return;
      if (d.summary) setSummary(d.summary);
      setItems((prev) => {
        if (reset || !prev?.length) { setCursor(d.nextCursor); return d.items; }
        const oldest = d.items.length ? d.items[d.items.length - 1].id : Infinity;
        const older = prev.filter((x) => x.id < oldest);
        if (!older.length) setCursor(d.nextCursor);
        return [...d.items, ...older];
      });
    }).catch((e) => { if (id === reqId.current) handleError(e); });
  }, [fetchPage, handleError]);

  const loadMore = useCallback(() => {
    if (loadingMore || cursor == null) return;
    const id = reqId.current;
    setLoadingMore(true);
    fetchPage(filter, cursor).then((d) => {
      if (id !== reqId.current) return;
      setItems((prev) => {
        const seen = new Set((prev || []).map((x) => x.id));
        return [...(prev || []), ...d.items.filter((x) => !seen.has(x.id))];
      });
      setCursor(d.nextCursor);
    }).catch(handleError).finally(() => setLoadingMore(false));
  }, [cursor, fetchPage, filter, handleError, loadingMore]);

  const reload = useCallback(() => refresh(filter, false), [refresh, filter]);
  const setFilter = (f: Filter) => { setFilterState(f); setViewer(null); refresh(f, true); };

  useEffect(() => {
    const id = ++reqId.current;
    api<Page>(`/api/files?filter=all&limit=${PAGE}`)
      .then((d) => { if (id === reqId.current) { setItems(d.items); setCursor(d.nextCursor); if (d.summary) setSummary(d.summary); } })
      .catch((e) => { if (id === reqId.current) handleError(e); });
  }, [handleError]);

  // Infinite scroll: load the next page well before the user reaches the bottom.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || cursor == null) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) loadMore(); }, { rootMargin: "1500px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [cursor, loadMore]);

  // Large title collapses into the navigation bar on scroll.
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setCollapsed(!e.isIntersecting), { rootMargin: "-44px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const shown = useMemo(() => items || [], [items]);
  const filterTotal = summary ? (filter === "photos" ? summary.photos : filter === "videos" ? summary.videos : summary.photos + summary.videos) : shown.length;

  const groups = useMemo(() => {
    const out: { label: string; entries: { item: Item; index: number }[] }[] = [];
    shown.forEach((item, index) => {
      const label = dayLabel(item.createdAt);
      if (!out.length || out[out.length - 1].label !== label) out.push({ label, entries: [] });
      out[out.length - 1].entries.push({ item, index });
    });
    return out;
  }, [shown]);

  // ---------------------------------------------------------------- uploads (2 at a time)
  const patch = (key: string, p: Partial<Task>) => setTasks((ts) => ts.map((t) => (t.key === key ? { ...t, ...p } : t)));

  const runOne = useCallback(async (key: string, file: File) => {
    const thumbP = makeThumb(file);
    try {
      patch(key, { stage: "sending", progress: 0 });
      const { jobId } = await sendFile(file, (f) => patch(key, { progress: f }));
      patch(key, { stage: "telegram", progress: 0 });
      for (;;) {
        await new Promise((r) => setTimeout(r, 900));
        const j = await api<{ status: string; sent: number; size: number; fileId?: number; error?: string }>(`/api/jobs/${jobId}`);
        if (j.status === "error") throw new Error(j.error || "Couldn’t save to Telegram");
        patch(key, { progress: j.size ? j.sent / j.size : 0 });
        if (j.status === "done") {
          const { blob, duration } = await thumbP;
          if (blob && j.fileId) {
            await fetch(`/api/files/${j.fileId}/thumb`, {
              method: "POST", body: blob, headers: duration ? { "X-Duration": String(duration) } : {},
            }).catch(() => {});
          }
          break;
        }
      }
      patch(key, { stage: "done", progress: 1 });
      reload();
    } catch (e) {
      patch(key, { stage: "error", error: (e as Error).message });
    }
  }, [reload]);

  const pump = useCallback(() => {
    while (active.current < 2 && queue.current.length) {
      const { key, file } = queue.current.shift()!;
      active.current++;
      runOne(key, file).finally(() => { active.current--; pump(); });
    }
  }, [runOne]);

  const addFiles = useCallback((files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.size > 0);
    if (!list.length) return;
    const fresh: Task[] = list.map((f) => ({ key: crypto.randomUUID(), name: f.name, size: f.size, progress: 0, stage: "waiting" }));
    list.forEach((file, i) => queue.current.push({ key: fresh[i].key, file }));
    setTasks((t) => [...t.filter((x) => x.stage !== "done"), ...fresh]);
    pump();
  }, [pump]);

  const uploading = tasks.some((t) => t.stage === "waiting" || t.stage === "sending");
  useEffect(() => {
    if (!uploading) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [uploading]);

  // drag & drop (desktop)
  useEffect(() => {
    let depth = 0;
    const has = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => { if (has(e)) { depth++; setDragging(true); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const over = (e: DragEvent) => { if (has(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => { if (!has(e)) return; e.preventDefault(); depth = 0; setDragging(false); addFiles(e.dataTransfer!.files); };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [addFiles]);

  // ---------------------------------------------------------------- selection
  const toggle = (id: number) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const startSelect = (id?: number) => { haptic(); setSelecting(true); setSelected(new Set(id != null ? [id] : [])); };
  const endSelect = () => { setSelecting(false); setSelected(new Set()); };

  const deleteIds = async (ids: number[]) => {
    for (const id of ids) await api(`/api/files/${id}`, { method: "DELETE" });
    setItems((xs) => (xs || []).filter((x) => !ids.includes(x.id)));
    reload(); // refresh totals
  };

  const downloadSelected = async () => {
    const ids = [...selected];
    for (const id of ids) {
      const a = document.createElement("a");
      a.href = contentUrl(id, true);
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
      await new Promise((r) => setTimeout(r, 400));
    }
    flash(ids.length === 1 ? "Downloading" : `Downloading ${ids.length} items`, "download");
  };

  const selectedItems = (items || []).filter((i) => selected.has(i.id));
  const selectionLabel = selected.size === 0 ? "Select Items"
    : selectedItems.every((i) => isVideo(i.mime)) ? `${selected.size} ${selected.size === 1 ? "Video" : "Videos"} Selected`
    : selectedItems.every((i) => !isVideo(i.mime)) ? `${selected.size} ${selected.size === 1 ? "Photo" : "Photos"} Selected`
    : `${selected.size} Items Selected`;

  const totalSize = summary ? summary.photoBytes + summary.videoBytes : 0;
  const libraryLabel = summary ? summaryLabel(summary.photos, summary.videos) : "";

  return (
    <div className="min-h-dvh bg-bg">
      {/* navigation bar */}
      <header className={`pt-safe sticky top-0 z-30 transition-[background-color,box-shadow,backdrop-filter] duration-200 ${collapsed ? "material hairline-b" : "bg-bg"}`}>
        <div className="pl-safe pr-safe mx-auto flex h-11 max-w-[1400px] items-center gap-2 px-4 lg:px-8">
          <div className="flex w-24 items-center">
            {!selecting && (
              <button onClick={() => setAccount(true)} aria-label="Account" className="press grid size-[30px] place-items-center rounded-full bg-fill text-label-2">
                <Icon name="person" size={18} strokeWidth={2} />
              </button>
            )}
          </div>
          <p className={`t-headline flex-1 truncate text-center transition-opacity duration-200 ${collapsed ? "opacity-100" : "opacity-0"}`}>
            {selecting ? selectionLabel : "Library"}
          </p>
          <div className="flex w-24 items-center justify-end gap-2">
            {!selecting && (
              <button onClick={() => inputRef.current?.click()} aria-label="Upload"
                className="press hidden h-[30px] items-center gap-1 rounded-full bg-fill px-3 text-[15px] font-semibold text-tint lg:flex">
                <Icon name="plus" size={16} strokeWidth={2.6} /> Add
              </button>
            )}
            {summary && summary.photos + summary.videos > 0 && (
              <button onClick={() => (selecting ? endSelect() : startSelect())}
                className={`press h-[30px] rounded-full px-3 text-[15px] font-semibold ${selecting ? "bg-tint text-white" : "bg-fill text-tint"}`}>
                {selecting ? "Done" : "Select"}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="pl-safe pr-safe mx-auto max-w-[1400px] pb-[calc(env(safe-area-inset-bottom)+120px)] lg:px-8">
        {/* large title */}
        <div ref={titleRef} className="px-4 pb-2 pt-0.5 lg:px-0">
          <h1 className="t-large-title">{selecting ? selectionLabel : "Library"}</h1>
          <p className="t-subhead text-label-2">
            {!summary ? " " : libraryLabel ? `${libraryLabel} · ${fmtSize(totalSize)}` : "No items"}
          </p>
        </div>

        {items == null && <SkeletonGrid />}

        {items && !shown.length && (
          <Empty filter={filter} onUpload={() => inputRef.current?.click()} />
        )}

        {groups.map((g) => (
          <section key={g.label} className="mt-3 [contain-intrinsic-size:auto_600px] [content-visibility:auto] first-of-type:mt-1">
            <h2 className="t-headline px-4 pb-2 pt-1 lg:px-0">{g.label}</h2>
            <div className="grid grid-cols-3 gap-[2px] sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 lg:gap-1 xl:grid-cols-7">
              {g.entries.map(({ item, index }) => (
                <Tile key={item.id} item={item} selecting={selecting} selected={selected.has(item.id)}
                  onOpen={() => (selecting ? toggle(item.id) : setViewer(index))}
                  onLongPress={() => !selecting && startSelect(item.id)} />
              ))}
            </div>
          </section>
        ))}

        <div ref={sentinelRef} aria-hidden />
        {cursor != null && (
          <div className="flex justify-center py-8" aria-label="Loading more">
            <span className="size-5 animate-spin rounded-full border-2 border-label-3 border-t-label-2" />
          </div>
        )}
        {cursor == null && shown.length > 0 && summary && (
          <footer className="pb-4 pt-8 text-center">
            <p className="t-subhead font-semibold">
              {filter === "photos" ? summaryLabel(summary.photos, 0) : filter === "videos" ? summaryLabel(0, summary.videos) : libraryLabel}
            </p>
            <p className="t-footnote mt-0.5 text-label-2">
              {fmtSize(filter === "photos" ? summary.photoBytes : filter === "videos" ? summary.videoBytes : totalSize)} stored in Telegram
            </p>
          </footer>
        )}
      </main>

      {/* bottom controls */}
      {selecting ? (
        <div className="material hairline-t pb-safe fixed inset-x-0 bottom-0 z-30">
          <div className="mx-auto flex h-[49px] max-w-xl items-center justify-between px-4">
            <button disabled={!selected.size} onClick={downloadSelected} aria-label="Download selected"
              className="press grid size-11 place-items-center text-tint disabled:text-label-3">
              <Icon name="download" size={25} />
            </button>
            <span className="t-footnote font-semibold">{selected.size ? selectionLabel : "Select Items"}</span>
            <button disabled={!selected.size} onClick={() => setConfirmBulk(true)} aria-label="Delete selected"
              className="press grid size-11 place-items-center text-tint disabled:text-label-3">
              <Icon name="trash" size={25} />
            </button>
          </div>
        </div>
      ) : (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex flex-col items-center gap-2.5 px-4 pb-[calc(env(safe-area-inset-bottom)+14px)]">
          <UploadPill tasks={tasks} onOpen={() => setUploadsOpen(true)} />
          <div className="pointer-events-auto flex items-center gap-2.5">
            <div className="material-thick shadow-float rounded-full p-[3px]">
              <Segmented value={filter} onChange={(v) => { haptic(); setFilter(v); }} size="lg"
                className="w-[252px] rounded-full !bg-transparent [&>span]:rounded-full [&>button]:rounded-full"
                options={[{ value: "all", label: "All" }, { value: "photos", label: "Photos" }, { value: "videos", label: "Videos" }]} />
            </div>
            <button onClick={() => inputRef.current?.click()} aria-label="Upload"
              className="press shadow-float grid size-[46px] place-items-center rounded-full bg-tint text-white lg:hidden">
              <Icon name="plus" size={24} strokeWidth={2.4} />
            </button>
          </div>
        </div>
      )}

      <input ref={inputRef} type="file" multiple accept="image/*,video/*" className="hidden"
        onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />

      {viewer !== null && shown[viewer] && (
        <Viewer items={shown} total={filterTotal} onNearEnd={loadMore} index={viewer} setIndex={setViewer} onClose={() => setViewer(null)}
          onDelete={async (it) => {
            try {
              const remaining = shown.length - 1;
              await deleteIds([it.id]);
              flash("Deleted", "trash");
              setViewer(remaining <= 0 ? null : Math.min(viewer, remaining - 1));
            } catch (e) { handleError(e); }
          }} />
      )}

      {confirmBulk && (
        <ActionSheet
          message={`${selectionLabel.replace(" Selected", "")} will be deleted from Vault and from both Telegram channels. This can’t be undone.`}
          actions={[{
            label: selected.size === 1 ? "Delete 1 Item" : `Delete ${selected.size} Items`, destructive: true,
            onClick: async () => {
              try {
                const n = selected.size;
                await deleteIds([...selected]);
                flash(n === 1 ? "Deleted" : `Deleted ${n} items`, "trash");
                endSelect();
              } catch (e) { handleError(e); }
              setConfirmBulk(false);
            },
          }]}
          onClose={() => setConfirmBulk(false)} />
      )}

      {uploadsOpen && (
        <UploadsSheet tasks={tasks} onClose={() => setUploadsOpen(false)}
          onClear={() => setTasks((t) => t.filter((x) => x.stage !== "done" && x.stage !== "error"))} />
      )}

      {account && (
        <AccountSheet summary={summary} onClose={() => setAccount(false)} flash={flash}
          onSignOut={async () => { await fetch("/api/logout", { method: "POST" }); onSignedOut(); }} />
      )}

      {dragging && (
        <div className="anim-fade pointer-events-none fixed inset-0 z-50 grid place-items-center bg-bg/70 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 rounded-[22px] border-2 border-dashed border-tint px-16 py-12 text-tint">
            <Icon name="arrowUp" size={34} strokeWidth={2} />
            <p className="t-headline">Drop to Add to Library</p>
          </div>
        </div>
      )}

      {hud && <Hud text={hud.text} icon={hud.icon} />}
    </div>
  );
}

// ------------------------------------------------------------------ tiles

function Tile({ item, selecting, selected, onOpen, onLongPress }: {
  item: Item; selecting: boolean; selected: boolean; onOpen: () => void; onLongPress: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const src = item.hasThumb ? thumbUrl(item.id) : isImage(item.mime) ? viewUrl(item) : null;

  const down = () => {
    fired.current = false;
    timer.current = setTimeout(() => { fired.current = true; onLongPress(); }, 450);
  };
  const cancel = () => { if (timer.current) clearTimeout(timer.current); };

  return (
    <button
      onClick={() => { if (!fired.current) onOpen(); }}
      onPointerDown={down} onPointerUp={cancel} onPointerLeave={cancel} onPointerCancel={cancel}
      onContextMenu={(e) => { e.preventDefault(); }}
      aria-label={item.name}
      className="group relative aspect-square select-none overflow-hidden bg-placeholder outline-none focus-visible:ring-2 focus-visible:ring-tint lg:rounded-[4px]"
    >
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" decoding="async" draggable={false}
          onLoad={() => setLoaded(true)} onError={() => setFailed(true)}
          className={`size-full object-cover transition-[opacity,transform] duration-300 ${loaded ? "opacity-100" : "opacity-0"} ${selected ? "scale-[0.92]" : "lg:group-hover:scale-[1.03]"}`} />
      ) : (
        <span className="flex size-full items-center justify-center text-label-3">
          <Icon name={isVideo(item.mime) ? "video" : "photo"} size={30} />
        </span>
      )}

      {isVideo(item.mime) && (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-end bg-gradient-to-t from-black/45 to-transparent px-1.5 pb-1 pt-5">
          <span className="t-caption-2 font-semibold text-white [text-shadow:0_0_3px_rgba(0,0,0,.4)]">
            {item.duration ? fmtDuration(item.duration) : <Icon name="play" size={12} />}
          </span>
        </span>
      )}

      {!item.backedUp && !selecting && (
        <span className="pointer-events-none absolute left-1.5 top-1.5 text-white drop-shadow" title="No backup copy">
          <Icon name="exclamation" size={14} strokeWidth={2.4} />
        </span>
      )}

      {selecting && (
        <>
          <span className={`pointer-events-none absolute inset-0 transition-colors ${selected ? "bg-white/25 dark:bg-black/25" : ""}`} />
          <span className={`pointer-events-none absolute bottom-1.5 right-1.5 grid size-[22px] place-items-center rounded-full transition-all ${
            selected ? "text-tint" : "border-[1.5px] border-white/90 bg-black/10 shadow-[0_0_2px_rgba(0,0,0,.3)]"}`}>
            {selected && <span className="rounded-full bg-white"><Icon name="checkCircle" size={22} /></span>}
          </span>
        </>
      )}
    </button>
  );
}

function SkeletonGrid() {
  return (
    <div className="mt-10 grid animate-pulse grid-cols-3 gap-[2px] sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 lg:gap-1 xl:grid-cols-7">
      {Array.from({ length: 18 }).map((_, i) => <div key={i} className="aspect-square bg-placeholder lg:rounded-[4px]" />)}
    </div>
  );
}

function Empty({ filter, onUpload }: { filter: Filter; onUpload: () => void }) {
  const what = filter === "videos" ? "Videos" : filter === "photos" ? "Photos" : "Photos or Videos";
  return (
    <div className="anim-pop flex flex-col items-center px-10 pt-[18dvh] text-center">
      <Icon name={filter === "videos" ? "video" : "photoStack"} size={56} strokeWidth={1.4} className="mb-4 text-label-3" />
      <p className="t-title-3">No {what}</p>
      <p className="t-subhead mt-1.5 max-w-[300px] text-label-2">
        Photos and videos you add are stored privately in Telegram, in their original quality.
      </p>
      <button onClick={onUpload} className="press t-subhead mt-6 rounded-full bg-fill px-5 py-2.5 font-semibold text-tint">
        Add Photos & Videos
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ uploads

const overall = (t: Task) => (t.stage === "sending" ? t.progress * 0.5 : t.stage === "telegram" ? 0.5 + t.progress * 0.5 : t.stage === "done" ? 1 : 0);

function Ring({ value, size = 22 }: { value: number; size?: number }) {
  const r = (size - 3) / 2, c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} className="-rotate-90" aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--fill-2)" strokeWidth="2.5" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--tint)" strokeWidth="2.5" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - value)} style={{ transition: "stroke-dashoffset .4s var(--ease-ios)" }} />
    </svg>
  );
}

function UploadPill({ tasks, onOpen }: { tasks: Task[]; onOpen: () => void }) {
  const running = tasks.filter((t) => t.stage !== "done" && t.stage !== "error");
  const failed = tasks.filter((t) => t.stage === "error").length;
  const done = tasks.filter((t) => t.stage === "done").length;
  const [hiddenAt, setHiddenAt] = useState(0);

  useEffect(() => {
    if (running.length || failed || !done) return;
    const t = setTimeout(() => setHiddenAt(tasks.length), 3500);
    return () => clearTimeout(t);
  }, [running.length, failed, done, tasks.length]);

  if (!tasks.length || (hiddenAt === tasks.length && !running.length && !failed)) return null;
  const totalBytes = running.reduce((a, t) => a + t.size, 0) || 1;
  const progress = running.reduce((a, t) => a + overall(t) * t.size, 0) / totalBytes;
  const doneSoFar = tasks.length - running.length;

  return (
    <button onClick={onOpen}
      className="anim-pop press pointer-events-auto material-thick shadow-float flex h-11 items-center gap-2.5 rounded-full pl-3 pr-4">
      {running.length ? <Ring value={progress} />
        : failed ? <Icon name="exclamation" size={22} className="text-orange" strokeWidth={2} />
        : <Icon name="checkCircle" size={22} className="text-green" />}
      <span className="t-subhead font-semibold">
        {running.length ? `Uploading ${Math.min(doneSoFar + 1, tasks.length)} of ${tasks.length}`
          : failed ? `${failed} ${failed === 1 ? "Upload" : "Uploads"} Failed`
          : `${done} ${done === 1 ? "Item" : "Items"} Added`}
      </span>
      {running.length > 0 && <span className="t-footnote text-label-2 tabular-nums">{Math.round(progress * 100)}%</span>}
    </button>
  );
}

function UploadsSheet({ tasks, onClose, onClear }: { tasks: Task[]; onClose: () => void; onClear: () => void }) {
  const finished = tasks.some((t) => t.stage === "done" || t.stage === "error");
  return (
    <Sheet title="Uploads" onClose={onClose}>
      {tasks.length === 0 ? (
        <p className="t-subhead py-8 text-center text-label-2">No uploads</p>
      ) : (
        <Group footer="Large files are sent in parts by several bots at once. Keep this page open until sending finishes.">
          {tasks.map((t, i) => (
            <div key={t.key}>
              {i > 0 && <Sep />}
              <div className="flex items-center gap-3 px-4 py-2.5">
                <span className="shrink-0">
                  {t.stage === "done" ? <Icon name="checkCircle" size={22} className="text-green" />
                    : t.stage === "error" ? <Icon name="exclamation" size={22} className="text-orange" strokeWidth={2} />
                    : <Ring value={overall(t)} />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="t-subhead truncate">{t.name}</p>
                  <p className={`t-footnote truncate ${t.stage === "error" ? "text-red" : "text-label-2"}`}>
                    {t.stage === "waiting" ? `Waiting · ${fmtSize(t.size)}`
                      : t.stage === "sending" ? `Sending · ${Math.round(t.progress * 100)}%`
                      : t.stage === "telegram" ? `Saving to Telegram · ${Math.round(t.progress * 100)}%`
                      : t.stage === "done" ? fmtSize(t.size) : t.error}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </Group>
      )}
      {finished && (
        <Group><Row label="Clear Finished" tint onClick={onClear} /></Group>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------------ account

function AccountSheet({ summary, onClose, onSignOut, flash }: {
  summary: Summary | null; onClose: () => void; onSignOut: () => void; flash: (t: string, i?: IconName) => void;
}) {
  const [me, setMe] = useState<Me | null>(null);
  const [backing, setBacking] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  useEffect(() => { api<Me>("/api/me").then(setMe).catch(() => {}); }, []);

  const photos = summary?.photos ?? 0;
  const videos = summary?.videos ?? 0;
  const unprotected = summary?.unprotected ?? 0;

  const backup = async () => {
    setBacking(true);
    try {
      await api("/api/backup-db", { method: "POST" });
      setMe((m) => (m ? { ...m, lastBackup: Date.now() } : m));
      flash("Backup Complete", "check");
    } catch (e) {
      flash((e as Error).message, "exclamation");
    } finally {
      setBacking(false);
    }
  };

  return (
    <Sheet title="Account" onClose={onClose}>
      <div className="mb-7 flex flex-col items-center pt-2 text-center">
        <div className="mb-3 grid size-[76px] place-items-center rounded-full bg-gradient-to-b from-[#a1a1aa] to-[#71717a] text-[32px] font-semibold uppercase text-white">
          {me?.email?.[0] || ""}
        </div>
        <p className="t-title-3 max-w-full truncate">{me?.email || " "}</p>
        <p className="t-footnote text-label-2">{me?.isAdmin ? "Administrator" : "Vault Account"}</p>
      </div>

      <Group header="Library">
        <Row icon="photo" iconBg="#007aff" label="Photos" value={photos.toLocaleString()} />
        <Sep inset={58} />
        <Row icon="video" iconBg="#ff9500" label="Videos" value={videos.toLocaleString()} />
        <Sep inset={58} />
        <Row icon="cloud" iconBg="#5856d6" label="Storage Used" value={fmtSize((summary?.photoBytes ?? 0) + (summary?.videoBytes ?? 0))} />
        <Sep inset={58} />
        <Row icon="check" iconBg={unprotected ? "#ff9500" : "#34c759"} label="Backup Copies"
          value={unprotected ? `${unprotected} missing` : "All protected"} />
      </Group>

      {me?.isAdmin && (
        <Group header="Server" footer="The index database is also backed up to your Telegram backup channel every 24 hours.">
          <Row label="Bots Online" value={me.botError ? "Error" : me.bots ?? "…"} />
          <Sep />
          <Row label="Last Database Backup" value={me.lastBackup ? new Date(me.lastBackup).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Never"} />
          <Sep />
          <Row label={backing ? "Backing Up…" : "Back Up Now"} tint onClick={backup} disabled={backing} />
          {me.botError && <p className="t-footnote px-4 pb-3 text-red">{me.botError}</p>}
        </Group>
      )}

      <Group>
        <Row label="Sign Out" destructive onClick={() => setConfirmOut(true)} />
      </Group>

      {confirmOut && (
        <ActionSheet message="You’ll need your email and password to sign back in."
          actions={[{ label: "Sign Out", destructive: true, onClick: onSignOut }]}
          onClose={() => setConfirmOut(false)} />
      )}
    </Sheet>
  );
}
