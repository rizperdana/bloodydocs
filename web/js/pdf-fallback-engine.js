/**
 * Local-first client-side PDF engine (fallback while Blood WASM ops are being ported).
 * Lazily loads `pdf-lib` (ESM) when online, with built-in zero-dependency binary PDF
 * generator & structural scanner so sample generation and inspection work even 100% offline.
 */

let pdfLibPromise = null;
let pdfJsPromise = null;

async function getPdfLib() {
  if (!pdfLibPromise) {
    pdfLibPromise = import('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/+esm').catch((err) => {
      pdfLibPromise = null;
      throw new Error('Could not load pdf-lib from CDN (offline mode). Compile bloodydocs.wasm for full offline support.');
    });
  }
  return pdfLibPromise;
}

export async function getPdfJs() {
  if (!pdfJsPromise) {
    pdfJsPromise = import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs';
      return mod;
    }).catch((err) => {
      pdfJsPromise = null;
      throw new Error('Could not load PDF.js renderer (offline mode).');
    });
  }
  return pdfJsPromise;
}

/**
 * Pure zero-dependency PDF 1.7 generator for instant "Try with Sample PDFs" demos.
 * Works 100% offline with zero external libraries.
 */
export function generateSamplePdfBytes({ title = 'BloodyDocs Sample', subtitle = 'Local-first PDF Studio', pages = 3 }) {
  const enc = new TextEncoder();
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // placeholder #1
  const pagesId = addObj('');   // placeholder #2
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const fontRegId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds = [];

  const esc = (s) => String(s).replace(/([\\()])/g, '\\$1');

  for (let i = 1; i <= pages; i++) {
    const stream = [
      '0.95 0.25 0.37 rg',
      '48 740 499 4 re f',
      '0.07 0.07 0.09 rg',
      'BT',
      `/F1 24 Tf 48 696 Td (${esc(title)}) Tj`,
      'ET',
      '0.35 0.35 0.42 rg',
      'BT',
      `/F2 12 Tf 48 670 Td (${esc(subtitle)}  |  Page ${i} of ${pages}) Tj`,
      'ET',
      '0.15 0.15 0.20 rg',
      'BT',
      `/F2 11 Tf 48 620 Td (Generated locally in-browser with zero network uploads.) Tj`,
      `0 -20 Td (Use BloodyDocs to merge, split, rotate, compress, watermark, or inspect this document.) Tj`,
      `0 -20 Td (Sample section ${i}: Blood compiles to native code & freestanding WebAssembly.) Tj`,
      'ET',
    ].join('\n');

    const streamBytesLen = enc.encode(stream).byteLength;
    const contentId = addObj(`<< /Length ${streamBytesLen} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontBoldId} 0 R /F2 ${fontRegId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  const kids = pageIds.map((id) => `${id} 0 R`).join(' ');
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids}] /Count ${pageIds.length} >>`;
  const infoId = addObj(`<< /Title (${esc(title)}) /Author (BloodyDocs Studio) /Producer (BloodyDocs Local Generator) >>`);

  const chunks = [];
  const offsets = [];
  let cursor = 0;
  const pushStr = (s) => {
    const b = enc.encode(s);
    chunks.push(b);
    cursor += b.byteLength;
  };

  pushStr('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n');
  objects.forEach((body, idx) => {
    offsets.push(cursor);
    pushStr(`${idx + 1} 0 obj\n${body}\nendobj\n`);
  });

  const xrefOffset = cursor;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (const off of offsets) {
    pushStr(`${String(off).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\n`);
  pushStr(`startxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(cursor);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

/**
 * Pure zero-dependency fast structural PDF scanner (mirrors blood-core/src/pdf/parser.blood).
 */
export function quickInspectBytes(bytes) {
  const text = new TextDecoder('latin1').decode(bytes);
  const verMatch = text.match(/%PDF-(\d\.\d)/);
  const pageMatches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  const objMatches = text.match(/\bendobj\b/g);
  const encrypted = /\/Encrypt\b/.test(text);
  const hasMetadata = /\/Metadata\b|\/Info\b/.test(text);

  const pickInfo = (key) => {
    const m = text.match(new RegExp(`\\/${key}\\s*\\(([^)\\r\\n]{0,160})\\)`));
    return m ? m[1] : '';
  };

  return {
    version: verMatch ? verMatch[1] : 'unknown',
    page_count: pageMatches ? pageMatches.length : 0,
    byte_size: bytes.byteLength,
    object_count: objMatches ? objMatches.length : 0,
    encrypted,
    has_metadata: hasMetadata,
    title: pickInfo('Title'),
    author: pickInfo('Author'),
    subject: pickInfo('Subject'),
    producer: pickInfo('Producer'),
  };
}

export function parsePageRangeSpec(spec, maxPages) {
  const clean = (spec || '').trim();
  if (!clean) return Array.from({ length: maxPages }, (_, i) => i);
  const indices = [];
  for (const rawPart of clean.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    if (part.includes('-')) {
      const [aStr, bStr] = part.split('-').map((s) => s.trim());
      const a = Number.parseInt(aStr, 10);
      const b = Number.parseInt(bStr, 10);
      if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < a || b > maxPages) {
        throw new Error(`Invalid page range "${part}" (document has ${maxPages} pages)`);
      }
      for (let p = a; p <= b; p++) indices.push(p - 1);
    } else {
      const p = Number.parseInt(part, 10);
      if (!Number.isFinite(p) || p < 1 || p > maxPages) {
        throw new Error(`Page "${part}" is out of range (1–${maxPages})`);
      }
      indices.push(p - 1);
    }
  }
  if (!indices.length) throw new Error('No pages matched that range');
  return indices;
}

function hexToRgb01(hex) {
  const c = (hex || '#f43f5e').replace('#', '');
  const n = parseInt(c.length === 3 ? c.split('').map((x) => x + x).join('') : c, 16);
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
  };
}

export async function execute(op, { files = [], options = {} }) {
  if (op === 'inspect') {
    const base = quickInspectBytes(files[0].bytes);
    try {
      const { PDFDocument } = await getPdfLib();
      const doc = await PDFDocument.load(files[0].bytes, { ignoreEncryption: true });
      base.page_count = doc.getPageCount();
      base.title = doc.getTitle() || base.title;
      base.author = doc.getAuthor() || base.author;
      base.subject = doc.getSubject() || base.subject;
      base.producer = doc.getProducer() || base.producer;
      base.keywords = doc.getKeywords() || '';
    } catch {
      // keep pure-JS quickInspectBytes report
    }
    return { kind: 'inspect', report: base };
  }

  if (op === 'pdf-to-images') {
    const pdfjs = await getPdfJs();
    const doc = await pdfjs.getDocument({ data: files[0].bytes.slice() }).promise;
    const format = options.format === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const ext = format === 'image/jpeg' ? 'jpg' : 'png';
    const scale = Number(options.scale || 2);
    const images = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const dataUrl = canvas.toDataURL(format, 0.92);
      images.push({ page: i, dataUrl, filename: `${stripExt(files[0].name)}-page-${i}.${ext}` });
    }
    return { kind: 'images', images };
  }

  if (op === 'extract-text') {
    try {
      const pdfjs = await getPdfJs();
      const doc = await pdfjs.getDocument({ data: files[0].bytes.slice() }).promise;
      const parts = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        const line = content.items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
        parts.push(`--- Page ${i} ---\n${line}`);
      }
      return {
        kind: 'text',
        text: parts.join('\n\n'),
        filename: `${stripExt(files[0].name)}.txt`,
      };
    } catch {
      // Offline fallback: extract basic parenthesized PDF text literals
      const raw = new TextDecoder('latin1').decode(files[0].bytes);
      const matches = [...raw.matchAll(/\(([^()]{2,200})\)\s*Tj/g)].map((m) => m[1]);
      return {
        kind: 'text',
        text: matches.length ? matches.join('\n') : 'No uncompressed text streams found offline.',
        filename: `${stripExt(files[0].name)}.txt`,
      };
    }
  }

  const { PDFDocument, StandardFonts, rgb, degrees } = await getPdfLib();

  if (op === 'merge') {
    const out = await PDFDocument.create();
    for (const file of files) {
      const src = await PDFDocument.load(file.bytes);
      const copied = await out.copyPages(src, src.getPageIndices());
      copied.forEach((p) => out.addPage(p));
    }
    out.setProducer('BloodyDocs Studio');
    const bytes = await out.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: options.filename || 'merged-bloodydocs.pdf' };
  }

  if (op === 'split') {
    const src = await PDFDocument.load(files[0].bytes);
    const indices = parsePageRangeSpec(options.range, src.getPageCount());
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, indices);
    copied.forEach((p) => out.addPage(p));
    const bytes = await out.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-extracted.pdf` };
  }

  if (op === 'organize') {
    const src = await PDFDocument.load(files[0].bytes);
    const plan = options.pagePlan || src.getPageIndices().map((idx) => ({ index: idx, rotation: 0, excluded: false }));
    const active = plan.filter((p) => !p.excluded);
    if (!active.length) throw new Error('At least one page must remain included.');
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, active.map((p) => p.index));
    copied.forEach((page, i) => {
      const extra = active[i].rotation || 0;
      if (extra) {
        const cur = page.getRotation().angle || 0;
        page.setRotation(degrees((cur + extra) % 360));
      }
      out.addPage(page);
    });
    const bytes = await out.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-organized.pdf` };
  }

  if (op === 'rotate') {
    const doc = await PDFDocument.load(files[0].bytes);
    const delta = Number(options.angle || 90);
    const indices = parsePageRangeSpec(options.range, doc.getPageCount());
    const pages = doc.getPages();
    for (const idx of indices) {
      const cur = pages[idx].getRotation().angle || 0;
      pages[idx].setRotation(degrees((cur + delta) % 360));
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-rotated.pdf` };
  }

  if (op === 'compress') {
    const src = await PDFDocument.load(files[0].bytes);
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, src.getPageIndices());
    copied.forEach((p) => out.addPage(p));
    if (options.stripMetadata) {
      out.setTitle('');
      out.setAuthor('');
      out.setSubject('');
      out.setCreator('');
      out.setProducer('');
    }
    const bytes = await out.save({
      useObjectStreams: true,
      objectsPerTick: 100,
    });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-compressed.pdf` };
  }

  if (op === 'images-to-pdf') {
    const out = await PDFDocument.create();
    const margin = Number(options.margin ?? 24);
    const pagePreset = options.pageSize || 'fit';

    for (const file of files) {
      let embedded;
      if (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name)) {
        embedded = await out.embedJpg(file.bytes);
      } else if (file.type === 'image/png' || /\.png$/i.test(file.name)) {
        embedded = await out.embedPng(file.bytes);
      } else {
        // Convert WebP or other browser-decodable images to PNG via offscreen canvas
        const pngBytes = await rasterToPngBytes(file.bytes, file.type || 'image/webp');
        embedded = await out.embedPng(pngBytes);
      }

      const iw = embedded.width;
      const ih = embedded.height;
      let pw = iw + margin * 2;
      let ph = ih + margin * 2;
      if (pagePreset === 'a4') { pw = 595.28; ph = 841.89; }
      if (pagePreset === 'letter') { pw = 612; ph = 792; }
      if (options.orientation === 'landscape' && ph > pw) [pw, ph] = [ph, pw];
      if (options.orientation === 'portrait' && pw > ph) [pw, ph] = [ph, pw];

      const page = out.addPage([pw, ph]);
      const availW = Math.max(10, pw - margin * 2);
      const availH = Math.max(10, ph - margin * 2);
      const scale = Math.min(availW / iw, availH / ih, 1);
      const dw = iw * scale;
      const dh = ih * scale;
      page.drawImage(embedded, {
        x: (pw - dw) / 2,
        y: (ph - dh) / 2,
        width: dw,
        height: dh,
      });
    }
    const bytes = await out.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: 'images-bloodydocs.pdf' };
  }

  if (op === 'watermark') {
    const doc = await PDFDocument.load(files[0].bytes);
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const text = (options.text || 'CONFIDENTIAL').trim();
    const angle = Number(options.angle ?? 45);
    const opacity = Number(options.opacity ?? 0.22);
    const size = Number(options.size ?? 44);
    const color = hexToRgb01(options.color || '#f43f5e');

    for (const page of doc.getPages()) {
      const { width, height } = page.getSize();
      const tw = font.widthOfTextAtSize(text, size);
      if (options.tiled) {
        const stepX = Math.max(180, tw + 70);
        const stepY = 160;
        for (let x = -60; x < width + 80; x += stepX) {
          for (let y = 40; y < height + 80; y += stepY) {
            page.drawText(text, {
              x,
              y,
              size: Math.max(14, size * 0.65),
              font,
              color: rgb(color.r, color.g, color.b),
              opacity,
              rotate: degrees(angle),
            });
          }
        }
      } else {
        page.drawText(text, {
          x: (width - tw * Math.cos((angle * Math.PI) / 180)) / 2,
          y: (height - tw * Math.sin((angle * Math.PI) / 180)) / 2,
          size,
          font,
          color: rgb(color.r, color.g, color.b),
          opacity,
          rotate: degrees(angle),
        });
      }
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-watermarked.pdf` };
  }

  if (op === 'page-numbers') {
    const doc = await PDFDocument.load(files[0].bytes);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();
    const startAt = Number(options.startAt ?? 1);
    const total = pages.length + startAt - 1;
    const pos = options.position || 'bottom-center';
    const fmt = options.format || 'page-of';
    const size = Number(options.size ?? 11);
    const pad = 26;

    pages.forEach((page, i) => {
      const num = i + startAt;
      let label = `${num}`;
      if (fmt === 'page-of') label = `Page ${num} of ${total}`;
      if (fmt === 'slash') label = `${num} / ${total}`;

      const { width, height } = page.getSize();
      const tw = font.widthOfTextAtSize(label, size);
      const [v, h] = pos.split('-');
      const x = h === 'left' ? pad : h === 'right' ? width - tw - pad : (width - tw) / 2;
      const y = v === 'top' ? height - pad : v === 'middle' ? height / 2 : pad;

      page.drawText(label, {
        x,
        y,
        size,
        font,
        color: rgb(0.28, 0.28, 0.34),
      });
    });

    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-numbered.pdf` };
  }

  if (op === 'update-metadata' || op === 'sanitize') {
    const doc = await PDFDocument.load(files[0].bytes);
    if (op === 'sanitize') {
      doc.setTitle('');
      doc.setAuthor('');
      doc.setSubject('');
      doc.setKeywords([]);
      doc.setCreator('');
      doc.setProducer('');
      try {
        doc.getForm().flatten();
      } catch {
        // no AcroForm present
      }
      // Rebuild cleanly to drop orphan annotations/JS actions
      const clean = await PDFDocument.create();
      const copied = await clean.copyPages(doc, doc.getPageIndices());
      copied.forEach((p) => clean.addPage(p));
      const bytes = await clean.save({ useObjectStreams: true });
      return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-sanitized.pdf` };
    }

    doc.setTitle(options.title || '');
    doc.setAuthor(options.author || '');
    doc.setSubject(options.subject || '');
    doc.setKeywords((options.keywords || '').split(',').map((s) => s.trim()).filter(Boolean));
    doc.setProducer('BloodyDocs Studio');
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-metadata.pdf` };
  }

  throw new Error(`Unsupported operation: ${op}`);
}

async function rasterToPngBytes(bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext('2d').drawImage(bmp, 0, 0);
  const pngBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  return new Uint8Array(await pngBlob.arrayBuffer());
}

function stripExt(name = 'document.pdf') {
  return name.replace(/\.[^.]+$/, '');
}
