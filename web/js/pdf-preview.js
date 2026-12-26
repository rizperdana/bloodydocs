/**
 * Real page previews for BloodyDocs.
 * Renders actual PDF pages with PDF.js into cached data URLs so every tool shows
 * the document the user is working on (thumbnails, main preview, result preview)
 * and can draw live overlays (watermark, page numbers).
 */
import { getPdfJs } from './pdf-fallback-engine.js';

const docCache = new Map();
const thumbCache = new Map();
const MAX_THUMBS = 260;
let renderChain = Promise.resolve();

function keyOf(file) {
  return `${file.id || file.name || 'doc'}:${file.size || 0}:${file.bytes?.byteLength || 0}`;
}

export function isPdfFile(file) {
  return !!file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''));
}

export async function getPreviewDoc(file) {
  const key = keyOf(file);
  let entry = docCache.get(key);
  if (!entry) {
    entry = (async () => {
      const pdfjs = await getPdfJs();
      return pdfjs.getDocument({ data: file.bytes.slice() }).promise;
    })();
    docCache.set(key, entry);
    entry.catch(() => docCache.delete(key));
  }
  return entry;
}

export async function getNumPages(file) {
  const doc = await getPreviewDoc(file);
  return doc.numPages;
}

function enqueue(task) {
  const p = renderChain.then(task, task);
  renderChain = p.catch(() => {});
  return p;
}

function normRotation(rotation) {
  const a = Number(rotation || 0);
  const r = ((a % 360) + 360) % 360;
  return Math.round(r / 90) * 90 % 360;
}

export function thumbKey(file, page, width, rotation = 0) {
  return `${keyOf(file)}:${page}:${width}:${normRotation(rotation)}`;
}

export function peekPageThumb(file, page, width = 140, rotation = 0) {
  const e = thumbCache.get(thumbKey(file, page, width, rotation));
  return e?.dataUrl || null;
}

export function peekPageMeta(file, page, width = 140, rotation = 0) {
  const e = thumbCache.get(thumbKey(file, page, width, rotation));
  return e?.meta || null;
}

/**
 * Renders one PDF page to a JPEG data URL via PDF.js.
 * `width` is the CSS pixel width; `rotation` adds clockwise degrees to the page.
 */
export function getPageThumb(file, page, width = 140, rotation = 0) {
  const rot = normRotation(rotation);
  const key = thumbKey(file, page, width, rot);
  let entry = thumbCache.get(key);
  if (entry && entry.promise) return entry.promise;
  entry = { promise: null, dataUrl: null, meta: null };
  thumbCache.set(key, entry);
  entry.promise = enqueue(async () => {
    const doc = await getPreviewDoc(file);
    const pageObj = await doc.getPage(page);
    const pageRot = pageObj.rotate || 0;
    const baseVp = pageObj.getViewport({ scale: 1, rotation: ((pageRot + rot) % 360) });
    const scale = width / baseVp.width;
    const vp = pageObj.getViewport({ scale, rotation: ((pageRot + rot) % 360) });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width * dpr));
    canvas.height = Math.max(1, Math.round(vp.height * dpr));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, vp.width, vp.height);
    await pageObj.render({ canvasContext: ctx, viewport: vp }).promise;
    entry.dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    entry.meta = {
      width: vp.width,
      height: vp.height,
      pageWidth: baseVp.width,
      pageHeight: baseVp.height,
    };
    // LRU touch
    thumbCache.delete(key);
    thumbCache.set(key, entry);
    while (thumbCache.size > MAX_THUMBS) {
      const oldest = thumbCache.keys().next().value;
      thumbCache.delete(oldest);
    }
    return entry.dataUrl;
  }).catch((err) => {
    thumbCache.delete(key);
    throw err;
  });
  return entry.promise;
}

/** Drops cached docs/thumbs for a file id prefix (e.g. when a result is replaced). */
export function clearPreviewCache(prefix) {
  if (!prefix) {
    docCache.clear();
    thumbCache.clear();
    return;
  }
  for (const k of [...docCache.keys()]) {
    if (k.startsWith(prefix)) docCache.delete(k);
  }
  for (const k of [...thumbCache.keys()]) {
    if (k.startsWith(prefix)) thumbCache.delete(k);
  }
}

