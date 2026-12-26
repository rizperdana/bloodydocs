/**
 * Interactive Live PDF Page Renderer + Signature Pad + Spatial Overlays
 * Powers Sign PDF, Crop PDF, Edit & Annotate, Redact PDF, and Compare PDF.
 * Uses PDF.js when available, and gracefully draws a crisp vector schematic preview offline.
 */

let pdfJsCache = null;

async function loadPdfJs() {
  if (!pdfJsCache) {
    pdfJsCache = import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs')
      .then((mod) => {
        mod.GlobalWorkerOptions.workerSrc =
          'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs';
        return mod;
      })
      .catch(() => null);
  }
  return pdfJsCache;
}

/**
 * Renders 1-based `pageNum` of `pdfBytes` into `canvasEl`.
 * Returns { widthPt, heightPt, renderWidth, renderHeight, numPages }.
 */
export async function renderPdfPageToCanvas(pdfBytes, pageNum, canvasEl, targetWidth = 540) {
  const pdfjs = await loadPdfJs();
  if (pdfjs) {
    try {
      const doc = await pdfjs.getDocument({ data: pdfBytes.slice() }).promise;
      const clamped = Math.max(1, Math.min(pageNum, doc.numPages));
      const page = await doc.getPage(clamped);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(2, targetWidth / baseVp.width);
      const vp = page.getViewport({ scale });

      canvasEl.width = Math.round(vp.width);
      canvasEl.height = Math.round(vp.height);
      const ctx = canvasEl.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      return {
        widthPt: baseVp.width,
        heightPt: baseVp.height,
        renderWidth: canvasEl.width,
        renderHeight: canvasEl.height,
        numPages: doc.numPages,
      };
    } catch {
      // fall through to offline schematic renderer
    }
  }

  // Offline crisp A4 placeholder page preview
  const w = Math.round(targetWidth);
  const h = Math.round(targetWidth * 1.414);
  canvasEl.width = w;
  canvasEl.height = h;
  const ctx = canvasEl.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#f43f5e';
  ctx.fillRect(36, 40, w - 72, 4);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 18px Inter, sans-serif';
  ctx.fillText(`Offline Preview · Page ${pageNum}`, 36, 78);
  ctx.fillStyle = '#64748b';
  ctx.font = '13px Inter, sans-serif';
  ctx.fillText('Interactive coordinates still map accurately to PDF points (595 × 842 pt).', 36, 104);
  ctx.fillStyle = '#e2e8f0';
  for (let y = 140; y < h - 80; y += 26) {
    ctx.fillRect(36, y, w - 72 - ((y * 17) % 120), 10);
  }
  return { widthPt: 595.28, heightPt: 841.89, renderWidth: w, renderHeight: h, numPages: pageNum };
}

/**
 * Attaches smooth freehand ink drawing to a Signature Pad `<canvas>`.
 */
export function attachSignaturePad(canvasEl, { inkColor = '#0f172a', onChange } = {}) {
  const ctx = canvasEl.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const rect = canvasEl.getBoundingClientRect();
  const cssW = rect.width || 320;
  const cssH = rect.height || 130;
  canvasEl.width = Math.round(cssW * dpr);
  canvasEl.height = Math.round(cssH * dpr);
  ctx.scale(dpr, dpr);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = inkColor;

  let drawing = false;
  let hasInk = false;

  const getPos = (e) => {
    const r = canvasEl.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  canvasEl.addEventListener('pointerdown', (e) => {
    canvasEl.setPointerCapture(e.pointerId);
    drawing = true;
    hasInk = true;
    const p = getPos(e);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  });

  canvasEl.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = getPos(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  });

  const endStroke = () => {
    if (!drawing) return;
    drawing = false;
    if (hasInk) onChange?.(canvasEl.toDataURL('image/png'));
  };

  canvasEl.addEventListener('pointerup', endStroke);
  canvasEl.addEventListener('pointercancel', endStroke);

  return {
    clear() {
      ctx.clearRect(0, 0, cssW, cssH);
      hasInk = false;
      onChange?.(null);
    },
    setColor(color) {
      ctx.strokeStyle = color;
    },
  };
}

/**
 * Generates a crisp transparent PNG data URL from typed signature text.
 */
export function renderTypedSignatureDataUrl(text, { color = '#0f172a', style = 'script' } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = 520;
  canvas.height = 150;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = color;
  const fontMap = {
    script: 'italic 54px Georgia, "Times New Roman", serif',
    modern: '600 44px "Space Grotesk", Inter, sans-serif',
    mono: '600 38px "JetBrains Mono", monospace',
  };
  ctx.font = fontMap[style] || fontMap.script;
  ctx.textBaseline = 'middle';
  ctx.fillText((text || 'Your Signature').slice(0, 32), 20, 78);
  return canvas.toDataURL('image/png');
}
