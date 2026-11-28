import fs from "fs";
import path from "path";
import crypto from "crypto";
import sharp, { type Sharp } from "sharp";
import { config } from "./config";
import { PartRow, q } from "./db";
import { streamRange } from "./vault";

/**
 * The viewer never loads big originals. For HEIC (browsers can't show it) and for any photo
 * larger than PREVIEW_ABOVE we make a JPEG preview (and a grid thumbnail) on the server.
 * Originals are never changed: Download still returns the exact uploaded file.
 */

export const PREVIEW_ABOVE = 5 * 1024 * 1024;
const PREVIEW_MAX = 2560;
const THUMB_MAX = 480;
const MAX_HEIC = 300 * 1024 * 1024;   // HEIC decoder works in memory
const MAX_OTHER = 4 * 1024 * 1024 * 1024;

sharp.cache(false);
sharp.concurrency(2);

const isHeic = (mime: string, name: string) => /^image\/(heic|heif)(-sequence)?$/i.test(mime) || /\.(heic|heif)$/i.test(name);
// Formats sharp can decode. GIFs are left alone (they may be animated).
const isResizable = (mime: string) => /^image\/(jpeg|png|webp|tiff|avif|bmp)$/i.test(mime);

export function needsPreview(mime: string, name: string, size: number): boolean {
  if (isHeic(mime, name)) return true;
  return isResizable(mime) && size > PREVIEW_ABOVE;
}

const inFlight = new Map<number, Promise<Buffer | null>>();

/** JPEG preview for a file, generated on first use and cached in the database. */
export function ensurePreview(fileId: number, sourcePath?: string): Promise<Buffer | null> {
  let p = inFlight.get(fileId);
  if (!p) {
    p = generate(fileId, sourcePath).finally(() => inFlight.delete(fileId));
    inFlight.set(fileId, p);
  }
  return p;
}

async function generate(fileId: number, sourcePath?: string): Promise<Buffer | null> {
  const [f] = await q<{ name: string; mime: string; size: string; preview: Buffer | null; has_thumb: boolean }>(
    "SELECT name, mime, size, preview, thumb IS NOT NULL AS has_thumb FROM files WHERE id=$1", [fileId]);
  if (!f) return null;
  const size = Number(f.size);
  if (!needsPreview(f.mime, f.name, size)) return null;
  if (f.preview) return f.preview;
  const heic = isHeic(f.mime, f.name);
  if (size > (heic ? MAX_HEIC : MAX_OTHER)) return null;

  // Work from a file on disk so very large photos never have to fit in memory.
  let tmp: string | null = null;
  let src = sourcePath;
  if (!src) {
    fs.mkdirSync(/*turbopackIgnore: true*/ config.tmpDir, { recursive: true });
    tmp = path.join(/*turbopackIgnore: true*/ config.tmpDir, `preview-${fileId}-${crypto.randomUUID()}`);
    await downloadTo(fileId, size, tmp);
    src = tmp;
  }

  try {
    let img: Sharp;
    if (heic) {
      const { default: decode } = await import("heic-decode");
      const d = await decode({ buffer: await fs.promises.readFile(src) });
      img = sharp(Buffer.from(d.data.buffer, d.data.byteOffset, d.data.byteLength), {
        raw: { width: d.width, height: d.height, channels: 4 },
      });
    } else {
      // rotate() applies the camera's EXIF orientation so portrait photos aren't sideways.
      img = sharp(src, { limitInputPixels: false, sequentialRead: true, failOn: "none" }).rotate();
    }
    const preview = await img
      .resize(PREVIEW_MAX, PREVIEW_MAX, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer();
    const thumb = f.has_thumb ? null : await sharp(preview)
      .resize(THUMB_MAX, THUMB_MAX, { fit: "inside" }).jpeg({ quality: 78, mozjpeg: true }).toBuffer();

    await q("UPDATE files SET preview=$1, thumb=COALESCE(thumb, $2) WHERE id=$3", [preview, thumb, fileId]);
    return preview;
  } finally {
    if (tmp) fs.promises.rm(tmp, { force: true }).catch(() => {});
  }
}

async function downloadTo(fileId: number, size: number, dest: string) {
  const parts = await q<PartRow>("SELECT * FROM parts WHERE file_id=$1 ORDER BY idx", [fileId]);
  const fh = await fs.promises.open(dest, "w");
  try {
    for await (const c of streamRange(parts, 0, size - 1)) await fh.write(c);
  } finally {
    await fh.close();
  }
}
