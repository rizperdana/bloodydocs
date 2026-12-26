/**
 * Live page previews rendered inside the studio for every tool.
 * - PDF pages render through PDF.js (pdf-preview.js) with a thumbnail strip + main page.
 * - Watermark and Page Numbers draw a live overlay that mirrors the engine output.
 * - Split / Rotate let the user toggle pages by clicking real thumbnails.
 * - Organize shows real page thumbnails with rotate / exclude / reorder controls.
 * - Result panel previews the produced PDF before download.
 */
import { getPageThumb, peekPageThumb, peekPageMeta, getNumPages, isPdfFile } from './pdf-preview.js';
import { parsePageRangeSpec } from './pdf-fallback-engine.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const objectUrls = new WeakMap();
function imageUrl(file) {
  if (!objectUrls.has(file)) {
    objectUrls.set(file, URL.createObjectURL(new Blob([file.bytes], { type: file.type || 'image/png' })));
  }
  return objectUrls.get(file);
}

// ---------------------------------------------------------
// Range spec helpers (kept in sync with the engines)
// ---------------------------------------------------------
export function selectedIndices(spec, total) {
  try {
    return new Set(parsePageRangeSpec(spec, total));
  } catch {
    return new Set();
  }
}

function specFromIndices(indices, total) {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  if (!sorted.length) return '0';
  if (total > 0 && sorted.length === total) return '';
  const parts = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
      continue;
    }
    parts.push(start === prev ? `${start + 1}` : `${start + 1}-${prev + 1}`);
    start = prev = sorted[i];
  }
  parts.push(start === prev ? `${start + 1}` : `${start + 1}-${prev + 1}`);
  return parts.join(',');
}

export function togglePageInSpec(spec, page0, total, defaultAll = true) {
  let cur = selectedIndices(spec, total);
  if (!String(spec || '').trim() && defaultAll) cur = new Set(Array.from({ length: total }, (_, i) => i));
  if (cur.has(page0)) cur.delete(page0);
  else cur.add(page0);
  if (!cur.size) return ''; // fall back to all pages
  return specFromIndices([...cur], total);
}

function rotationFor(tool, options, pageIndex0, total, pagePlanMap) {
  if (tool.id === 'rotate') {
    const sel = selectedIndices(options.range, total);
    const isSel = !String(options.range || '').trim() || sel.has(pageIndex0);
    return isSel ? Number(options.angle || 0) : 0;
  }
  if (tool.id === 'organize' && pagePlanMap) {
    const p = pagePlanMap.get(pageIndex0);
    return p ? p.rotation || 0 : 0;
  }
  return 0;
}

// ---------------------------------------------------------
// Preview entries
// ---------------------------------------------------------
function buildEntries(state, tool) {
  const files = state.files || [];
  if (!files.length) return [];
  const total0 = files[0].previewPages || files[0].meta?.page_count || 0;
  if (tool.id === 'merge') {
    const out = [];
    files.forEach((f, fi) => {
      const n = f.previewPages || f.meta?.page_count || 0;
      for (let p = 1; p <= n; p++) out.push({ fileIdx: fi, file: f, page: p, rotation: 0, group: fi });
    });
    return out;
  }
  if (tool.id === 'organize') {
    const entries = [];
    (state.pagePlan || []).forEach((p, pos) => {
      entries.push({
        fileIdx: 0,
        file: files[0],
        page: p.index + 1,
        rotation: p.rotation || 0,
        excluded: p.excluded,
        pos,
      });
    });
    if (entries.length) return entries;
  }
  const out = [];
  for (let p = 1; p <= total0; p++) {
    out.push({
      fileIdx: 0,
      file: files[0],
      page: p,
      rotation: rotationFor(tool, state.options || {}, p - 1, total0, null),
    });
  }
  return out;
}

function currentEntry(entries, previewKey) {
  if (!entries.length) return null;
  if (previewKey) {
    const [fi, pg] = String(previewKey).split(':').map(Number);
    const hit = entries.find((e) => e.fileIdx === fi && e.page === pg);
    if (hit) return hit;
  }
  return entries[0];
}

// ---------------------------------------------------------
// Sync markup (uses cached thumbs when available)
// ---------------------------------------------------------
export function renderPreviewPanel(state, tool) {
  const files = state.files || [];
  if (!files.length) return '';

  if (tool.id === 'images-to-pdf') {
    return `
      <div class="pv-panel" id="pv-panel" data-pv-tool="${tool.id}">
        <div class="pv-head">
          <span class="pv-head-title">Live Preview</span>
          <span class="pv-head-meta mono">${files.length} image${files.length === 1 ? '' : 's'}</span>
        </div>
        <div class="pv-image-grid">
          ${files
            .map(
              (f, i) => `
            <div class="pv-image-card">
              <img class="pv-image" data-pv-image="${i}" src="${imageUrl(f)}" alt="${esc(f.name)}" />
              <div class="pv-image-name mono">${i + 1} · ${esc(f.name)}</div>
            </div>`
            )
            .join('')}
        </div>
      </div>`;
  }

  if (!isPdfFile(files[0])) return '';

  const entries = buildEntries(state, tool);
  if (!entries.length) return '';
  const cur = currentEntry(entries, state.previewKey);
  const total = files[0].previewPages || files[0].meta?.page_count || entries.length;
  const selected = tool.id === 'split' || tool.id === 'rotate' ? selectedIndices(state.options?.range, files[0].previewPages || total) : null;
  const allSelected = selected && !String(state.options?.range || '').trim();

  const mainRot = cur ? cur.rotation : 0;
  const mainSrc = peekPageThumb(cur.file, cur.page, 420, mainRot) || '';

  return `
    <div class="pv-panel" id="pv-panel" data-pv-tool="${tool.id}">
      <div class="pv-head">
        <span class="pv-head-title">${tool.id === 'organize' ? 'Actual Page Preview' : 'Live Preview'}</span>
        <span class="pv-head-meta mono" id="pv-page-label">Page ${cur ? cur.page : 1} of ${total}${cur?.excluded ? ' · excluded' : ''}${
          selected ? (allSelected ? ' · all pages selected' : ` · ${selected.size} selected`) : ''
        }</span>
        <button type="button" class="btn btn-ghost btn-sm pv-zoom-btn" id="pv-zoom-btn" title="Open full-size preview">Zoom</button>
      </div>
      <div class="pv-main">
        <div class="pv-sheet" id="pv-sheet">
          ${mainSrc ? `<img class="pv-main-img" id="pv-main-img" data-pv-main data-file="${cur.fileIdx}" data-page="${cur.page}" data-rot="${mainRot}" data-width="420" src="${mainSrc}" alt="Page ${cur.page} preview" />` : `<img class="pv-main-img" id="pv-main-img" data-pv-main data-file="${cur.fileIdx}" data-page="${cur.page}" data-rot="${mainRot}" data-width="420" alt="Page ${cur.page} preview" />`}
          <div class="pv-overlay" id="pv-overlay"></div>
          <div class="pv-loading" id="pv-loading">${mainSrc ? '' : 'Rendering page…'}</div>
        </div>
        <div class="pv-status" id="pv-status"></div>
      </div>
      ${tool.id === 'organize' ? '' : `<div class="pv-strip" id="pv-strip">${renderStrip(entries, state, tool, selected, allSelected)}</div>`}
    </div>`;
}

function renderStrip(entries, state, tool, selected, allSelected) {
  const multiFile = tool.id === 'merge';
  let lastGroup = -1;
  const parts = [];
  entries.forEach((e) => {
    if (multiFile && e.group !== lastGroup) {
      lastGroup = e.group;
      parts.push(`<div class="pv-strip-file mono">File ${e.fileIdx + 1} · ${esc(e.file.name)}</div>`);
    }
    const curKey = state.previewKey || `0:${state.previewPage || 1}`;
    const isCur = `${e.fileIdx}:${e.page}` === curKey;
    const isSel = selected ? (allSelected || selected.has(e.page - 1)) : false;
    const src = peekPageThumb(e.file, e.page, 132, e.rotation) || '';
    parts.push(`
      <button type="button" class="pv-thumb ${isCur ? 'is-current' : ''} ${isSel ? 'is-selected' : ''} ${e.excluded ? 'is-excluded' : ''}"
        data-pv-thumb-btn data-file="${e.fileIdx}" data-page="${e.page}" data-pos="${e.pos ?? ''}" title="Page ${e.page}">
        <img class="pv-thumb-img" data-pv-thumb data-file="${e.fileIdx}" data-page="${e.page}" data-rot="${e.rotation}" data-width="132" ${src ? `src="${src}"` : ''} alt="Page ${e.page}" />
        <span class="pv-thumb-num mono">${e.excluded ? '✕' : e.page}</span>
        ${isSel ? '<span class="pv-thumb-badge">✓</span>' : ''}
      </button>`);
  });
  if (multiFile) return parts.join('') + '';
  return parts.join('');
}

// ---------------------------------------------------------
// Organizer (real thumbnails, controls stay in app.js)
// ---------------------------------------------------------
export function renderOrganizerGrid(state) {
  const file = state.files[0];
  if (!file) return '';
  const plan = state.pagePlan || [];
  const active = plan.filter((p) => !p.excluded).length;
  return `
    <div class="pv-panel pv-organizer" id="pv-organizer">
      <div class="pv-head">
        <span class="pv-head-title">Page Layout (${active} active of ${plan.length})</span>
        <span class="pv-head-meta mono">Click ↻ to rotate, ✕ to remove, ← → to reorder</span>
      </div>
      <div class="pages-grid">
        ${plan
          .map((p, pos) => {
            const src = peekPageThumb(file, p.index + 1, 112, p.rotation) || '';
            return `
          <div class="page-tile ${p.excluded ? 'is-excluded' : ''}">
            <div class="pv-org-thumb-wrap">
              <img class="pv-org-thumb" data-pv-thumb data-file="0" data-page="${p.index + 1}" data-rot="${p.rotation}" data-width="112" ${src ? `src="${src}"` : ''} alt="Page ${p.index + 1}" />
              <span class="pv-org-num mono">${p.index + 1}</span>
            </div>
            <div style="font-size:11px;color:var(--text-muted);" class="mono">${p.rotation ? `${p.rotation}°` : `Page ${p.index + 1}`}</div>
            <div class="page-tile-controls">
              <button type="button" class="mini-icon-btn" data-page-act="left:${pos}" title="Move earlier">←</button>
              <button type="button" class="mini-icon-btn" data-page-act="rot:${pos}" title="Rotate 90°">↻</button>
              <button type="button" class="mini-icon-btn" data-page-act="dup:${pos}" title="Duplicate page">❐</button>
              <button type="button" class="mini-icon-btn ${p.excluded ? '' : 'danger'}" data-page-act="toggle:${pos}" title="${p.excluded ? 'Restore' : 'Remove'}">${p.excluded ? '+' : '✕'}</button>
              <button type="button" class="mini-icon-btn" data-page-act="right:${pos}" title="Move later">→</button>
            </div>
          </div>`;
          })
          .join('')}
      </div>
    </div>`;
}

// ---------------------------------------------------------
// Overlay (watermark / page numbers)
// ---------------------------------------------------------
function overlayDiv(style, text) {
  return `<span class="pv-ov-item" style="${style}">${esc(text)}</span>`;
}

function buildOverlayHtml(tool, options, meta, pageNo, totalPages) {
  if (!meta) return '';
  const pw = meta.pageWidth;
  const ph = meta.pageHeight;
  const pctX = (x) => `${((x / pw) * 100).toFixed(2)}%`;
  const pctY = (y) => `${(((ph - y) / ph) * 100).toFixed(2)}%`;
  const cqw = (size) => `${(((size / pw) * 100)).toFixed(2)}cqw`;
  const items = [];

  if (tool.id === 'watermark') {
    const text = String(options.text || 'CONFIDENTIAL').trim();
    if (!text) return '';
    const size = Number(options.size ?? 44);
    const angle = Number(options.angle ?? 45);
    const opacity = Number(options.opacity ?? 0.22);
    const color = options.color || '#f43f5e';
    const rad = (angle * Math.PI) / 180;
    if (options.tiled) {
      const tw = text.length * size * 0.5;
      const stepX = Math.max(180, tw + 70);
      const stepY = 160;
      for (let x = -60; x < pw + 80; x += stepX) {
        for (let y = 40; y < ph + 80; y += stepY) {
          items.push(
            overlayDiv(
              `left:${pctX(x)};top:${pctY(y)};font-size:${cqw(size * 0.65)};color:${esc(color)};opacity:${opacity};transform:translateY(-50%) rotate(${-angle}deg);transform-origin:0 50%;`,
              text
            )
          );
        }
      }
    } else {
      const tw = text.length * size * 0.5;
      const tx = pw / 2 - (Math.cos(rad) * tw) / 2 + Math.sin(rad) * size * 0.35;
      const ty = ph / 2 - (Math.sin(rad) * tw) / 2 - Math.cos(rad) * size * 0.35;
      items.push(
        overlayDiv(
          `left:${pctX(tx)};top:${pctY(ty)};font-size:${cqw(size)};color:${esc(color)};opacity:${opacity};transform:translateY(-50%) rotate(${-angle}deg);transform-origin:0 50%;`,
          text
        )
      );
    }
  }

  if (tool.id === 'page-numbers') {
    const startAt = Number(options.startAt ?? 1);
    const num = pageNo + startAt - 1;
    const total = totalPages + startAt - 1;
    const fmt = options.format || 'page-of';
    let label = `${num}`;
    if (fmt === 'page-of') label = `Page ${num} of ${total}`;
    if (fmt === 'slash') label = `${num} / ${total}`;
    const size = Number(options.size ?? 11);
    const pos = options.position || 'bottom-center';
    const [v, h] = pos.split('-');
    const padPt = 24;
    const tw = label.length * size * 0.5;
    let x = (pw - tw) / 2;
    if (h === 'left') x = padPt;
    if (h === 'right') x = pw - padPt - tw;
    let y = padPt;
    if (v === 'top') y = ph - padPt - size;
    if (v === 'middle') y = (ph - size) / 2;
    items.push(
      overlayDiv(
        `left:${pctX(x)};top:${pctY(y)};font-size:${cqw(size)};color:#3f3f46;opacity:0.95;transform:translateY(-50%);`,
        label
      )
    );
  }
  return items.join('');
}

/** Recomputes the live watermark / page-number overlay without re-rendering the studio. */
export function refreshPreviewOverlay(state, tool) {
  const root = $('#studio-view');
  const overlay = $('#pv-overlay', root);
  if (!overlay || !tool) return;
  const files = state.files || [];
  if (!files.length || !isPdfFile(files[0])) return;
  const entries = buildEntries(state, tool);
  const cur = currentEntry(entries, state.previewKey);
  if (!cur) return;
  const total = files[0].previewPages || files[0].meta?.page_count || entries.length;
  const meta = peekPageMeta(cur.file, cur.page, 420, cur.rotation);
  if (meta) overlay.innerHTML = buildOverlayHtml(tool, state.options || {}, meta, cur.page, total);
}

// ---------------------------------------------------------
// Hydration (async)
// ---------------------------------------------------------
function setImg(img, url) {
  if (!url) return;
  if (img.src !== url) img.src = url;
}

async function fillImg(img, getFile, target) {
  const file = getFile(Number(img.dataset.file || 0));
  if (!file) return;
  const page = Number(img.dataset.page || target?.page || 1);
  const rot = Number(img.dataset.rot || target?.rotation || 0);
  const width = Number(img.dataset.width || 140);
  try {
    const url = peekPageThumb(file, page, width, rot) || (await getPageThumb(file, page, width, rot));
    setImg(img, url);
    if (target) target.srcUrl = url;
  } catch (err) {
    img.alt = 'Preview unavailable';
  }
}

/**
 * Fills all preview images inside the studio and wires page selection.
 * `cb`: { selectPage(page), setRange(spec), zoom(page), rerender() }
 */
export async function hydrateStudio(state, tool, cb) {
  const root = $('#studio-view');
  if (!root) return;
  const token = (state.previewToken = (state.previewToken || 0) + 1);
  const files = state.files || [];
  if (!files.length) return;

  // Discover page counts via PDF.js once per file.
  if (tool.id !== 'images-to-pdf') {
    for (const f of files) {
      if (isPdfFile(f) && !f.previewPages) {
        try {
          f.previewPages = await getNumPages(f);
        } catch {
          f.previewPages = f.meta?.page_count || 0;
        }
      }
    }
  }
  if (token !== state.previewToken) return;

  const entries = buildEntries(state, tool);
  const total = files[0]?.previewPages || files[0]?.meta?.page_count || entries.length || 1;
  const selected = tool.id === 'split' || tool.id === 'rotate' ? selectedIndices(state.options?.range, total) : null;
  const allSelected = selected && !String(state.options?.range || '').trim();

  const getFile = (idx) => files[idx];

  // Thumbnails (strip + organizer)
  const thumbImgs = $$('[data-pv-thumb]', root);
  for (const img of thumbImgs) {
    if (token !== state.previewToken) return;
    await fillImg(img, getFile, null);
  }

  // Strip buttons (re-wire because markup may be cached)
  $$('[data-pv-thumb-btn]', root).forEach((btn) => {
    btn.onclick = () => {
      const fileIdx = Number(btn.dataset.file || 0);
      const page = Number(btn.dataset.page);
      if (tool.id === 'split' || tool.id === 'rotate') {
        if (fileIdx === 0 && !btn.dataset.noToggle) {
          const next = togglePageInSpec(state.options?.range, page - 1, total);
          cb.setRange(next, page);
          return;
        }
      }
      cb.selectPage(page, `${fileIdx}:${page}`);
    };
  });

  // Main preview image + overlay
  const mainImg = $('[data-pv-main]', root);
  const cur = currentEntry(entries, state.previewKey);
  if (mainImg && cur) {
    if (token !== state.previewToken) return;
    await fillImg(mainImg, getFile, cur);
    const meta = peekPageMeta(cur.file, cur.page, 420, cur.rotation);
    const overlay = $('#pv-overlay', root);
    if (overlay && meta) {
      overlay.innerHTML = buildOverlayHtml(tool, state.options || {}, meta, cur.page, total);
    }
    const loading = $('#pv-loading', root);
    if (loading) loading.textContent = '';
    const status = $('#pv-status', root);
    if (status) {
      status.innerHTML = '';
      const label = $('#pv-page-label', root);
      if (label) {
        label.textContent = `Page ${cur.page} of ${total}${cur.excluded ? ' · excluded' : ''}${
          selected ? (allSelected ? ' · all pages selected' : ` · ${selected.size} selected`) : ''
        }`;
      }
    }
    const zoomBtn = $('#pv-zoom-btn', root);
    if (zoomBtn) {
      zoomBtn.onclick = async () => {
        try {
          const url = peekPageThumb(cur.file, cur.page, 900, cur.rotation) || (await getPageThumb(cur.file, cur.page, 900, cur.rotation));
          cb.zoom(url, `Page ${cur.page} of ${total}`);
        } catch {
          /* ignore */
        }
      };
    }
  } else {
    const zoomBtn = $('#pv-zoom-btn', root);
    if (zoomBtn) zoomBtn.style.display = 'none';
  }

  // Result preview (shown after an operation)
  if (state.lastResult?.kind === 'pdf' && state.lastResult.bytes) {
    const resFile = {
      id: state.lastResult.fileId || `result-${state.lastResult.bytes.byteLength}`,
      name: state.lastResult.filename || 'result.pdf',
      type: 'application/pdf',
      size: state.lastResult.bytes.byteLength,
      bytes: state.lastResult.bytes,
    };
    const imgs = $$('[data-pv-result]', root);
    for (const img of imgs) {
      if (token !== state.previewToken) return;
      const page = Number(img.dataset.page || 1);
      const width = Number(img.dataset.width || 150);
      try {
        const url = peekPageThumb(resFile, page, width, 0) || (await getPageThumb(resFile, page, width, 0));
        setImg(img, url);
        img.onclick = async () => {
          const big = peekPageThumb(resFile, page, 900, 0) || (await getPageThumb(resFile, page, 900, 0));
          cb.zoom(big, `Output · page ${page}`);
        };
      } catch {
        /* ignore */
      }
    }
  }
}

export function renderResultPreview(result) {
  if (!result || result.kind !== 'pdf' || !result.bytes) return '';
  const pages = Math.max(1, result.previewPages || 1);
  const shown = Math.min(pages, 6);
  const cards = [];
  for (let p = 1; p <= shown; p++) {
    cards.push(`
      <button type="button" class="pv-result-card" title="Enlarge page ${p}">
        <img class="pv-result-img" data-pv-result data-page="${p}" data-width="150" alt="Output page ${p}" />
        <span class="pv-thumb-num mono">${p}</span>
      </button>`);
  }
  return `<div class="pv-result-preview" id="pv-result-preview">
    <div class="pv-head">
      <span class="pv-head-title">Output Preview · ${pages} page${pages === 1 ? '' : 's'}</span>
      <span class="pv-head-meta mono">click a page to enlarge</span>
    </div>
    <div class="pv-strip pv-result-strip">${cards.join('')}${pages > shown ? `<span class="pv-more mono">+${pages - shown} more</span>` : ''}</div>
  </div>`;
}
