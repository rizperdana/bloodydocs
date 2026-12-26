import { TOOLS, CATEGORY_META, getToolById } from './tools-registry.js';
import { initEngine, runOperation, engineState } from './engine-client.js';
import { generateSamplePdfBytes, quickInspectBytes } from './pdf-fallback-engine.js';
import {
  renderPreviewPanel,
  renderOrganizerGrid,
  renderResultPreview,
  hydrateStudio,
  refreshPreviewOverlay,
} from './preview-ui.js';

// ---------------------------------------------------------
// Global App State
// ---------------------------------------------------------
const state = {
  category: 'all',
  activeToolId: null,
  files: [],            // [{ id, name, type, size, bytes: Uint8Array, meta }]
  pagePlan: [],         // For Organize Pages: [{ index, rotation, excluded }]
  options: {},          // Tool-specific options
  busy: false,
  lastResult: null,
  previewKey: null,     // "fileIdx:page" for the live preview
  previewPage: 1,
  previewToken: 0,
  heroStagedFiles: [],  // Files dropped on Hero before choosing a tool
  cmdSelectedIdx: 0,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function toast(msg, kind = 'info') {
  const stack = $('#toast-stack');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 180);
  }, 3200);
}

// ---------------------------------------------------------
// Theme Management
// ---------------------------------------------------------
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('bloodydocs-theme', theme);
  const icon = $('#theme-icon');
  if (!icon) return;
  if (theme === 'dark') {
    icon.innerHTML = `<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>`;
  } else {
    icon.innerHTML = `<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>`;
  }
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
}

// ---------------------------------------------------------
// Engine Status Pill & Diagnostics Modal
// ---------------------------------------------------------
function updateEnginePill() {
  const pill = $('#engine-status-pill');
  const label = $('#engine-status-text');
  if (!pill || !label) return;
  if (engineState.mode === 'blood-wasm') {
    pill.classList.add('is-wasm');
    label.textContent = `Blood WASM · ${formatBytes(engineState.wasmBytes)}`;
  } else {
    pill.classList.remove('is-wasm');
    label.textContent = 'JS Fallback · Build WASM';
  }
}

function openDiagnosticsModal() {
  const modal = $('#diag-modal');
  const body = $('#diag-body');
  const isWasm = engineState.mode === 'blood-wasm';

  const benchRows = engineState.benchmarks.length
    ? engineState.benchmarks
        .slice(0, 6)
        .map(
          (b) => `
        <div style="display:flex;justify-content:space-between;font-size:12px;padding:6px 0;border-bottom:1px solid var(--border-subtle);">
          <span class="mono">${esc(b.op)}</span>
          <span class="mono" style="color:var(--text-secondary)">${esc(b.engine)} · ${b.durationMs} ms · ${formatBytes(b.outputBytes)}</span>
        </div>`
        )
        .join('')
    : `<div style="font-size:12.5px;color:var(--text-muted)">Run any PDF operation to record live millisecond benchmarks.</div>`;

  body.innerHTML = `
    <div class="diag-grid">
      <div class="diag-stat">
        <div class="diag-stat-label">Active Engine</div>
        <div class="diag-stat-val" style="color:${isWasm ? 'var(--success)' : 'var(--warning)'}">
          ${isWasm ? 'Blood WebAssembly' : 'Client JS Fallback'}
        </div>
      </div>
      <div class="diag-stat">
        <div class="diag-stat-label">WASM Binary Size</div>
        <div class="diag-stat-val">${isWasm ? formatBytes(engineState.wasmBytes) : 'Not compiled yet'}</div>
      </div>
      <div class="diag-stat">
        <div class="diag-stat-label">ABI Version</div>
        <div class="diag-stat-val">${esc(engineState.wasmVersion || '0.2.0 (spec)')}</div>
      </div>
      <div class="diag-stat">
        <div class="diag-stat-label">Network Uploads</div>
        <div class="diag-stat-val" style="color:var(--success)">0 Bytes (Local Only)</div>
      </div>
    </div>

    ${
      !isWasm
        ? `
      <div>
        <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:8px;">
          Compile the freestanding Blood WASM kernel to switch automatically from JS Fallback to Blood WASM:
        </div>
        <pre class="code-block">blood check blood-core/ && blood test blood-core/
./scripts/build-wasm.sh</pre>
      </div>`
        : `
      <div>
        <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:6px;">Exported WASM Symbols (${engineState.exportsList.length}):</div>
        <div class="code-block">${esc(engineState.exportsList.join(', '))}</div>
      </div>`
    }

    <div>
      <div style="font-size:12.5px;font-weight:600;margin-bottom:6px;">Recent Local Benchmarks</div>
      ${benchRows}
    </div>
  `;
  modal.classList.add('is-open');
}

// ---------------------------------------------------------
// File Reading & Smart Routing
// ---------------------------------------------------------
async function readBrowserFiles(fileList) {
  const items = [];
  for (const f of Array.from(fileList)) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    items.push({
      id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
      name: f.name,
      type: f.type || (isPdf ? 'application/pdf' : 'image/png'),
      size: bytes.byteLength,
      bytes,
      meta: isPdf ? quickInspectBytes(bytes) : null,
    });
  }
  return items;
}

function renderSmartSuggestions() {
  const box = $('#smart-suggestions');
  const files = state.heroStagedFiles;
  if (!files.length) {
    box.hidden = true;
    return;
  }

  const pdfCount = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)).length;
  const imgCount = files.length - pdfCount;
  let suggested = [];

  if (imgCount > 0 && pdfCount === 0) {
    suggested = ['images-to-pdf'];
  } else if (pdfCount >= 2) {
    suggested = ['merge', 'compress', 'watermark', 'sanitize'];
  } else {
    suggested = ['split', 'compress', 'organize', 'rotate', 'watermark', 'page-numbers', 'inspect', 'extract-text'];
  }

  box.hidden = false;
  box.innerHTML = `
    <div class="smart-suggestions-label">
      Loaded <strong>${files.length} ${files.length === 1 ? 'file' : 'files'}</strong> (${formatBytes(files.reduce((a, b) => a + b.size, 0))}) — jump straight into:
    </div>
    <div class="suggestion-pills">
      ${suggested
        .map((id, i) => {
          const t = getToolById(id);
          return `<button type="button" class="suggestion-pill ${i === 0 ? 'recommended' : ''}" data-launch-tool="${t.id}">
            <span>${esc(t.name)}</span>
            ${i === 0 ? '<span class="kbd">Recommended</span>' : ''}
          </button>`;
        })
        .join('')}
      <button type="button" class="btn btn-ghost btn-sm" id="clear-hero-staged">Clear</button>
    </div>
  `;

  $$('[data-launch-tool]', box).forEach((btn) => {
    btn.addEventListener('click', () => {
      const toolId = btn.dataset.launchTool;
      openTool(toolId, [...state.heroStagedFiles]);
      state.heroStagedFiles = [];
      renderSmartSuggestions();
    });
  });

  $('#clear-hero-staged', box)?.addEventListener('click', () => {
    state.heroStagedFiles = [];
    renderSmartSuggestions();
  });
}

function loadSamplePdfs(targetToolId = null) {
  const a = generateSamplePdfBytes({
    title: 'BloodyDocs Architecture Deck',
    subtitle: 'Part 1 · Core Engine & Benchmarks',
    pages: 3,
  });
  const b = generateSamplePdfBytes({
    title: 'BloodyDocs Field Notes',
    subtitle: 'Part 2 · WebAssembly ABI & Tests',
    pages: 2,
  });
  const sampleItems = [
    {
      id: 'sample-1',
      name: 'bloodydocs-part-1.pdf',
      type: 'application/pdf',
      size: a.byteLength,
      bytes: a,
      meta: quickInspectBytes(a),
    },
    {
      id: 'sample-2',
      name: 'bloodydocs-part-2.pdf',
      type: 'application/pdf',
      size: b.byteLength,
      bytes: b,
      meta: quickInspectBytes(b),
    },
  ];

  if (targetToolId) {
    const tool = getToolById(targetToolId);
    state.files = tool.multiple ? sampleItems : [sampleItems[0]];
    initToolDefaults(targetToolId);
    renderStudio();
    toast('Loaded sample PDF(s) locally', 'success');
  } else {
    state.heroStagedFiles = sampleItems;
    renderSmartSuggestions();
    toast('2 sample PDFs generated in memory — pick a tool!', 'success');
  }
}

// ---------------------------------------------------------
// Bento Grid Renderer
// ---------------------------------------------------------
function renderToolsGrid() {
  const grid = $('#tools-grid');
  const filtered = state.category === 'all' ? TOOLS : TOOLS.filter((t) => t.category === state.category);

  grid.innerHTML = filtered
    .map((tool) => {
      const cat = CATEGORY_META[tool.category];
      return `
      <button type="button" class="tool-card" data-tool-id="${tool.id}"
        style="--card-accent:${cat.color}; --card-glow:${cat.glow};">
        <div class="tool-card-top">
          <span class="tool-icon">${tool.icon}</span>
          <span class="tool-cat-tag">${esc(cat.label)}</span>
        </div>
        <h3>${esc(tool.name)}</h3>
        <p>${esc(tool.description)}</p>
        <div class="tool-card-foot">
          <span class="mono">${tool.wasmExport ? tool.wasmExport : 'canvas / client'}</span>
          <span class="tool-arrow" aria-hidden="true">→</span>
        </div>
      </button>`;
    })
    .join('');

  $$('.tool-card', grid).forEach((card) => {
    card.addEventListener('pointermove', (e) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    });
    card.addEventListener('click', () => {
      const initial = state.heroStagedFiles.length ? [...state.heroStagedFiles] : [];
      state.heroStagedFiles = [];
      renderSmartSuggestions();
      openTool(card.dataset.toolId, initial);
    });
  });
}

// ---------------------------------------------------------
// Studio Workspace Controller
// ---------------------------------------------------------
function initToolDefaults(toolId) {
  state.lastResult = null;
  const first = state.files[0];
  const pages = first?.meta?.page_count || 1;

  state.pagePlan = Array.from({ length: Math.max(1, pages) }, (_, idx) => ({
    index: idx,
    rotation: 0,
    excluded: false,
  }));

  const defaults = {
    merge: { filename: 'merged-bloodydocs.pdf' },
    split: { range: pages > 1 ? `1-${Math.ceil(pages / 2)}` : '1' },
    organize: {},
    compress: { level: 'balanced', stripMetadata: true },
    rotate: { angle: 90, range: '' },
    'images-to-pdf': { pageSize: 'a4', orientation: 'auto', margin: 24 },
    'pdf-to-images': { format: 'image/png', scale: 2 },
    watermark: { text: 'CONFIDENTIAL', angle: 45, opacity: 0.22, size: 44, color: '#f43f5e', tiled: false },
    'page-numbers': { position: 'bottom-center', format: 'page-of', startAt: 1, size: 11 },
    inspect: {
      title: first?.meta?.title || '',
      author: first?.meta?.author || '',
      subject: first?.meta?.subject || '',
      keywords: '',
    },
    'extract-text': {},
    sanitize: { flattenForms: true, stripXmp: true },
  };
  state.options = { ...(defaults[toolId] || {}) };
}

function openTool(toolId, initialFiles = []) {
  const tool = getToolById(toolId);
  if (!tool) return;
  state.activeToolId = toolId;
  state.previewKey = null;
  state.previewPage = 1;

  // Keep only compatible initial files
  if (initialFiles.length) {
    const wantsImages = toolId === 'images-to-pdf';
    const matching = initialFiles.filter((f) =>
      wantsImages ? f.type.startsWith('image/') : f.type === 'application/pdf' || /\.pdf$/i.test(f.name)
    );
    state.files = tool.multiple ? matching : matching.slice(0, 1);
  } else {
    state.files = [];
  }

  initToolDefaults(toolId);
  window.location.hash = `#/tool/${toolId}`;
  $('#home-view').hidden = true;
  $('#studio-view').hidden = false;
  renderStudio();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function goHome() {
  state.activeToolId = null;
  state.lastResult = null;
  window.location.hash = '#/';
  $('#studio-view').hidden = true;
  $('#home-view').hidden = false;
}

function renderStudio() {
  const tool = getToolById(state.activeToolId);
  if (!tool) return;
  const cat = CATEGORY_META[tool.category];
  const root = $('#studio-view');

  const canRun = state.files.length >= tool.minFiles && !state.busy;

  root.innerHTML = `
    <div class="studio-header">
      <div class="studio-title-group">
        <button type="button" class="btn btn-secondary btn-sm" id="back-to-tools">← All Tools</button>
        <span class="tool-icon" style="--card-accent:${cat.color};">${tool.icon}</span>
        <div>
          <h2>${esc(tool.name)}</h2>
          <p>${esc(tool.description)}</p>
        </div>
      </div>
      <div style="display:flex;gap:8px;">
        ${
          tool.id !== 'images-to-pdf'
            ? `<button type="button" class="btn btn-secondary btn-sm" id="studio-load-sample">Load Sample PDF</button>`
            : ''
        }
        ${
          state.files.length
            ? `<button type="button" class="btn btn-ghost btn-sm" id="studio-clear-files">Clear Queue</button>`
            : ''
        }
      </div>
    </div>

    <div class="studio-layout">
      <!-- Main Stage -->
      <div class="studio-stage">
        <input type="file" id="studio-file-input" class="sr-only" ${tool.multiple ? 'multiple' : ''} accept="${tool.accept}" />

        ${renderStageFiles(tool)}
        ${renderPreviewPanel(state, tool)}
        ${tool.id === 'organize' && state.files.length ? renderOrganizerGrid(state) : ''}

        <div class="stage-drop-mini" id="studio-dropzone">
          <div style="font-weight:600;font-size:14px;">
            ${state.files.length ? (tool.multiple ? 'Drop more files to append' : 'Drop another file to replace') : `Drop ${tool.id === 'images-to-pdf' ? 'PNG, JPG, or WebP images' : 'PDF file(s)'} here`}
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="studio-browse-btn">Browse Computer</button>
        </div>

        ${state.lastResult ? renderResultPanel(tool, state.lastResult) : ''}
      </div>

      <!-- Inspector Sidebar -->
      <aside class="studio-inspector">
        <div class="inspector-section">
          <div class="inspector-title">Parameters &amp; Output</div>
          ${renderInspectorFields(tool)}
          <button type="button" class="btn btn-primary run-cta" id="run-tool-btn" ${canRun ? '' : 'disabled'}>
            ${state.busy ? 'Processing locally...' : getActionLabel(tool)}
          </button>
          ${
            state.files.length < tool.minFiles
              ? `<div style="font-size:12px;color:var(--text-muted);text-align:center;">Add at least ${tool.minFiles} ${tool.minFiles === 1 ? 'file' : 'files'} to continue</div>`
              : ''
          }
        </div>
      </aside>
    </div>
  `;

  bindStudioEvents(tool);
  hydrateStudio(state, tool, {
    selectPage: (page, key) => {
      state.previewPage = page;
      state.previewKey = key || null;
      renderStudio();
    },
    setRange: (spec, page) => {
      state.options.range = spec;
      if (page) {
        state.previewPage = page;
        state.previewKey = `0:${page}`;
      }
      renderStudio();
    },
    zoom: (url, caption) => openLightbox(url, caption),
  });
}

function openLightbox(url, caption) {
  const modal = $('#lightbox-modal');
  if (!modal) return;
  $('#lightbox-img').src = url;
  $('#lightbox-caption').textContent = caption || '';
  modal.classList.add('is-open');
}

function getActionLabel(tool) {
  const map = {
    merge: `Merge ${state.files.length || ''} PDFs`,
    split: 'Extract Pages',
    organize: 'Apply Page Changes',
    compress: 'Compress PDF',
    rotate: 'Rotate PDF',
    'images-to-pdf': 'Build PDF from Images',
    'pdf-to-images': 'Render Pages to Images',
    watermark: 'Apply Watermark',
    'page-numbers': 'Stamp Page Numbers',
    inspect: 'Save Updated Metadata',
    'extract-text': 'Extract Document Text',
    sanitize: 'Sanitize & Flatten PDF',
  };
  return map[tool.id] || 'Process Document';
}

function renderStageFiles(tool) {
  if (!state.files.length) return '';
  return `
    <div class="file-list" id="file-list">
      ${state.files
        .map(
          (f, idx) => `
        <div class="file-item" draggable="${tool.multiple ? 'true' : 'false'}" data-idx="${idx}">
          <span class="file-index">${idx + 1}</span>
          <div class="file-meta">
            <div class="file-name">${esc(f.name)}</div>
            <div class="file-stats mono">
              <span>${formatBytes(f.size)}</span>
              ${f.meta ? `<span>${f.meta.page_count} ${f.meta.page_count === 1 ? 'page' : 'pages'}</span><span>PDF ${esc(f.meta.version)}</span>` : `<span>${esc(f.type)}</span>`}
            </div>
          </div>
          <div class="file-actions">
            ${
              tool.multiple && idx > 0
                ? `<button type="button" class="mini-icon-btn" data-move="${idx}:-1" title="Move up">↑</button>`
                : ''
            }
            ${
              tool.multiple && idx < state.files.length - 1
                ? `<button type="button" class="mini-icon-btn" data-move="${idx}:1" title="Move down">↓</button>`
                : ''
            }
            <button type="button" class="mini-icon-btn danger" data-remove="${idx}" title="Remove file">✕</button>
          </div>
        </div>`
        )
        .join('')}
    </div>
  `;
}

function renderPageOrganizerGridLegacy() {
  return renderOrganizerGrid(state);
}

function renderInspectorFields(tool) {
  const o = state.options;
  switch (tool.id) {
    case 'merge':
      return `
        <div class="field">
          <label for="opt-filename">Output Filename</label>
          <input id="opt-filename" class="input mono" data-opt="filename" value="${esc(o.filename || 'merged-bloodydocs.pdf')}" />
        </div>
        <div style="font-size:12.5px;color:var(--text-muted);">
          Tip: Drag file cards or click ↑ / ↓ on the left to adjust exact page merge order.
        </div>`;

    case 'split':
      return `
        <div class="field">
          <label for="opt-range">Page Range Expression</label>
          <input id="opt-range" class="input mono" data-opt="range" placeholder="e.g. 1-3, 5, 7-9" value="${esc(o.range || '')}" />
        </div>
        <div style="font-size:12px;color:var(--text-muted);">
          Comma-separated pages or ranges. Leave empty to extract all pages.
        </div>`;

    case 'organize':
      return `
        <div style="font-size:12.5px;color:var(--text-muted);line-height:1.6;">
          Use the page tiles on the left to <strong>reorder</strong> (← / →), <strong>rotate 90°</strong> (↻), or <strong>exclude</strong> (✕) before generating a clean PDF.
        </div>`;

    case 'compress':
      return `
        <div class="field">
          <label>Optimization Profile</label>
          <div class="segmented">
            ${['light', 'balanced', 'maximum']
              .map(
                (lvl) => `<button type="button" class="${o.level === lvl ? 'is-active' : ''}" data-seg="level:${lvl}">${lvl[0].toUpperCase() + lvl.slice(1)}</button>`
              )
              .join('')}
          </div>
        </div>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="stripMetadata" ${o.stripMetadata ? 'checked' : ''} />
          <span>Also strip unused metadata &amp; producer tags</span>
        </label>`;

    case 'rotate':
      return `
        <div class="field">
          <label>Rotation Angle</label>
          <div class="segmented">
            ${[90, 180, 270]
              .map(
                (deg) => `<button type="button" class="${Number(o.angle) === deg ? 'is-active' : ''}" data-seg="angle:${deg}">${deg}° CW</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="field">
          <label for="opt-rot-range">Target Pages (optional)</label>
          <input id="opt-rot-range" class="input mono" data-opt="range" placeholder="Blank = all pages, or e.g. 1, 3-4" value="${esc(o.range || '')}" />
        </div>`;

    case 'images-to-pdf':
      return `
        <div class="field">
          <label>Page Size</label>
          <div class="segmented">
            ${[
              ['fit', 'Fit Image'],
              ['a4', 'A4'],
              ['letter', 'Letter'],
            ]
              .map(
                ([k, lbl]) => `<button type="button" class="${o.pageSize === k ? 'is-active' : ''}" data-seg="pageSize:${k}">${lbl}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="field">
          <label>Orientation</label>
          <div class="segmented">
            ${['auto', 'portrait', 'landscape']
              .map(
                (k) => `<button type="button" class="${o.orientation === k ? 'is-active' : ''}" data-seg="orientation:${k}">${k[0].toUpperCase() + k.slice(1)}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="field">
          <label><span>Margin</span><span class="mono" data-range-label="margin" data-suffix=" pt">${o.margin ?? 24} pt</span></label>
          <input type="range" min="0" max="64" step="4" value="${o.margin ?? 24}" data-range="margin" />
        </div>`;

    case 'pdf-to-images':
      return `
        <div class="field">
          <label>Image Format</label>
          <div class="segmented">
            <button type="button" class="${o.format === 'image/png' ? 'is-active' : ''}" data-seg="format:image/png">PNG (Lossless)</button>
            <button type="button" class="${o.format === 'image/jpeg' ? 'is-active' : ''}" data-seg="format:image/jpeg">JPEG (Compact)</button>
          </div>
        </div>
        <div class="field">
          <label>Render Resolution</label>
          <div class="segmented">
            ${[
              [1, '1× (72 DPI)'],
              [2, '2× (144 DPI)'],
              [3, '3× (216 DPI)'],
            ]
              .map(
                ([s, lbl]) => `<button type="button" class="${Number(o.scale) === s ? 'is-active' : ''}" data-seg="scale:${s}">${lbl}</button>`
              )
              .join('')}
          </div>
        </div>`;

    case 'watermark':
      return `
        <div class="field">
          <label for="opt-wm-text">Watermark Text</label>
          <input id="opt-wm-text" class="input" data-opt="text" value="${esc(o.text || 'CONFIDENTIAL')}" />
        </div>
        <div class="field">
          <label><span>Opacity</span><span class="mono" data-range-label="opacity" data-percent="1" data-suffix="%">${Math.round((o.opacity ?? 0.22) * 100)}%</span></label>
          <input type="range" min="0.06" max="0.8" step="0.02" value="${o.opacity ?? 0.22}" data-range="opacity" />
        </div>
        <div class="field">
          <label><span>Angle</span><span class="mono" data-range-label="angle" data-suffix="°">${o.angle ?? 45}°</span></label>
          <input type="range" min="-90" max="90" step="5" value="${o.angle ?? 45}" data-range="angle" />
        </div>
        <div class="field">
          <label><span>Font Size</span><span class="mono" data-range-label="size" data-suffix=" pt">${o.size ?? 44} pt</span></label>
          <input type="range" min="16" max="88" step="2" value="${o.size ?? 44}" data-range="size" />
        </div>
        <div class="field">
          <label>Color</label>
          <div class="swatch-row">
            ${['#f43f5e', '#0f172a', '#64748b', '#2563eb', '#10b981']
              .map(
                (hex) => `<button type="button" class="swatch ${o.color === hex ? 'is-active' : ''}" style="background:${hex}" data-seg="color:${hex}" aria-label="Color ${hex}"></button>`
              )
              .join('')}
          </div>
        </div>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="tiled" ${o.tiled ? 'checked' : ''} />
          <span>Repeat as diagonal tiled pattern</span>
        </label>`;

    case 'page-numbers': {
      const cells = [
        'top-left', 'top-center', 'top-right',
        'middle-left', 'middle-center', 'middle-right',
        'bottom-left', 'bottom-center', 'bottom-right',
      ];
      return `
        <div class="field">
          <label>Placement Grid</label>
          <div class="pos-grid">
            ${cells
              .map(
                (c) => `<button type="button" class="pos-cell ${o.position === c ? 'is-active' : ''}" data-seg="position:${c}" title="${c}">•</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="field">
          <label>Number Format</label>
          <div class="segmented">
            ${[
              ['page-of', 'Page 1 of N'],
              ['slash', '1 / N'],
              ['num', '1'],
            ]
              .map(
                ([k, lbl]) => `<button type="button" class="${o.format === k ? 'is-active' : ''}" data-seg="format:${k}">${lbl}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="field">
          <label for="opt-start">Start Numbering At</label>
          <input id="opt-start" type="number" min="1" class="input mono" data-opt="startAt" value="${esc(o.startAt ?? 1)}" />
        </div>`;
    }

    case 'inspect': {
      const meta = state.files[0]?.meta;
      return `
        ${
          meta
            ? `<div class="diag-grid" style="margin-bottom:4px;">
                <div class="diag-stat"><div class="diag-stat-label">PDF Version</div><div class="diag-stat-val">${esc(meta.version)}</div></div>
                <div class="diag-stat"><div class="diag-stat-label">Pages / Objects</div><div class="diag-stat-val">${meta.page_count} / ${meta.object_count}</div></div>
              </div>`
            : ''
        }
        <div class="field"><label>Title</label><input class="input" data-opt="title" value="${esc(o.title || '')}" /></div>
        <div class="field"><label>Author</label><input class="input" data-opt="author" value="${esc(o.author || '')}" /></div>
        <div class="field"><label>Subject</label><input class="input" data-opt="subject" value="${esc(o.subject || '')}" /></div>
        <div class="field"><label>Keywords (comma separated)</label><input class="input" data-opt="keywords" value="${esc(o.keywords || '')}" /></div>`;
    }

    case 'extract-text':
      return `
        <div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">
          Extracts readable text streams page by page directly in your browser. Copy to clipboard or export as <code>.txt</code>.
        </div>`;

    case 'sanitize':
      return `
        <div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">
          Rebuilds a clean PDF copy with <strong>/Info</strong>, <strong>XMP Metadata</strong>, producer tags, and interactive form fields flattened.
        </div>
        <div style="font-size:12px;color:var(--text-muted);padding:10px;border-radius:10px;background:var(--bg-subtle);border:1px solid var(--border-subtle);">
          Note: Blood's pre-alpha cryptography module is unaudited, so BloodyDocs focuses on deterministic sanitization &amp; flattening rather than password encryption.
        </div>`;

    default:
      return '';
  }
}

function renderResultPanel(tool, res) {
  const t = res.telemetry;
  if (res.kind === 'inspect') {
    const r = res.report || {};
    const rows = [
      ['Version', r.version], ['Pages', r.page_count], ['Objects', r.object_count],
      ['Size', formatBytes(r.byte_size)], ['Encrypted', r.encrypted ? 'yes' : 'no'],
      ['Metadata', r.has_metadata ? 'present' : 'none'],
      ['Title', r.title || '—'], ['Author', r.author || '—'], ['Producer', r.producer || '—'],
      ['Subject', r.subject || '—'],
    ];
    return `
      <div class="result-panel">
        <div class="result-top">
          <strong>Document Report</strong>
          <div class="result-telemetry">
            <span class="telemetry-chip">${esc(t.engine)}</span>
            <span class="telemetry-chip">${t.durationMs} ms</span>
          </div>
        </div>
        <dl class="diag-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));margin:8px 0 0;">
          ${rows.map(([k, v]) => `<div class="diag-stat"><div class="diag-stat-label">${esc(k)}</div><div class="diag-stat-val">${esc(String(v))}</div></div>`).join('')}
        </dl>
      </div>`;
  }
  if (res.kind === 'text') {
    return `
      <div class="result-panel">
        <div class="result-top">
          <strong>Extracted Text Ready</strong>
          <div class="result-telemetry">
            <span class="telemetry-chip">${esc(t.engine)}</span>
            <span class="telemetry-chip">${t.durationMs} ms</span>
            <span class="telemetry-chip">${res.text.length.toLocaleString()} chars</span>
          </div>
        </div>
        <pre class="text-preview-box">${esc(res.text)}</pre>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="copy-extracted-text">Copy Text</button>
          <button type="button" class="btn btn-secondary btn-sm" id="download-result-btn">Download .txt</button>
        </div>
      </div>`;
  }

  if (res.kind === 'images') {
    return `
      <div class="result-panel">
        <div class="result-top">
          <strong>Rendered ${res.images.length} Page ${res.images.length === 1 ? 'Image' : 'Images'}</strong>
          <div class="result-telemetry">
            <span class="telemetry-chip">${t.durationMs} ms</span>
            <span class="telemetry-chip">0 B uploaded</span>
          </div>
        </div>
        <div class="images-preview-grid">
          ${res.images
            .map(
              (im) => `
            <div class="img-export-card">
              <img src="${im.dataUrl}" alt="Page ${im.page}" />
              <div class="img-export-foot">
                <span class="mono">Page ${im.page}</span>
                <a class="btn btn-secondary btn-sm" href="${im.dataUrl}" download="${esc(im.filename)}">Save</a>
              </div>
            </div>`
            )
            .join('')}
        </div>
      </div>`;
  }

  // Standard PDF result + Instant Workflow Chaining
  const savedPct =
    t.inputBytes > 0 && t.outputBytes < t.inputBytes
      ? `Saved ${(((t.inputBytes - t.outputBytes) / t.inputBytes) * 100).toFixed(1)}%`
      : null;

  const chainTargets = ['compress', 'watermark', 'page-numbers', 'rotate', 'split', 'sanitize'].filter(
    (id) => id !== tool.id
  );

  return `
    <div class="result-panel">
      <div class="result-top">
        <div>
          <strong style="display:block;font-size:15px;">${esc(res.filename)}</strong>
          <div class="result-telemetry" style="margin-top:6px;">
            <span class="telemetry-chip">${esc(t.engine)}</span>
            <span class="telemetry-chip">${t.durationMs} ms</span>
            <span class="telemetry-chip">${formatBytes(res.bytes.byteLength)}</span>
            ${savedPct ? `<span class="telemetry-chip" style="color:var(--success)">${savedPct}</span>` : ''}
          </div>
        </div>
        <button type="button" class="btn btn-primary" id="download-result-btn">Download PDF</button>
      </div>

      ${renderResultPreview(res)}

      <div class="chain-bar">
        <span class="chain-label">Chain output into next tool →</span>
        ${chainTargets
          .map((id) => {
            const target = getToolById(id);
            return `<button type="button" class="btn btn-secondary btn-sm" data-chain-to="${id}">${esc(target.name)}</button>`;
          })
          .join('')}
      </div>
    </div>
  `;
}

function bindStudioEvents(tool) {
  $('#back-to-tools')?.addEventListener('click', goHome);
  $('#studio-load-sample')?.addEventListener('click', () => loadSamplePdfs(tool.id));
  $('#studio-clear-files')?.addEventListener('click', () => {
    state.files = [];
    state.lastResult = null;
    renderStudio();
  });

  const fileInput = $('#studio-file-input');
  $('#studio-browse-btn')?.addEventListener('click', () => fileInput.click());
  fileInput?.addEventListener('change', async () => {
    if (!fileInput.files.length) return;
    await addFilesToStudio(tool, fileInput.files);
    fileInput.value = '';
  });

  const dz = $('#studio-dropzone');
  if (dz) {
    ['dragenter', 'dragover'].forEach((ev) =>
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.add('is-dragover');
      })
    );
    ['dragleave', 'drop'].forEach((ev) =>
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.remove('is-dragover');
      })
    );
    dz.addEventListener('drop', async (e) => {
      if (e.dataTransfer?.files?.length) {
        await addFilesToStudio(tool, e.dataTransfer.files);
      }
    });
  }

  // File move / remove / drag-sort
  $$('[data-move]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [i, dir] = btn.dataset.move.split(':').map(Number);
      const j = i + dir;
      if (j < 0 || j >= state.files.length) return;
      [state.files[i], state.files[j]] = [state.files[j], state.files[i]];
      renderStudio();
    });
  });

  $$('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.files.splice(Number(btn.dataset.remove), 1);
      state.lastResult = null;
      renderStudio();
    });
  });

  let dragFrom = null;
  $$('.file-item[draggable="true"]').forEach((item) => {
    item.addEventListener('dragstart', () => {
      dragFrom = Number(item.dataset.idx);
      item.classList.add('is-dragging');
    });
    item.addEventListener('dragend', () => item.classList.remove('is-dragging'));
    item.addEventListener('dragover', (e) => e.preventDefault());
    item.addEventListener('drop', (e) => {
      e.preventDefault();
      const dragTo = Number(item.dataset.idx);
      if (dragFrom === null || dragFrom === dragTo) return;
      const [moved] = state.files.splice(dragFrom, 1);
      state.files.splice(dragTo, 0, moved);
      dragFrom = null;
      renderStudio();
    });
  });

  // Page organizer tile controls
  $$('[data-page-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [act, posStr] = btn.dataset.pageAct.split(':');
      const pos = Number(posStr);
      if (act === 'rot') state.pagePlan[pos].rotation = (state.pagePlan[pos].rotation + 90) % 360;
      if (act === 'toggle') state.pagePlan[pos].excluded = !state.pagePlan[pos].excluded;
      if (act === 'left' && pos > 0) {
        [state.pagePlan[pos - 1], state.pagePlan[pos]] = [state.pagePlan[pos], state.pagePlan[pos - 1]];
      }
      if (act === 'right' && pos < state.pagePlan.length - 1) {
        [state.pagePlan[pos + 1], state.pagePlan[pos]] = [state.pagePlan[pos], state.pagePlan[pos + 1]];
      }
      renderStudio();
    });
  });

  // Inspector bindings
  $$('[data-opt]').forEach((inp) => {
    inp.addEventListener('input', () => {
      state.options[inp.dataset.opt] = inp.value;
      refreshPreviewOverlay(state, tool);
    });
  });
  $$('[data-range]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const key = inp.dataset.range;
      state.options[key] = Number(inp.value);
      const label = $(`[data-range-label="${key}"]`, $('#studio-view'));
      if (label) {
        const suffix = label.dataset.suffix || '';
        const pct = label.dataset.percent === '1';
        label.textContent = `${pct ? Math.round(Number(inp.value) * 100) : inp.value}${suffix}`;
      }
      refreshPreviewOverlay(state, tool);
    });
  });
  $$('[data-chk]').forEach((inp) => {
    inp.addEventListener('change', () => {
      state.options[inp.dataset.chk] = inp.checked;
      refreshPreviewOverlay(state, tool);
    });
  });
  $$('[data-seg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [k, v] = btn.dataset.seg.split(':');
      state.options[k] = Number.isFinite(Number(v)) && v !== '' && !v.startsWith('#') ? Number(v) : v;
      renderStudio();
    });
  });

  // Execute tool
  $('#run-tool-btn')?.addEventListener('click', async () => {
    state.busy = true;
    renderStudio();
    try {
      const metaEdited = tool.id === 'inspect' && ['title', 'author', 'subject', 'keywords'].some(
        (k) => (state.options[k] || '') !== (state.files[0]?.meta?.[k] || '')
      );
      const opName = tool.id === 'inspect' ? (metaEdited ? 'update-metadata' : 'inspect') : tool.id;
      const options = tool.id === 'organize' ? { ...state.options, pagePlan: state.pagePlan } : state.options;
      const result = await runOperation(opName, { files: state.files, options });
      result.fileId = `result-${Date.now()}`;
      if (result.bytes && !result.previewPages) {
        try {
          const { getNumPages } = await import('./pdf-preview.js');
          result.previewPages = await getNumPages({
            id: result.fileId,
            name: result.filename,
            type: 'application/pdf',
            size: result.bytes.byteLength,
            bytes: result.bytes,
          });
        } catch {
          result.previewPages = 1;
        }
      }
      state.lastResult = result;
      toast(`Completed in ${state.lastResult.telemetry.durationMs} ms`, 'success');
    } catch (err) {
      toast(err?.message || 'Operation failed', 'error');
    } finally {
      state.busy = false;
      renderStudio();
    }
  });

  // Result Download / Copy / Chain
  $('#download-result-btn')?.addEventListener('click', () => {
    const res = state.lastResult;
    if (!res) return;
    const blob =
      res.kind === 'text'
        ? new Blob([res.text], { type: 'text/plain;charset=utf-8' })
        : new Blob([res.bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename || 'bloodydocs-output.pdf';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $('#copy-extracted-text')?.addEventListener('click', async () => {
    if (!state.lastResult?.text) return;
    await navigator.clipboard.writeText(state.lastResult.text);
    toast('Copied extracted text to clipboard', 'success');
  });

  $$('[data-chain-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTool = btn.dataset.chainTo;
      const bytes = state.lastResult?.bytes;
      if (!bytes) return;
      const chainedFile = {
        id: `chain-${Date.now()}`,
        name: state.lastResult.filename || 'chained-output.pdf',
        type: 'application/pdf',
        size: bytes.byteLength,
        bytes,
        meta: quickInspectBytes(bytes),
      };
      state.previewKey = null;
      state.previewPage = 1;
      openTool(nextTool, [chainedFile]);
      toast(`Chained into ${getToolById(nextTool).name}`, 'success');
    });
  });
}

async function addFilesToStudio(tool, fileList) {
  const loaded = await readBrowserFiles(fileList);
  if (tool.multiple) {
    state.files.push(...loaded);
  } else {
    state.files = [loaded[0]];
    state.previewKey = null;
    state.previewPage = 1;
    initToolDefaults(tool.id);
  }
  state.lastResult = null;
  renderStudio();
}

// ---------------------------------------------------------
// Command Palette (⌘K / Ctrl+K)
// ---------------------------------------------------------
function getCommandItems(query = '') {
  const q = query.trim().toLowerCase();
  const toolItems = TOOLS.map((t) => ({
    label: t.name,
    sub: t.short,
    badge: CATEGORY_META[t.category].label,
    run: () => openTool(t.id),
  }));
  const utilityItems = [
    { label: 'Load Sample PDFs', sub: 'Generate 2 demo PDFs in memory instantly', badge: 'Action', run: () => loadSamplePdfs(state.activeToolId) },
    { label: 'Toggle Dark / Light Theme', sub: 'Switch between Crimson Obsidian and Paper Ink', badge: 'Theme', run: toggleTheme },
    { label: 'Open Blood WASM Diagnostics', sub: 'Inspect engine status, ABI, and benchmarks', badge: 'Engine', run: openDiagnosticsModal },
  ];
  const all = [...toolItems, ...utilityItems];
  if (!q) return all;
  return all.filter((it) => `${it.label} ${it.sub} ${it.badge}`.toLowerCase().includes(q));
}

function renderCmdResults() {
  const input = $('#cmd-search');
  const container = $('#cmd-results');
  const items = getCommandItems(input.value);
  state.cmdSelectedIdx = Math.min(state.cmdSelectedIdx, Math.max(0, items.length - 1));

  container.innerHTML = items.length
    ? items
        .map(
          (it, idx) => `
      <button type="button" class="cmd-item ${idx === state.cmdSelectedIdx ? 'is-selected' : ''}" data-cmd-idx="${idx}">
        <div class="cmd-item-main">
          <div>
            <div style="font-weight:600;font-size:14px;">${esc(it.label)}</div>
            <div style="font-size:12px;color:var(--text-muted);">${esc(it.sub)}</div>
          </div>
        </div>
        <span class="tool-cat-tag">${esc(it.badge)}</span>
      </button>`
        )
        .join('')
    : `<div style="padding:18px;text-align:center;color:var(--text-muted);font-size:13px;">No matching tools</div>`;

  $$('[data-cmd-idx]', container).forEach((btn) => {
    btn.addEventListener('click', () => {
      const picked = items[Number(btn.dataset.cmdIdx)];
      closeModals();
      picked?.run();
    });
  });
}

function openCmdPalette() {
  const modal = $('#cmd-modal');
  const input = $('#cmd-search');
  input.value = '';
  state.cmdSelectedIdx = 0;
  modal.classList.add('is-open');
  renderCmdResults();
  requestAnimationFrame(() => input.focus());
}

function closeModals() {
  $('#cmd-modal')?.classList.remove('is-open');
  $('#diag-modal')?.classList.remove('is-open');
  $('#lightbox-modal')?.classList.remove('is-open');
}

// ---------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------
async function boot() {
  applyTheme(localStorage.getItem('bloodydocs-theme') || 'dark');
  renderToolsGrid();

  // Category filter pills
  $$('.filter-pill', $('#category-filters')).forEach((pill) => {
    pill.addEventListener('click', () => {
      $$('.filter-pill', $('#category-filters')).forEach((p) => p.classList.remove('is-active'));
      pill.classList.add('is-active');
      state.category = pill.dataset.cat;
      renderToolsGrid();
    });
  });

  // Hero dropzone
  const heroDz = $('#hero-dropzone');
  const heroInput = $('#hero-file-input');
  $('#hero-browse-btn')?.addEventListener('click', () => heroInput.click());
  $('#load-sample-btn')?.addEventListener('click', () => loadSamplePdfs());
  heroInput?.addEventListener('change', async () => {
    if (!heroInput.files.length) return;
    state.heroStagedFiles = await readBrowserFiles(heroInput.files);
    heroInput.value = '';
    renderSmartSuggestions();
  });

  ['dragenter', 'dragover'].forEach((ev) =>
    heroDz.addEventListener(ev, (e) => {
      e.preventDefault();
      heroDz.classList.add('is-dragover');
    })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    heroDz.addEventListener(ev, (e) => {
      e.preventDefault();
      heroDz.classList.remove('is-dragover');
    })
  );
  heroDz.addEventListener('drop', async (e) => {
    if (e.dataTransfer?.files?.length) {
      state.heroStagedFiles = await readBrowserFiles(e.dataTransfer.files);
      renderSmartSuggestions();
    }
  });

  // Navbar controls
  $('#brand-home')?.addEventListener('click', (e) => {
    e.preventDefault();
    goHome();
  });
  $('#theme-toggle')?.addEventListener('click', toggleTheme);
  $('#open-cmd-palette')?.addEventListener('click', openCmdPalette);
  $('#engine-status-pill')?.addEventListener('click', openDiagnosticsModal);
  $('#close-diag-modal')?.addEventListener('click', closeModals);
  $('#lightbox-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeModals();
  });

  // Modal backdrop close & keyboard shortcuts
  [$('#cmd-modal'), $('#diag-modal')].forEach((m) =>
    m?.addEventListener('click', (e) => {
      if (e.target === m) closeModals();
    })
  );

  $('#cmd-search')?.addEventListener('input', () => {
    state.cmdSelectedIdx = 0;
    renderCmdResults();
  });

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('#cmd-modal').classList.contains('is-open') ? closeModals() : openCmdPalette();
      return;
    }
    if (e.key === 'Escape') {
      if (
        $('#cmd-modal').classList.contains('is-open') ||
        $('#diag-modal').classList.contains('is-open') ||
        $('#lightbox-modal')?.classList.contains('is-open')
      ) {
        closeModals();
      }
      return;
    }
    if ($('#cmd-modal').classList.contains('is-open')) {
      const items = getCommandItems($('#cmd-search').value);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.cmdSelectedIdx = (state.cmdSelectedIdx + 1) % Math.max(1, items.length);
        renderCmdResults();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.cmdSelectedIdx = (state.cmdSelectedIdx - 1 + items.length) % Math.max(1, items.length);
        renderCmdResults();
      } else if (e.key === 'Enter' && items[state.cmdSelectedIdx]) {
        e.preventDefault();
        const picked = items[state.cmdSelectedIdx];
        closeModals();
        picked.run();
      }
    }
  });

  // Hash routing support
  const syncFromHash = () => {
    const m = window.location.hash.match(/^#\/tool\/([a-z0-9-]+)$/);
    if (m && getToolById(m[1])) {
      if (state.activeToolId !== m[1]) openTool(m[1]);
    } else if (state.activeToolId) {
      goHome();
    }
  };
  window.addEventListener('hashchange', syncFromHash);
  syncFromHash();

  // Boot Blood WebAssembly engine (with automatic JS fallback)
  await initEngine();
  updateEnginePill();
}

boot();
