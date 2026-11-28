"use client";

export type Item = {
  id: number;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
  hasThumb: boolean;
  duration: number | null;
  needsPreview: boolean;
  parts: number;
  backedUp: boolean;
};

export type Task = {
  key: string;
  name: string;
  size: number;
  progress: number; // 0..1 within current stage
  stage: "waiting" | "sending" | "telegram" | "done" | "error";
  error?: string;
};

export type Me = { email: string; isAdmin: boolean; bots?: number; botError?: string; lastBackup?: number | null };

export const isVideo = (m: string) => m.startsWith("video/");
export const isImage = (m: string) => m.startsWith("image/");
export const contentUrl = (id: number, dl = false) => `/api/files/${id}/content${dl ? "?download=1" : ""}`;
export const thumbUrl = (id: number) => `/api/files/${id}/thumb`;
/** What the viewer shows: a JPEG preview for HEIC, otherwise the original. */
export const viewUrl = (item: { id: number; needsPreview?: boolean }) =>
  item.needsPreview ? `/api/files/${item.id}/preview` : contentUrl(item.id);
export const isHeicFile = (f: File) => /^image\/hei[cf]/i.test(f.type) || /\.(heic|heif)$/i.test(f.name);

export function fmtSize(n: number) {
  if (n < 1000) return `${n} bytes`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 1000 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

export function fmtDuration(s: number) {
  const t = Math.round(s);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

export function dayLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const y = new Date(); y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  const diff = (now.getTime() - d.getTime()) / 86400000;
  if (diff < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, {
    day: "numeric", month: "long", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

export function countLabel(items: Item[]) {
  const p = items.filter((i) => !isVideo(i.mime)).length;
  const v = items.length - p;
  const parts = [];
  if (p) parts.push(`${p.toLocaleString()} ${p === 1 ? "Photo" : "Photos"}`);
  if (v) parts.push(`${v.toLocaleString()} ${v === 1 ? "Video" : "Videos"}`);
  return parts.join(", ");
}

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { credentials: "same-origin", ...init });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `Request failed (${r.status})`), { status: r.status });
  return data as T;
}

export const haptic = () => { try { navigator.vibrate?.(8); } catch { /* not supported */ } };

/** Small JPEG thumbnail made in the browser (plus video duration), so the grid never loads full files. */
export async function makeThumb(file: File): Promise<{ blob: Blob | null; duration: number | null }> {
  const MAX = 480;
  const draw = (src: CanvasImageSource, w: number, h: number) => {
    const s = Math.min(1, MAX / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * s));
    c.height = Math.max(1, Math.round(h * s));
    c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
    return new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.78));
  };
  // Decoding a huge photo in a phone browser can crash the tab: the server makes those thumbnails.
  if ((isImage(file.type) || isHeicFile(file)) && file.size > 25 * 1024 * 1024) return { blob: null, duration: null };
  const url = URL.createObjectURL(file);
  try {
    if (isImage(file.type) || isHeicFile(file)) {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { blob: await draw(img, img.naturalWidth, img.naturalHeight), duration: null };
    }
    if (isVideo(file.type)) {
      const v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.src = url;
      await new Promise<void>((res, rej) => {
        v.onloadedmetadata = () => res();
        v.onerror = () => rej(new Error("video"));
        setTimeout(() => rej(new Error("timeout")), 15000);
      });
      const duration = Number.isFinite(v.duration) ? v.duration : null;
      v.currentTime = Math.min(1, (v.duration || 2) / 3);
      await new Promise<void>((res, rej) => {
        v.onseeked = () => res();
        setTimeout(() => rej(new Error("timeout")), 15000);
      });
      return { blob: await draw(v, v.videoWidth, v.videoHeight), duration };
    }
  } catch {
    /* unsupported format (e.g. HEIC on some browsers) */
  } finally {
    URL.revokeObjectURL(url);
  }
  return { blob: null, duration: null };
}

export function sendFile(file: File, onProgress: (f: number) => void): Promise<{ jobId: string }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/api/upload");
    x.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    x.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      try {
        const d = JSON.parse(x.responseText);
        if (x.status >= 200 && x.status < 300) resolve(d);
        else reject(new Error(d.error || `Upload failed (${x.status})`));
      } catch {
        reject(new Error(`Upload failed (${x.status})`));
      }
    };
    x.onerror = () => reject(new Error("Network error"));
    x.send(file);
  });
}
