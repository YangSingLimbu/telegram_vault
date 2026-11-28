"use client";

import { ReactNode, useEffect, useRef, useState } from "react";
import { Icon, IconName } from "./Icon";

/** Bottom sheet (phone) / centered card (desktop) with grabber and drag-to-dismiss. */
export function Sheet({ onClose, children, title }: { onClose: () => void; children: ReactNode; title?: string }) {
  const [dy, setDy] = useState(0);
  const start = useRef<number | null>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true">
      <div className="anim-fade absolute inset-0 bg-black/40" onClick={onClose} />
      <div
        className="anim-sheet relative max-h-[92dvh] w-full overflow-y-auto rounded-t-[14px] bg-sheet pb-safe sm:anim-pop sm:max-w-[420px] sm:rounded-[14px] sm:pb-0"
        style={{ transform: dy ? `translateY(${dy}px)` : undefined, transition: dy ? "none" : "transform .3s var(--ease-ios)" }}
      >
        <div
          className="sticky top-0 z-10 bg-sheet pb-1 pt-[6px] sm:hidden"
          onTouchStart={(e) => { start.current = e.touches[0].clientY; }}
          onTouchMove={(e) => { if (start.current != null) setDy(Math.max(0, e.touches[0].clientY - start.current)); }}
          onTouchEnd={() => { start.current = null; if (dy > 90) onClose(); setDy(0); }}
        >
          <div className="mx-auto h-[5px] w-9 rounded-full bg-label-3" />
        </div>
        {title && (
          <div className="relative flex h-11 items-center justify-center px-4 sm:mt-2">
            <h2 className="t-headline">{title}</h2>
            <button onClick={onClose} className="press absolute right-3 grid size-[30px] place-items-center rounded-full bg-fill text-label-2" aria-label="Close">
              <Icon name="xmark" size={14} strokeWidth={2.6} />
            </button>
          </div>
        )}
        <div className="px-4 pb-6 pt-2">{children}</div>
      </div>
    </div>
  );
}

/** Inset grouped list section (Settings style). */
export function Group({ header, footer, children }: { header?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-[35px] last:mb-2">
      {header && <h3 className="t-footnote mb-[7px] px-4 uppercase text-label-2">{header}</h3>}
      <div className="overflow-hidden rounded-[10px] bg-cell">{children}</div>
      {footer && <div className="t-footnote mt-[7px] px-4 text-label-2">{footer}</div>}
    </section>
  );
}

export function Row({ label, value, icon, iconBg, onClick, tint, destructive, disabled, chevron }: {
  label: ReactNode; value?: ReactNode; icon?: IconName; iconBg?: string; onClick?: () => void;
  tint?: boolean; destructive?: boolean; disabled?: boolean; chevron?: boolean;
}) {
  const content = (
    <>
      {icon && (
        <span className="grid size-[29px] shrink-0 place-items-center rounded-[7px] text-white" style={{ background: iconBg || "var(--tint)" }}>
          <Icon name={icon} size={18} strokeWidth={2} />
        </span>
      )}
      <span className="flex min-h-11 flex-1 items-center gap-3 py-[11px] pr-4">
        <span className={`t-body flex-1 truncate text-left ${destructive ? "text-red" : tint ? "text-tint" : ""}`}>{label}</span>
        {value != null && <span className="t-body max-w-[60%] truncate text-right text-label-2">{value}</span>}
        {chevron && <Icon name="chevronRight" size={14} strokeWidth={2.4} className="text-label-3" />}
      </span>
    </>
  );
  const cls = `group/row relative flex w-full items-center gap-3 pl-4 ${disabled ? "opacity-40" : ""}`;
  return onClick ? (
    <button onClick={onClick} disabled={disabled} className={`${cls} press-row transition-colors`}>{content}</button>
  ) : (
    <div className={cls}>{content}</div>
  );
}

/** Separator between rows, inset to the text like UITableView. */
export function Sep({ inset = 16 }: { inset?: number }) {
  return <div className="h-[0.5px] bg-sep" style={{ marginLeft: inset }} />;
}

/** iOS action sheet. */
export function ActionSheet({ message, actions, onClose }: {
  message?: string;
  actions: { label: string; destructive?: boolean; onClick: () => void | Promise<void> }[];
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center px-2 pb-[max(8px,env(safe-area-inset-bottom))] sm:items-center" role="dialog" aria-modal="true">
      <div className="anim-fade absolute inset-0 bg-black/40" onClick={() => !busy && onClose()} />
      <div className="anim-sheet relative w-full max-w-[400px] sm:anim-pop">
        <div className="material-thick overflow-hidden rounded-[14px]">
          {message && <p className="t-footnote px-4 py-[14px] text-center text-label-2">{message}</p>}
          {actions.map((a) => (
            <button key={a.label} disabled={busy}
              onClick={async () => { setBusy(true); try { await a.onClick(); } finally { setBusy(false); } }}
              className={`press-row hairline-t block h-[57px] w-full text-[20px] tracking-[-0.45px] transition-colors disabled:opacity-50 ${a.destructive ? "text-red" : "text-tint"}`}>
              {busy ? "…" : a.label}
            </button>
          ))}
        </div>
        <button onClick={onClose} disabled={busy}
          className="press-row mt-2 block h-[57px] w-full rounded-[14px] bg-cell text-[20px] font-semibold tracking-[-0.45px] text-tint transition-colors dark:bg-[#2c2c2e]">
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Small centered status overlay, like iOS system HUDs. */
export function Hud({ text, icon }: { text: string; icon?: IconName }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+12px)] z-[70] flex justify-center px-4">
      <div className="anim-hud material-thick shadow-float flex h-[50px] items-center gap-2.5 rounded-full pl-4 pr-5">
        {icon && <Icon name={icon} size={20} strokeWidth={2.2} className="text-label-2" />}
        <span className="t-subhead font-semibold">{text}</span>
      </div>
    </div>
  );
}
