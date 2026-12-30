import { buildZipBytes, dataUrlToUint8Array } from './zip-writer.js';

let pdfLibPromise = null;
let pdfJsPromise = null;

export async function getPdfLib() {
  if (!pdfLibPromise) {
    pdfLibPromise = import('https://cdn.jsdelivr.net/npm/@cantoo/pdf-lib/+esm').catch(() => {
      pdfLibPromise = null;
      throw new Error('Could not load pdf-lib from CDN (offline). Compile bloodydocs.wasm for full offline support.');
    });
  }
  return pdfLibPromise;
}

export async function getPdfJs() {
  if (!pdfJsPromise) {
    pdfJsPromise = import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.min.mjs')
      .then((mod) => {
        mod.GlobalWorkerOptions.workerSrc =
          'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.8.69/build/pdf.worker.min.mjs';
        return mod;
      })
      .catch(() => {
        pdfJsPromise = null;
        throw new Error('Could not load PDF.js renderer (offline mode).');
      });
  }
  return pdfJsPromise;
}

/**
 * Pure zero-dependency PDF 1.7 sample generator (works 100% offline).
 */
export function generateSamplePdfBytes({
  title = 'BloodyDocs v2 Sample',
  subtitle = 'Local-First PDF Studio',
  pages = 3,
  variant = 'a',
}) {
  const enc = new TextEncoder();
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj('');
  const pagesId = addObj('');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const fontRegId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds = [];
  const esc = (s) => String(s).replace(/([\\()])/g, '\\$1');

  for (let i = 1; i <= pages; i++) {
    const extraLine =
      variant === 'b'
        ? `Revision v2 note: Contact security@bloodydocs.dev or +1-555-019-2834 for audit sign-off.`
        : `Revision v1 note: Contact team@bloodydocs.dev or +1-555-010-4400 for initial review.`;

    const stream = [
      '0.95 0.25 0.37 rg',
      '48 756 499 4 re f',
      '0.07 0.07 0.09 rg',
      'BT',
      `/F1 22 Tf 48 714 Td (${esc(title)}) Tj`,
      'ET',
      '0.35 0.35 0.42 rg',
      'BT',
      `/F2 12 Tf 48 688 Td (${esc(subtitle)}  |  Page ${i} of ${pages}) Tj`,
      'ET',
      '0.14 0.14 0.18 rg',
      'BT',
      `/F1 14 Tf 48 640 Td (Section ${i}. Executive Overview) Tj`,
      `/F2 11 Tf 0 -24 Td (Generated 100% locally inside your browser tab with zero server uploads.) Tj`,
      `0 -20 Td (${esc(extraLine)}) Tj`,
      `0 -20 Td (Try Merge, Split, Crop, e-Sign, Redact, Compare, N-Up, or PDF to Markdown.) Tj`,
      'ET',
    ].join('\n');

    const len = enc.encode(stream).byteLength;
    const contentId = addObj(`<< /Length ${len} >>\nstream\n${stream}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontBoldId} 0 R /F2 ${fontRegId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const infoId = addObj(`<< /Title (${esc(title)}) /Author (BloodyDocs Studio) /Producer (BloodyDocs v2 Local) >>`);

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
  for (const off of offsets) pushStr(`${String(off).padStart(10, '0')} 00000 n \n`);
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

export function quickInspectBytes(bytes) {
  const text = new TextDecoder('latin1').decode(bytes);
  const verMatch = text.match(/%PDF-(\d\.\d)/);
  const pageMatches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  const objMatches = text.match(/\bendobj\b/g);
  const pick = (key) => {
    const m = text.match(new RegExp(`\\/${key}\\s*\\(([^)\\r\\n]{0,160})\\)`));
    return m ? m[1] : '';
  };
  return {
    version: verMatch ? verMatch[1] : 'unknown',
    page_count: pageMatches ? pageMatches.length : 0,
    byte_size: bytes.byteLength,
    object_count: objMatches ? objMatches.length : 0,
    encrypted: /\/Encrypt\b/.test(text),
    has_metadata: /\/Metadata\b|\/Info\b/.test(text),
    has_forms: /\/AcroForm\b/.test(text),
    has_js: /\/JavaScript\b|\/JS\b/.test(text),
    title: pick('Title'),
    author: pick('Author'),
    subject: pick('Subject'),
    producer: pick('Producer'),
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

/**
 * Inspect existing AcroForm fields in a PDF using pdf-lib.
 */
export async function inspectFormFields(pdfBytes) {
  try {
    const { PDFDocument } = await getPdfLib();
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const form = doc.getForm();
    return form.getFields().map((f) => {
      const ctor = f.constructor?.name || 'PDFTextField';
      let kind = 'text';
      let value = '';
      if (ctor.includes('CheckBox')) {
        kind = 'checkbox';
        value = f.isChecked();
      } else if (ctor.includes('Dropdown') || ctor.includes('OptionList')) {
        kind = 'dropdown';
        value = (f.getSelected?.() || [])[0] || '';
      } else if (typeof f.getText === 'function') {
        value = f.getText() || '';
      }
      return {
        name: f.getName(),
        kind,
        value,
        options: typeof f.getOptions === 'function' ? f.getOptions() : [],
      };
    });
  } catch {
    return [];
  }
}

function hexToRgb01(hex) {
  const c = (hex || '#f43f5e').replace('#', '');
  const n = parseInt(c.length === 3 ? c.split('').map((x) => x + x).join('') : c, 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

function computeLineDiff(linesA, linesB) {
  // LCS dynamic programming for clean, readable line-by-line diffs (capped for instant speed)
  const a = linesA.slice(0, 400);
  const b = linesB.slice(0, 400);
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const hunks = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      hunks.push({ type: 'same', text: a[i] });
      unchanged++;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      hunks.push({ type: 'del', text: a[i] });
      removed++;
      i++;
    } else {
      hunks.push({ type: 'add', text: b[j] });
      added++;
      j++;
    }
  }
  while (i < m) { hunks.push({ type: 'del', text: a[i++] }); removed++; }
  while (j < n) { hunks.push({ type: 'add', text: b[j++] }); added++; }
  return { hunks, added, removed, unchanged };
}

async function extractLinesPerPage(bytes) {
  try {
    const pdfjs = await getPdfJs();
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      // Group text items into visual lines by Y coordinate
      const byY = [];
      for (const item of tc.items) {
        if (!item.str || !item.str.trim()) continue;
        const y = Math.round(item.transform?.[5] || 0);
        const fontSize = Math.round(Math.abs(item.transform?.[0] || item.height || 11));
        let row = byY.find((r) => Math.abs(r.y - y) <= 4);
        if (!row) {
          row = { y, maxFont: fontSize, parts: [] };
          byY.push(row);
        }
        row.maxFont = Math.max(row.maxFont, fontSize);
        row.parts.push({ x: item.transform?.[4] || 0, str: item.str });
      }
      byY.sort((a, b) => b.y - a.y);
      const lines = byY.map((r) => ({
        fontSize: r.maxFont,
        text: r.parts
          .sort((p1, p2) => p1.x - p2.x)
          .map((p) => p.str)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim(),
      }));
      pages.push({ page: i, lines });
    }
    return pages;
  } catch {
    const raw = new TextDecoder('latin1').decode(bytes);
    const matches = [...raw.matchAll(/\(([^()]{2,200})\)\s*Tj/g)].map((m) => ({
      fontSize: 12,
      text: m[1].replace(/\\([()])/g, '$1'),
    }));
    return [{ page: 1, lines: matches }];
  }
}

export async function execute(op, { files = [], options = {} }) {
  // ---- INSPECT ----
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
    } catch {}
    return { kind: 'inspect', report: base };
  }

  // ---- PDF TO IMAGES (+ ZIP) ----
  if (op === 'pdf-to-images') {
    const pdfjs = await getPdfJs();
    const doc = await pdfjs.getDocument({ data: files[0].bytes.slice() }).promise;
    const format = options.format === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const ext = format === 'image/jpeg' ? 'jpg' : 'png';
    const scale = Number(options.scale || 2);
    const images = [];
    const zipEntries = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      const dataUrl = canvas.toDataURL(format, 0.92);
      const filename = `${stripExt(files[0].name)}-page-${i}.${ext}`;
      images.push({ page: i, dataUrl, filename });
      zipEntries.push({ name: filename, data: dataUrlToUint8Array(dataUrl) });
    }
    return {
      kind: 'images',
      images,
      zipBytes: buildZipBytes(zipEntries),
      zipFilename: `${stripExt(files[0].name)}-images.zip`,
    };
  }

  // ---- EXTRACT TEXT ----
  if (op === 'extract-text') {
    const pages = await extractLinesPerPage(files[0].bytes);
    const text = pages
      .map((p) => `--- Page ${p.page} ---\n${p.lines.map((l) => l.text).join('\n')}`)
      .join('\n\n');
    return { kind: 'text', text, filename: `${stripExt(files[0].name)}.txt` };
  }

  // ---- PDF TO MARKDOWN (LLM-Ready) ----
  if (op === 'pdf-to-markdown') {
    const pages = await extractLinesPerPage(files[0].bytes);
    const allSizes = pages.flatMap((p) => p.lines.map((l) => l.fontSize)).filter(Boolean);
    const medianSize = allSizes.length
      ? allSizes.sort((a, b) => a - b)[Math.floor(allSizes.length / 2)]
      : 12;

    const mdBlocks = [];
    if (options.includeFrontmatter) {
      mdBlocks.push(
        `---\nsource: "${files[0].name}"\npages: ${pages.length}\nconverted_by: "BloodyDocs v2"\n---`
      );
    }

    for (const p of pages) {
      if (options.includePageBreaks && p.page > 1) {
        mdBlocks.push(`\n---\n<!-- Page ${p.page} -->`);
      }
      for (const line of p.lines) {
        if (!line.text) continue;
        if (line.fontSize >= medianSize + 7) {
          mdBlocks.push(`# ${line.text}`);
        } else if (line.fontSize >= medianSize + 3) {
          mdBlocks.push(`## ${line.text}`);
        } else if (/^[-•*]\s+/.test(line.text)) {
          mdBlocks.push(`- ${line.text.replace(/^[-•*]\s+/, '')}`);
        } else {
          mdBlocks.push(line.text);
        }
      }
    }
    return {
      kind: 'text',
      isMarkdown: true,
      text: mdBlocks.join('\n\n'),
      filename: `${stripExt(files[0].name)}.md`,
    };
  }

  // ---- COMPARE PDF (Visual + Text Diff) ----
  if (op === 'compare') {
    if (files.length < 2) throw new Error('Load two PDF files (Version A and Version B) to compare.');
    const [pagesA, pagesB] = await Promise.all([
      extractLinesPerPage(files[0].bytes),
      extractLinesPerPage(files[1].bytes),
    ]);
    const linesA = pagesA.flatMap((p) => [`[Page ${p.page}]`, ...p.lines.map((l) => l.text)]);
    const linesB = pagesB.flatMap((p) => [`[Page ${p.page}]`, ...p.lines.map((l) => l.text)]);
    const diff = computeLineDiff(linesA, linesB);
    return {
      kind: 'compare',
      diff,
      metaA: { name: files[0].name, pages: pagesA.length, bytes: files[0].size },
      metaB: { name: files[1].name, pages: pagesB.length, bytes: files[1].size },
    };
  }

  // ---- HTML / MARKDOWN TO PDF ----
  if (op === 'html-to-pdf') {
    const { PDFDocument, StandardFonts, rgb } = await getPdfLib();
    const sourceText =
      options.sourceText ||
      (files[0] ? new TextDecoder().decode(files[0].bytes) : '# BloodyDocs Document\n\nWrite Markdown or HTML to export.');
    const plainLines = htmlOrMarkdownToLines(sourceText);

    const doc = await PDFDocument.create();
    const fontReg = await doc.embedFont(StandardFonts.Helvetica);
    const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
    const fontMono = await doc.embedFont(StandardFonts.Courier);

    const [pw, ph] = options.pageSize === 'letter' ? [612, 792] : [595.28, 841.89];
    const margin = Number(options.margin ?? 48);
    let page = doc.addPage([pw, ph]);
    let y = ph - margin;

    const ensureSpace = (needed) => {
      if (y - needed < margin) {
        page = doc.addPage([pw, ph]);
        y = ph - margin;
      }
    };

    for (const block of plainLines) {
      const font = block.kind === 'code' ? fontMono : block.kind.startsWith('h') ? fontBold : fontReg;
      const size = block.kind === 'h1' ? 20 : block.kind === 'h2' ? 15 : block.kind === 'h3' ? 13 : 11;
      const lineHeight = size * 1.45;
      const wrapped = wrapTextToWidth(block.text, font, size, pw - margin * 2);
      if (block.kind.startsWith('h')) y -= 6;
      for (const ln of wrapped) {
        ensureSpace(lineHeight);
        page.drawText(ln, {
          x: margin + (block.kind === 'li' ? 12 : 0),
          y: y - size,
          size,
          font,
          color: block.kind === 'h1' ? rgb(0.88, 0.11, 0.28) : rgb(0.1, 0.11, 0.14),
        });
        y -= lineHeight;
      }
      y -= 5;
    }

    doc.setProducer('BloodyDocs v2 HTML/MD Engine');
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: options.filename || 'document-from-markdown.pdf' };
  }

  // ---- REPAIR PDF ----
  if (op === 'repair') {
    const raw = files[0].bytes;
    const latin = new TextDecoder('latin1').decode(raw);
    const headerIdx = latin.indexOf('%PDF-');
    if (headerIdx < 0) throw new Error('No %PDF- header found anywhere in file.');
    const eofIdx = latin.lastIndexOf('%%EOF');
    const endPos = eofIdx >= 0 ? eofIdx + 5 : raw.byteLength;
    const trimmed = raw.slice(headerIdx, endPos);
    const notes = [];
    if (headerIdx > 0) notes.push(`Trimmed ${headerIdx} corrupt leading bytes before %PDF- header.`);
    if (endPos < raw.byteLength) notes.push(`Removed ${raw.byteLength - endPos} trailing bytes after %%EOF.`);

    try {
      const { PDFDocument } = await getPdfLib();
      const src = await PDFDocument.load(trimmed, { ignoreEncryption: true, updateMetadata: false });
      const clean = await PDFDocument.create();
      const copied = await clean.copyPages(src, src.getPageIndices());
      copied.forEach((p) => clean.addPage(p));
      clean.setProducer('BloodyDocs v2 Repair Engine');
      const bytes = await clean.save({ useObjectStreams: true });
      notes.push(`Rebuilt clean PDF 1.7 xref table with ${copied.length} recovered page(s).`);
      return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-repaired.pdf`, notes };
    } catch {
      notes.push('Saved structurally trimmed stream (partial recovery).');
      return { kind: 'pdf', bytes: trimmed, filename: `${stripExt(files[0].name)}-repaired.pdf`, notes };
    }
  }

  // ---- REDACT PDF (Destructive Pixel Burn-In + Optional Regex Auto-Match) ----
  if (op === 'redact') {
    const boxes = [...(options.boxes || [])];
    const pdfjs = await getPdfJs();
    const { PDFDocument } = await getPdfLib();
    const srcJs = await pdfjs.getDocument({ data: files[0].bytes.slice() }).promise;

    // Auto-find regex matches (emails / phones / custom pattern) on every page
    const regexPatterns = [];
    if (options.redactEmails) regexPatterns.push(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
    if (options.redactPhones) regexPatterns.push(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/g);
    if (options.customKeyword && options.customKeyword.trim()) {
      const escaped = options.customKeyword.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      regexPatterns.push(new RegExp(escaped, 'gi'));
    }

    const out = await PDFDocument.create();
    let burnedCount = 0;

    for (let pNum = 1; pNum <= srcJs.numPages; pNum++) {
      const page = await srcJs.getPage(pNum);
      const baseVp = page.getViewport({ scale: 1 });
      const pageBoxes = boxes.filter((b) => b.page === pNum);

      if (regexPatterns.length) {
        const tc = await page.getTextContent();
        for (const item of tc.items) {
          if (!item.str) continue;
          const hit = regexPatterns.some((rx) => {
            rx.lastIndex = 0;
            return rx.test(item.str);
          });
          if (hit) {
            const x = item.transform?.[4] || 0;
            const y = item.transform?.[5] || 0;
            const w = Math.max(20, item.width || item.str.length * 6);
            const h = Math.max(12, Math.abs(item.height || item.transform?.[0] || 12) * 1.25);
            pageBoxes.push({
              page: pNum,
              xPct: x / baseVp.width,
              yPct: (baseVp.height - y - h) / baseVp.height,
              wPct: w / baseVp.width,
              hPct: h / baseVp.height,
            });
          }
        }
      }

      // Render page at 2x DPI and permanently paint black redaction boxes into pixels
      const renderScale = 2;
      const vp = page.getViewport({ scale: renderScale });
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      ctx.fillStyle = '#09090b';
      for (const b of pageBoxes) {
        ctx.fillRect(b.xPct * vp.width, b.yPct * vp.height, b.wPct * vp.width, b.hPct * vp.height);
        burnedCount++;
      }

      const jpgDataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const embedded = await out.embedJpg(dataUrlToUint8Array(jpgDataUrl));
      const newPage = out.addPage([baseVp.width, baseVp.height]);
      newPage.drawImage(embedded, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });
    }

    const bytes = await out.save({ useObjectStreams: true });
    return {
      kind: 'pdf',
      bytes,
      filename: `${stripExt(files[0].name)}-redacted.pdf`,
      notes: [`Permanently burned ${burnedCount} redaction region(s) into rasterized pixels (non-recoverable).`],
    };
  }

  // ---- PDF-LIB POWERED OPERATIONS ----
  const { PDFDocument, StandardFonts, rgb, degrees } = await getPdfLib();

  if (op === 'merge') {
    const out = await PDFDocument.create();
    for (const file of files) {
      const src = await PDFDocument.load(file.bytes);
      const copied = await out.copyPages(src, src.getPageIndices());
      copied.forEach((p) => out.addPage(p));
    }
    out.setProducer('BloodyDocs v2 Studio');
    const bytes = await out.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: options.filename || 'merged-bloodydocs.pdf' };
  }

  if (op === 'split') {
    const src = await PDFDocument.load(files[0].bytes);
    const total = src.getPageCount();
    const mode = options.mode || 'range';

    if (mode === 'range') {
      const indices = parsePageRangeSpec(options.range, total);
      const out = await PDFDocument.create();
      const copied = await out.copyPages(src, indices);
      copied.forEach((p) => out.addPage(p));
      const bytes = await out.save({ useObjectStreams: true });
      return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-extracted.pdf` };
    }

    const chunkSize = mode === 'burst' ? 1 : Math.max(1, Number(options.chunkSize || 2));
    const zipEntries = [];
    let partIdx = 1;
    for (let start = 0; start < total; start += chunkSize) {
      const end = Math.min(total, start + chunkSize);
      const sliceIndices = Array.from({ length: end - start }, (_, k) => start + k);
      const partDoc = await PDFDocument.create();
      const copied = await partDoc.copyPages(src, sliceIndices);
      copied.forEach((p) => partDoc.addPage(p));
      const partBytes = await partDoc.save({ useObjectStreams: true });
      const suffix = chunkSize === 1 ? `page-${start + 1}` : `part-${partIdx}_p${start + 1}-${end}`;
      zipEntries.push({ name: `${stripExt(files[0].name)}-${suffix}.pdf`, data: partBytes });
      partIdx++;
    }
    const zipBytes = buildZipBytes(zipEntries);
    return {
      kind: 'zip',
      zipBytes,
      bytes: zipBytes,
      fileCount: zipEntries.length,
      filename: `${stripExt(files[0].name)}-split-${zipEntries.length}files.zip`,
    };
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
      if (extra) page.setRotation(degrees(((page.getRotation().angle || 0) + extra) % 360));
      out.addPage(page);
    });
    const bytes = await out.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-organized.pdf` };
  }

  if (op === 'nup') {
    const src = await PDFDocument.load(files[0].bytes);
    const out = await PDFDocument.create();
    const layout = options.layout || '2up';
    const [cols, rows] =
      layout === '1up' ? [1, 1] : layout === '4up' ? [2, 2] : layout === '6up' ? [3, 2] : [2, 1];
    const [baseW, baseH] = options.pageSize === 'letter' ? [612, 792] : [595.28, 841.89];
    const landscape = layout === '2up' || layout === '6up' || options.orientation === 'landscape';
    const sheetW = landscape ? Math.max(baseW, baseH) : Math.min(baseW, baseH);
    const sheetH = landscape ? Math.min(baseW, baseH) : Math.max(baseW, baseH);
    const margin = Number(options.margin ?? 20);
    const gutter = 12;
    const perSheet = cols * rows;

    const embeddedPages = await out.embedPages(src.getPages());
    for (let i = 0; i < embeddedPages.length; i += perSheet) {
      const sheet = out.addPage([sheetW, sheetH]);
      const cellW = (sheetW - margin * 2 - gutter * (cols - 1)) / cols;
      const cellH = (sheetH - margin * 2 - gutter * (rows - 1)) / rows;

      for (let slot = 0; slot < perSheet && i + slot < embeddedPages.length; slot++) {
        const ep = embeddedPages[i + slot];
        const col = slot % cols;
        const row = Math.floor(slot / cols);
        const scale = Math.min(cellW / ep.width, cellH / ep.height);
        const drawW = ep.width * scale;
        const drawH = ep.height * scale;
        const cellX = margin + col * (cellW + gutter);
        const cellY = margin + (rows - 1 - row) * (cellH + gutter);
        const x = cellX + (cellW - drawW) / 2;
        const y = cellY + (cellH - drawH) / 2;

        sheet.drawPage(ep, { x, y, width: drawW, height: drawH });
        if (options.drawBorders) {
          sheet.drawRectangle({
            x,
            y,
            width: drawW,
            height: drawH,
            borderColor: rgb(0.75, 0.77, 0.82),
            borderWidth: 0.75,
          });
        }
      }
    }
    const bytes = await out.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-${layout}.pdf` };
  }

  if (op === 'crop') {
    const doc = await PDFDocument.load(files[0].bytes);
    const indices = parsePageRangeSpec(options.range, doc.getPageCount());
    const top = Math.max(0, Number(options.top || 0));
    const right = Math.max(0, Number(options.right || 0));
    const bottom = Math.max(0, Number(options.bottom || 0));
    const left = Math.max(0, Number(options.left || 0));

    const pages = doc.getPages();
    for (const idx of indices) {
      const p = pages[idx];
      const { width, height } = p.getSize();
      const nw = width - left - right;
      const nh = height - top - bottom;
      if (nw < 24 || nh < 24) throw new Error('Crop margins exceed the page dimensions.');
      p.setCropBox(left, bottom, nw, nh);
      p.setMediaBox(left, bottom, nw, nh);
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-cropped.pdf` };
  }

  if (op === 'rotate') {
    const doc = await PDFDocument.load(files[0].bytes);
    const delta = Number(options.angle || 90);
    const indices = parsePageRangeSpec(options.range, doc.getPageCount());
    const pages = doc.getPages();
    for (const idx of indices) {
      pages[idx].setRotation(degrees(((pages[idx].getRotation().angle || 0) + delta) % 360));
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
      out.setTitle(''); out.setAuthor(''); out.setSubject(''); out.setCreator(''); out.setProducer('');
    }
    const bytes = await out.save({ useObjectStreams: true, objectsPerTick: 100 });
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
        embedded = await out.embedPng(await rasterToPngBytes(file.bytes, file.type || 'image/webp'));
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
      const scale = Math.min(Math.max(10, pw - margin * 2) / iw, Math.max(10, ph - margin * 2) / ih, 1);
      page.drawImage(embedded, {
        x: (pw - iw * scale) / 2,
        y: (ph - ih * scale) / 2,
        width: iw * scale,
        height: ih * scale,
      });
    }
    const bytes = await out.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: 'images-bloodydocs.pdf' };
  }

  if (op === 'watermark') {
    const doc = await PDFDocument.load(files[0].bytes);
    const opacity = Number(options.opacity ?? 0.22);
    const angle = Number(options.angle ?? 45);

    if (options.mode === 'image' && options.logoBytes) {
      const embedded =
        options.logoType === 'image/jpeg'
          ? await doc.embedJpg(options.logoBytes)
          : await doc.embedPng(options.logoBytes);
      const scalePct = Number(options.logoScale ?? 0.28);
      for (const page of doc.getPages()) {
        const { width, height } = page.getSize();
        const targetW = width * scalePct;
        const targetH = (embedded.height / embedded.width) * targetW;
        page.drawImage(embedded, {
          x: (width - targetW) / 2,
          y: (height - targetH) / 2,
          width: targetW,
          height: targetH,
          opacity,
          rotate: degrees(angle),
        });
      }
    } else {
      const font = await doc.embedFont(StandardFonts.HelveticaBold);
      const text = (options.text || 'CONFIDENTIAL').trim();
      const size = Number(options.size ?? 44);
      const color = hexToRgb01(options.color || '#f43f5e');
      for (const page of doc.getPages()) {
        const { width, height } = page.getSize();
        const tw = font.widthOfTextAtSize(text, size);
        if (options.tiled) {
          const stepX = Math.max(180, tw + 70);
          for (let x = -60; x < width + 80; x += stepX) {
            for (let y = 40; y < height + 80; y += 160) {
              page.drawText(text, {
                x, y, size: Math.max(14, size * 0.65), font,
                color: rgb(color.r, color.g, color.b), opacity, rotate: degrees(angle),
              });
            }
          }
        } else {
          page.drawText(text, {
            x: (width - tw * Math.cos((angle * Math.PI) / 180)) / 2,
            y: (height - tw * Math.sin((angle * Math.PI) / 180)) / 2,
            size, font, color: rgb(color.r, color.g, color.b), opacity, rotate: degrees(angle),
          });
        }
      }
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-watermarked.pdf` };
  }

  if (op === 'sign') {
    if (!options.signatureDataUrl) throw new Error('Draw, type, or upload a signature first.');
    const doc = await PDFDocument.load(files[0].bytes);
    const sigPng = await doc.embedPng(dataUrlToUint8Array(options.signatureDataUrl));
    const placements = options.placements?.length
      ? options.placements
      : [{ page: 1, xPct: 0.62, yPct: 0.78, wPct: 0.28 }];
    const pages = doc.getPages();

    for (const pl of placements) {
      const targetPages = options.allPages ? pages : [pages[Math.max(0, (pl.page || 1) - 1)]].filter(Boolean);
      for (const page of targetPages) {
        const { width, height } = page.getSize();
        const w = width * (pl.wPct || 0.26);
        const h = (sigPng.height / sigPng.width) * w;
        const x = width * pl.xPct;
        const y = height - height * pl.yPct - h;
        page.drawImage(sigPng, { x, y, width: w, height: h });
      }
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-signed.pdf` };
  }

  if (op === 'edit') {
    const doc = await PDFDocument.load(files[0].bytes);
    const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
    const fontReg = await doc.embedFont(StandardFonts.Helvetica);
    const items = options.annotations || [];
    if (!items.length) throw new Error('Click on the live PDF page preview to place at least one annotation.');
    const pages = doc.getPages();

    for (const it of items) {
      const page = pages[Math.max(0, (it.page || 1) - 1)];
      if (!page) continue;
      const { width, height } = page.getSize();
      const x = width * it.xPct;
      const y = height - height * it.yPct;
      const col = hexToRgb01(it.color || '#f43f5e');

      if (it.kind === 'highlight') {
        page.drawRectangle({
          x, y: y - 16, width: width * (it.wPct || 0.28), height: 18,
          color: rgb(0.98, 0.8, 0.08), opacity: 0.36,
        });
      } else if (it.kind === 'rect') {
        page.drawRectangle({
          x, y: y - 48, width: width * (it.wPct || 0.24), height: 48,
          borderColor: rgb(col.r, col.g, col.b), borderWidth: 2,
        });
      } else if (it.kind === 'stamp') {
        const txt = it.text || 'APPROVED';
        const tw = fontBold.widthOfTextAtSize(txt, 14) + 18;
        page.drawRectangle({
          x, y: y - 24, width: tw, height: 26,
          borderColor: rgb(col.r, col.g, col.b), borderWidth: 2,
          color: rgb(col.r, col.g, col.b), opacity: 0.12,
        });
        page.drawText(txt, { x: x + 9, y: y - 16, size: 14, font: fontBold, color: rgb(col.r, col.g, col.b) });
      } else {
        page.drawText(it.text || 'Note', {
          x, y: y - 14, size: Number(it.size || 13), font: fontReg, color: rgb(col.r, col.g, col.b),
        });
      }
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-annotated.pdf` };
  }

  if (op === 'forms') {
    const doc = await PDFDocument.load(files[0].bytes);
    const form = doc.getForm();

    // Update existing detected fields
    for (const entry of options.filledFields || []) {
      try {
        if (entry.kind === 'checkbox') {
          const cb = form.getCheckBox(entry.name);
          entry.value ? cb.check() : cb.uncheck();
        } else if (entry.kind === 'dropdown') {
          form.getDropdown(entry.name).select(String(entry.value || ''));
        } else {
          form.getTextField(entry.name).setText(String(entry.value || ''));
        }
      } catch {}
    }

    // Add newly created interactive form fields
    const pages = doc.getPages();
    for (const nf of options.newFields || []) {
      const page = pages[Math.max(0, (nf.page || 1) - 1)] || pages[0];
      const { width, height } = page.getSize();
      const x = Number(nf.x ?? 56);
      const y = height - Number(nf.y ?? 140);
      if (nf.kind === 'checkbox') {
        const cb = form.createCheckBox(nf.name);
        cb.addToPage(page, { x, y, width: 16, height: 16 });
      } else {
        const tf = form.createTextField(nf.name);
        tf.setText(nf.defaultValue || '');
        tf.addToPage(page, { x, y, width: Math.min(240, width - x - 32), height: 22 });
      }
    }

    if (options.flattenOnSave) {
      try { form.flatten(); } catch {}
    }
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-form.pdf` };
  }

  if (op === 'page-numbers') {
    const doc = await PDFDocument.load(files[0].bytes);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();
    const startAt = Number(options.startAt ?? 1);
    const total = pages.length + startAt - 1;
    const pos = options.position || 'bottom-center';
    const fmt = options.format || 'page-of';
    const prefix = options.prefix || '';
    const size = Number(options.size ?? 11);
    const pad = 26;

    pages.forEach((page, i) => {
      const num = i + startAt;
      let label = `${prefix}${num}`;
      if (fmt === 'page-of') label = `${prefix}Page ${num} of ${total}`;
      if (fmt === 'slash') label = `${prefix}${num} / ${total}`;
      const { width, height } = page.getSize();
      const tw = font.widthOfTextAtSize(label, size);
      const [v, h] = pos.split('-');
      const x = h === 'left' ? pad : h === 'right' ? width - tw - pad : (width - tw) / 2;
      const y = v === 'top' ? height - pad : v === 'middle' ? height / 2 : pad;
      page.drawText(label, { x, y, size, font, color: rgb(0.28, 0.28, 0.34) });
    });
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-numbered.pdf` };
  }

  if (op === 'update-metadata' || op === 'sanitize') {
    const doc = await PDFDocument.load(files[0].bytes);
    if (op === 'sanitize') {
      doc.setTitle(''); doc.setAuthor(''); doc.setSubject(''); doc.setKeywords([]); doc.setCreator(''); doc.setProducer('');
      try { doc.getForm().flatten(); } catch {}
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
    doc.setProducer('BloodyDocs v2 Studio');
    const bytes = await doc.save({ useObjectStreams: true });
    return { kind: 'pdf', bytes, filename: `${stripExt(files[0].name)}-metadata.pdf` };
  }

  if (op === 'protect' || op === 'unlock' || op === 'remove-pages' || op === 'extract-pages' || op === 'pdf-to-word' || op === 'pdf-to-powerpoint' || op === 'pdf-to-excel' || op === 'pdfa' || op === 'flatten' || op === 'grayscale' || op === 'word-to-pdf' || op === 'powerpoint-to-pdf' || op === 'excel-to-pdf') {
    const tools = await import('./new-tools.js');
    const name = files[0]?.name || 'document.pdf';
    if (op === 'protect') return { kind: 'pdf', ...(await tools.protectPdf(files[0].bytes, options)), filename: `${stripExt(name)}-protected.pdf` };
    if (op === 'unlock') return { kind: 'pdf', ...(await tools.unlockPdf(files[0].bytes, options)), filename: `${stripExt(name)}-unlocked.pdf` };
    if (op === 'remove-pages') return { kind: 'pdf', ...(await tools.removePages(files[0].bytes, options)), filename: `${stripExt(name)}-removed.pdf` };
    if (op === 'extract-pages') return { kind: 'pdf', ...(await tools.extractPages(files[0].bytes, options)), filename: `${stripExt(name)}-extracted.pdf` };
    if (op === 'pdf-to-word') return { ...(await tools.pdfToDocx(files[0].bytes)), filename: `${stripExt(name)}.docx` };
    if (op === 'pdf-to-powerpoint') return { ...(await tools.pdfToPptx(files[0].bytes)), filename: `${stripExt(name)}.pptx` };
    if (op === 'pdf-to-excel') return { ...(await tools.pdfToXlsx(files[0].bytes)), filename: `${stripExt(name)}.xlsx` };
    if (op === 'pdfa') return { kind: 'pdf', ...(await tools.pdfToPdfa(files[0].bytes)), filename: `${stripExt(name)}-pdfa.pdf` };
    if (op === 'flatten') return { kind: 'pdf', ...(await tools.flattenPdf(files[0].bytes)), filename: `${stripExt(name)}-flattened.pdf` };
    if (op === 'grayscale') return { kind: 'pdf', ...(await tools.grayscalePdf(files[0].bytes)), filename: `${stripExt(name)}-grayscale.pdf` };
    if (op === 'word-to-pdf' || op === 'powerpoint-to-pdf' || op === 'excel-to-pdf') {
      return { kind: 'pdf', ...(await tools.officeToPdf(files[0].bytes, name)), filename: `${stripExt(name)}.pdf` };
    }
  }

  throw new Error(`Unsupported operation: ${op}`);
}

function htmlOrMarkdownToLines(src) {
  const cleaned = src
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<h1[^>]*>(.*?)<\/h1>/gi, '# $1\n')
    .replace(/<h2[^>]*>(.*?)<\/h2>/gi, '## $1\n')
    .replace(/<h3[^>]*>(.*?)<\/h3>/gi, '### $1\n')
    .replace(/<li[^>]*>(.*?)<\/li>/gi, '- $1\n')
    .replace(/<\/(p|div|tr|br)>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  const out = [];
  for (const raw of cleaned.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('### ')) out.push({ kind: 'h3', text: line.slice(4) });
    else if (line.startsWith('## ')) out.push({ kind: 'h2', text: line.slice(3) });
    else if (line.startsWith('# ')) out.push({ kind: 'h1', text: line.slice(2) });
    else if (line.startsWith('- ') || line.startsWith('* ')) out.push({ kind: 'li', text: `• ${line.slice(2)}` });
    else if (line.startsWith('```')) continue;
    else out.push({ kind: 'p', text: line.replace(/[*_`]/g, '') });
  }
  return out.length ? out : [{ kind: 'p', text: 'Empty document' }];
}

function wrapTextToWidth(text, font, size, maxWidth) {
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= maxWidth) {
      cur = next;
    } else {
      if (cur) lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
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
