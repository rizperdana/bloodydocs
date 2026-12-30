import { TOOLS, CATEGORY_META, getToolById } from './tools-registry.js';
import { initEngine, runOperation, engineState } from './engine-client.js';
import { generateSamplePdfBytes, quickInspectBytes, inspectFormFields } from './pdf-fallback-engine.js';
import { getNumPages } from './pdf-preview.js';
import {
  renderPreviewPanel,
  renderOrganizerGrid,
  renderResultPreview,
  hydrateStudio,
  refreshPreviewOverlay,
} from './preview-ui.js';
import { renderPdfPageToCanvas, attachSignaturePad, renderTypedSignatureDataUrl } from './canvas-stage.js';
import {
  WORKFLOW_STEP_CATALOG,
  getAllWorkflows,
  saveCustomWorkflow,
  deleteCustomWorkflow,
  runWorkflowPipeline,
} from './workflows.js';

const PIN_KEY = 'bloodydocs-pinned-tools-v2';

// ---------------------------------------------------------
// Global State
// ---------------------------------------------------------
const state = {
  view: 'home', // 'home' | 'tool' | 'workflows'
  category: 'all',
  gridSearch: '',
  pinnedIds: loadPinned(),
  activeToolId: null,
  files: [],
  pagePlan: [],
  options: {},
  busy: false,
  lastResult: null,
  heroStagedFiles: [],
  cmdSelectedIdx: 0,

  // Live canvas stage state (Sign / Crop / Edit / Redact)
  previewPage: 1,
  previewKey: null,
  previewToken: 0,
  previewMeta: { widthPt: 595.28, heightPt: 841.89, numPages: 1 },
  sigPadHandle: null,

  // Detected PDF form fields
  detectedForms: [],

  // Workflows view state
  selectedWorkflowId: 'preset-client-delivery',
  workflowFiles: [],
  workflowStepStatus: {},
  workflowResult: null,
  builderName: '',
  builderSteps: ['merge', 'compress', 'page-numbers'],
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

function loadPinned() {
  try {
    const arr = JSON.parse(localStorage.getItem(PIN_KEY) || '["merge","compress","sign","pdf-to-markdown"]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return ['merge', 'compress', 'sign', 'pdf-to-markdown'];
  }
}

function togglePin(toolId) {
  if (state.pinnedIds.includes(toolId)) {
    state.pinnedIds = state.pinnedIds.filter((id) => id !== toolId);
  } else {
    state.pinnedIds = [...state.pinnedIds, toolId];
  }
  localStorage.setItem(PIN_KEY, JSON.stringify(state.pinnedIds));
  renderPinnedStrip();
  renderToolsGrid();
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

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

// ---------------------------------------------------------
// Theme & Engine Status
// ---------------------------------------------------------
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('bloodydocs-theme', theme);
  const icon = $('#theme-icon');
  if (!icon) return;
  icon.innerHTML =
    theme === 'dark'
      ? `<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>`
      : `<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>`;
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
}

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
        .slice(0, 7)
        .map(
          (b) => `
        <div style="display:flex;justify-content:space-between;font-size:12px;padding:6px 0;border-bottom:1px solid var(--border-subtle);">
          <span class="mono">${esc(b.op)}</span>
          <span class="mono" style="color:var(--text-secondary)">${esc(b.engine)} · ${b.durationMs} ms · ${formatBytes(b.outputBytes)}</span>
        </div>`
        )
        .join('')
    : `<div style="font-size:12.5px;color:var(--text-muted)">Run any of the ${TOOLS.length} tools or a Workflow to log local millisecond benchmarks.</div>`;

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
        <div class="diag-stat-label">ABI Contract</div>
        <div class="diag-stat-val">${esc(engineState.wasmVersion || 'v0.3.0 (14 exports)')}</div>
      </div>
      <div class="diag-stat">
        <div class="diag-stat-label">Privacy Guarantee</div>
        <div class="diag-stat-val" style="color:var(--success)">0 Bytes Uploaded</div>
      </div>
    </div>
    ${
      !isWasm
        ? `<div>
            <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:8px;">
              Compile the freestanding Blood WASM kernel to automatically switch to Blood WASM:
            </div>
            <pre class="code-block">blood check blood-core/ && blood test blood-core/
./scripts/build-wasm.sh</pre>
          </div>`
        : `<div>
            <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:6px;">WASM Exports (${engineState.exportsList.length}):</div>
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
// File Reading & Sample Generator
// ---------------------------------------------------------
async function readBrowserFiles(fileList) {
  const items = [];
  for (const f of Array.from(fileList)) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    items.push({
      id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
      name: f.name,
      type: f.type || (isPdf ? 'application/pdf' : 'application/octet-stream'),
      size: bytes.byteLength,
      bytes,
      meta: isPdf ? quickInspectBytes(bytes) : null,
    });
  }
  return items;
}

function makeSamplePair() {
  const a = generateSamplePdfBytes({
    title: 'BloodyDocs v2 Proposal (Rev 1)',
    subtitle: 'Local-First Blood + WASM Studio',
    pages: 3,
    variant: 'a',
  });
  const b = generateSamplePdfBytes({
    title: 'BloodyDocs v2 Proposal (Rev 2)',
    subtitle: 'Updated Security & Benchmarks',
    pages: 3,
    variant: 'b',
  });
  return [
    { id: 'sample-a', name: 'proposal-rev1.pdf', type: 'application/pdf', size: a.byteLength, bytes: a, meta: quickInspectBytes(a) },
    { id: 'sample-b', name: 'proposal-rev2.pdf', type: 'application/pdf', size: b.byteLength, bytes: b, meta: quickInspectBytes(b) },
  ];
}

function loadSamplePdfs(target = 'home') {
  const pair = makeSamplePair();
  if (target === 'workflows') {
    state.workflowFiles = pair;
    state.workflowResult = null;
    renderWorkflowsView();
    toast('Loaded 2 sample PDFs into Workflow Runner', 'success');
    return;
  }
  if (target && target !== 'home') {
    const tool = getToolById(target);
    state.files = tool.multiple ? pair : [pair[0]];
    initToolDefaults(target);
    renderStudio();
    toast('Loaded sample PDF(s) locally', 'success');
    return;
  }
  state.heroStagedFiles = pair;
  renderSmartSuggestions();
  toast('Generated 2 sample PDFs in memory — pick any tool or Workflow!', 'success');
}

// ---------------------------------------------------------
// Navigation Helpers
// ---------------------------------------------------------
function setActiveView(view) {
  state.view = view;
  $('#home-view').hidden = view !== 'home';
  $('#studio-view').hidden = view !== 'tool';
  $('#workflows-view').hidden = view !== 'workflows';
  $('#nav-tools')?.classList.toggle('is-active', view !== 'workflows');
  $('#nav-workflows')?.classList.toggle('is-active', view === 'workflows');
}

function goHome() {
  state.activeToolId = null;
  state.lastResult = null;
  window.location.hash = '#/';
  setActiveView('home');
}

function openWorkflowsView(initialFiles = null) {
  if (initialFiles?.length) state.workflowFiles = [...initialFiles];
  window.location.hash = '#/workflows';
  setActiveView('workflows');
  renderWorkflowsView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------------------------------------------------
// Home View: Smart Dropzone, Pinned Strip & Tool Bento
// ---------------------------------------------------------
function renderSmartSuggestions() {
  const box = $('#smart-suggestions');
  const files = state.heroStagedFiles;
  if (!files.length) {
    box.hidden = true;
    return;
  }
  const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  const imgs = files.filter((f) => f.type.startsWith('image/'));
  const docs = files.filter((f) => /\.(md|html?|txt)$/i.test(f.name));

  let suggested = [];
  if (docs.length && !pdfs.length) suggested = ['html-to-pdf'];
  else if (imgs.length && !pdfs.length) suggested = ['images-to-pdf'];
  else if (pdfs.length === 2) suggested = ['merge', 'compare', 'compress', 'watermark'];
  else if (pdfs.length > 2) suggested = ['merge', 'compress', 'sanitize'];
  else suggested = ['sign', 'edit', 'crop', 'split', 'compress', 'redact', 'pdf-to-markdown', 'nup'];

  box.hidden = false;
  box.innerHTML = `
    <div class="smart-suggestions-label">
      Staged <strong>${files.length} ${files.length === 1 ? 'file' : 'files'}</strong> (${formatBytes(files.reduce((s, f) => s + f.size, 0))}) — launch immediately:
    </div>
    <div class="suggestion-pills">
      ${suggested
        .map((id, i) => {
          const t = getToolById(id);
          return `<button type="button" class="suggestion-pill ${i === 0 ? 'recommended' : ''}" data-launch-tool="${t.id}">
            <span>${esc(t.name)}</span>
            ${i === 0 ? '<span class="kbd">Best Match</span>' : ''}
          </button>`;
        })
        .join('')}
      ${pdfs.length ? `<button type="button" class="suggestion-pill" id="launch-staged-workflow">Run in Workflow →</button>` : ''}
      <button type="button" class="btn btn-ghost btn-sm" id="clear-hero-staged">Clear</button>
    </div>
  `;

  $$('[data-launch-tool]', box).forEach((btn) => {
    btn.addEventListener('click', () => {
      const staged = [...state.heroStagedFiles];
      state.heroStagedFiles = [];
      renderSmartSuggestions();
      openTool(btn.dataset.launchTool, staged);
    });
  });

  $('#launch-staged-workflow', box)?.addEventListener('click', () => {
    const staged = [...state.heroStagedFiles];
    state.heroStagedFiles = [];
    renderSmartSuggestions();
    openWorkflowsView(staged);
  });

  $('#clear-hero-staged', box)?.addEventListener('click', () => {
    state.heroStagedFiles = [];
    renderSmartSuggestions();
  });
}

function renderPinnedStrip() {
  const strip = $('#pinned-strip');
  const pinnedTools = state.pinnedIds.map(getToolById).filter(Boolean);
  if (!pinnedTools.length) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  strip.innerHTML = `
    <span class="pinned-label">★ Pinned</span>
    ${pinnedTools
      .map(
        (t) => `<button type="button" class="pinned-chip" data-open-pinned="${t.id}">
          <span style="color:${CATEGORY_META[t.category].color};display:inline-flex;">●</span>
          <span>${esc(t.name)}</span>
        </button>`
      )
      .join('')}
  `;
  $$('[data-open-pinned]', strip).forEach((btn) => {
    btn.addEventListener('click', () => openTool(btn.dataset.openPinned));
  });
}

function renderToolsGrid() {
  const grid = $('#tools-grid');
  const q = state.gridSearch.trim().toLowerCase();
  const filtered = TOOLS.filter((t) => {
    const catOk = state.category === 'all' || t.category === state.category;
    const qOk = !q || `${t.name} ${t.short} ${t.description} ${t.category}`.toLowerCase().includes(q);
    return catOk && qOk;
  });

  grid.innerHTML = filtered.length
    ? filtered
        .map((tool) => {
          const cat = CATEGORY_META[tool.category];
          const isPinned = state.pinnedIds.includes(tool.id);
          return `
        <div class="tool-card" role="button" tabindex="0" data-tool-id="${tool.id}"
          style="--card-accent:${cat.color}; --card-glow:${cat.glow};">
          <div class="tool-card-top">
            <span class="tool-icon">${tool.icon}</span>
            <div class="tool-card-badges">
              ${tool.isNew ? '<span class="new-badge">New</span>' : ''}
              <span class="tool-cat-tag">${esc(cat.label)}</span>
              <button type="button" class="pin-btn ${isPinned ? 'is-pinned' : ''}" data-pin-id="${tool.id}" title="${isPinned ? 'Unpin tool' : 'Pin to top bar'}">★</button>
            </div>
          </div>
          <h3>${esc(tool.name)}</h3>
          <p>${esc(tool.description)}</p>
          <div class="tool-card-foot">
            <span class="mono">${tool.wasmExport ? tool.wasmExport : 'local canvas / pdf-lib'}</span>
            <span class="tool-arrow" aria-hidden="true">→</span>
          </div>
        </div>`;
        })
        .join('')
    : `<div style="grid-column:1/-1;text-align:center;padding:36px;color:var(--text-muted);">No tools matched "${esc(state.gridSearch)}".</div>`;

  $$('.tool-card', grid).forEach((card) => {
    card.addEventListener('pointermove', (e) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    });
    card.addEventListener('click', (e) => {
      const pinBtn = e.target.closest('[data-pin-id]');
      if (pinBtn) {
        e.stopPropagation();
        togglePin(pinBtn.dataset.pinId);
        return;
      }
      const initial = state.heroStagedFiles.length ? [...state.heroStagedFiles] : [];
      state.heroStagedFiles = [];
      renderSmartSuggestions();
      openTool(card.dataset.toolId, initial);
    });
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openTool(card.dataset.toolId);
      }
    });
  });
}

// ---------------------------------------------------------
// Studio Workspace: All Tools
// ---------------------------------------------------------
function initToolDefaults(toolId) {
  state.lastResult = null;
  state.previewPage = 1;
  state.detectedForms = [];
  const first = state.files[0];
  const pages = first?.meta?.page_count || 1;

  state.pagePlan = Array.from({ length: Math.max(1, pages) }, (_, idx) => ({
    index: idx,
    rotation: 0,
    excluded: false,
  }));

  const defaults = {
    merge: { filename: 'merged-bloodydocs.pdf' },
    split: { mode: 'range', range: pages > 1 ? `1-${Math.ceil(pages / 2)}` : '1', chunkSize: 2 },
    organize: {},
    nup: { layout: '2up', pageSize: 'a4', orientation: 'auto', margin: 20, drawBorders: true },
    compress: { level: 'balanced', stripMetadata: true },
    repair: {},
    inspect: {
      title: first?.meta?.title || '',
      author: first?.meta?.author || '',
      subject: first?.meta?.subject || '',
      keywords: '',
    },
    'images-to-pdf': { pageSize: 'a4', orientation: 'auto', margin: 24 },
    'pdf-to-images': { format: 'image/png', scale: 2 },
    'pdf-to-markdown': { includeFrontmatter: true, includePageBreaks: true },
    'html-to-pdf': {
      pageSize: 'a4',
      margin: 48,
      filename: 'bloodydocs-export.pdf',
      sourceText:
        first && !first.meta
          ? new TextDecoder().decode(first.bytes)
          : `# BloodyDocs v2 Release Notes

## Local-First Architecture
Every PDF operation runs strictly inside your browser tab.

- Zero uploads and zero cloud queues
- Powered by Blood compiled to freestanding WebAssembly
- Supports every registered tool + Custom Reusable Workflows

## Next Steps
Edit this Markdown or paste HTML on the left and click **Generate PDF**.`,
    },
    'extract-text': {},
    sign: {
      mode: 'draw',
      typedText: 'Riz Perdana',
      typedStyle: 'script',
      inkColor: '#0f172a',
      sigWidthPct: 0.28,
      allPages: false,
      signatureDataUrl: null,
      placements: [],
    },
    edit: {
      activeKind: 'text', // 'text' | 'highlight' | 'stamp' | 'rect'
      text: 'Reviewed & verified',
      stampLabel: 'APPROVED',
      color: '#f43f5e',
      size: 13,
      annotations: [],
    },
    crop: { top: 24, right: 24, bottom: 24, left: 24, range: '' },
    watermark: {
      mode: 'text',
      text: 'CONFIDENTIAL',
      angle: 45,
      opacity: 0.22,
      size: 44,
      color: '#f43f5e',
      tiled: false,
      logoBytes: null,
      logoName: '',
      logoType: 'image/png',
      logoScale: 0.28,
    },
    'page-numbers': { position: 'bottom-center', format: 'page-of', prefix: '', startAt: 1, size: 11 },
    rotate: { angle: 90, range: '' },
    forms: { flattenOnSave: false, newFieldName: 'full_name', newFieldKind: 'text', newFields: [] },
    redact: { boxes: [], redactEmails: true, redactPhones: false, customKeyword: '' },
    compare: {},
    sanitize: {},
  };
  state.options = { ...(defaults[toolId] || {}) };

  if (toolId === 'forms' && first) {
    inspectFormFields(first.bytes).then((fields) => {
      state.detectedForms = fields;
      if (state.activeToolId === 'forms') renderStudio();
    });
  }
}

function openTool(toolId, initialFiles = []) {
  const tool = getToolById(toolId);
  if (!tool) return;
  state.activeToolId = toolId;
  state.previewKey = null;
  state.previewPage = 1;

  if (initialFiles.length) {
    const wantsImages = toolId === 'images-to-pdf';
    const wantsText = toolId === 'html-to-pdf';
    const matching = initialFiles.filter((f) => {
      if (wantsImages) return f.type.startsWith('image/');
      if (wantsText) return /\.(md|html?|txt)$/i.test(f.name) || f.type.startsWith('text/');
      return f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    });
    state.files = tool.multiple ? matching : matching.slice(0, 1);
  } else {
    state.files = [];
  }

  initToolDefaults(toolId);
  window.location.hash = `#/tool/${toolId}`;
  setActiveView('tool');
  renderStudio();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

const CANVAS_TOOLS = new Set(['sign', 'crop', 'edit', 'redact']);

function renderStudio() {
  const tool = getToolById(state.activeToolId);
  if (!tool) return;
  const cat = CATEGORY_META[tool.category];
  const root = $('#studio-view');
  const canRun = (tool.id === 'html-to-pdf' || state.files.length >= tool.minFiles) && !state.busy;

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
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${
          tool.id !== 'images-to-pdf' && tool.id !== 'html-to-pdf'
            ? `<button type="button" class="btn btn-secondary btn-sm" id="studio-load-sample">Load Sample PDF${tool.multiple ? 's' : ''}</button>`
            : ''
        }
        ${state.files.length ? `<button type="button" class="btn btn-ghost btn-sm" id="studio-clear-files">Clear Queue</button>` : ''}
      </div>
    </div>

    <div class="studio-layout">
      <div class="studio-stage">
        <input type="file" id="studio-file-input" class="sr-only" ${tool.multiple ? 'multiple' : ''} accept="${tool.accept}" />

        ${tool.id === 'html-to-pdf' ? renderHtmlEditorStage() : renderStageFiles(tool)}

        ${!CANVAS_TOOLS.has(tool.id) ? renderPreviewPanel(state, tool) : ''}
        ${
          tool.id !== 'html-to-pdf'
            ? `<div class="stage-drop-mini" id="studio-dropzone">
                <div style="font-weight:600;font-size:14px;">
                  ${
                    state.files.length
                      ? tool.multiple
                        ? 'Drop more files to append'
                        : 'Drop another file to replace'
                      : `Drop ${tool.id === 'images-to-pdf' ? 'PNG, JPG, or WebP images' : tool.id === 'compare' ? '2 PDF files (Version A & Version B)' : 'PDF file(s)'} here`
                  }
                </div>
                <button type="button" class="btn btn-secondary btn-sm" id="studio-browse-btn">Browse Computer</button>
              </div>`
            : ''
        }

        ${tool.id === 'organize' && state.files.length ? renderOrganizerGrid(state) : ''}
        ${CANVAS_TOOLS.has(tool.id) && state.files.length ? renderInteractiveCanvasShell(tool) : ''}
        ${tool.id === 'forms' && state.files.length ? renderFormsStage() : ''}
        ${state.lastResult ? renderResultPanel(tool, state.lastResult) : ''}
      </div>

      <aside class="studio-inspector">
        <div class="inspector-section">
          <div class="inspector-title">Parameters &amp; Controls</div>
          ${renderInspectorFields(tool)}
          <button type="button" class="btn btn-primary run-cta" id="run-tool-btn" ${canRun ? '' : 'disabled'}>
            ${state.busy ? 'Processing locally...' : getActionLabel(tool)}
          </button>
          ${
            tool.id !== 'html-to-pdf' && state.files.length < tool.minFiles
              ? `<div style="font-size:12px;color:var(--text-muted);text-align:center;">Add at least ${tool.minFiles} ${tool.minFiles === 1 ? 'file' : 'files'} to continue</div>`
              : ''
          }
        </div>
      </aside>
    </div>
  `;

  bindStudioEvents(tool);
  if (CANVAS_TOOLS.has(tool.id) && state.files.length) {
    mountLiveCanvasStage(tool);
  }
  if (!CANVAS_TOOLS.has(tool.id)) {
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
  if (tool.id === 'compare' && state.lastResult?.kind === 'compare') {
    mountCompareCanvases();
  }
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
    split: state.options.mode === 'range' ? 'Extract Selected Pages' : 'Split & Download ZIP',
    organize: 'Apply Page Layout',
    nup: `Build ${String(state.options.layout || '2up').toUpperCase()} PDF`,
    compress: 'Compress PDF',
    repair: 'Repair & Rebuild PDF',
    inspect: 'Save Updated Metadata',
    'images-to-pdf': 'Build PDF from Images',
    'pdf-to-images': 'Render All Pages',
    'pdf-to-markdown': 'Convert to Markdown (.md)',
    'html-to-pdf': 'Generate Vector PDF',
    'extract-text': 'Extract Document Text',
    sign: 'Embed Signature & Export PDF',
    edit: `Save ${state.options.annotations?.length || ''} Annotation(s)`,
    crop: 'Apply Crop to PDF',
    watermark: 'Apply Watermark',
    'page-numbers': 'Stamp Page Numbers',
    rotate: 'Rotate PDF',
    forms: 'Save Filled / Updated Form PDF',
    redact: 'Permanently Burn Redactions',
    compare: 'Compare Documents',
    sanitize: 'Sanitize & Flatten PDF',
  };
  return map[tool.id] || 'Process Document';
}

function renderHtmlEditorStage() {
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <strong style="font-size:14px;">Markdown or HTML Source</strong>
      <button type="button" class="btn btn-secondary btn-xs" id="studio-browse-btn">Load .md / .html File</button>
    </div>
    <textarea class="textarea" id="html-source-input" style="min-height:300px;" data-opt="sourceText">${esc(state.options.sourceText || '')}</textarea>
  `;
}

function renderStageFiles(tool) {
  if (!state.files.length) return '';
  return `
    ${
      tool.multiple && state.files.length > 1
        ? `<div class="queue-toolbar">
            <span>${state.files.length} files queued (${formatBytes(state.files.reduce((s, f) => s + f.size, 0))})</span>
            <div class="queue-sort-btns">
              <button type="button" class="btn btn-secondary btn-xs" data-sort-q="az">Sort A→Z</button>
              <button type="button" class="btn btn-secondary btn-xs" data-sort-q="za">Sort Z→A</button>
              <button type="button" class="btn btn-secondary btn-xs" data-sort-q="size">By Size</button>
              <button type="button" class="btn btn-secondary btn-xs" data-sort-q="rev">Reverse</button>
            </div>
          </div>`
        : ''
    }
    <div class="file-list" id="file-list">
      ${state.files
        .map(
          (f, idx) => `
        <div class="file-item" draggable="${tool.multiple ? 'true' : 'false'}" data-idx="${idx}">
          <span class="file-index">${tool.id === 'compare' ? (idx === 0 ? 'A' : 'B') : idx + 1}</span>
          <div class="file-meta">
            <div class="file-name">${esc(f.name)}</div>
            <div class="file-stats mono">
              <span>${formatBytes(f.size)}</span>
              ${f.meta ? `<span>${f.meta.page_count} ${f.meta.page_count === 1 ? 'page' : 'pages'}</span><span>PDF ${esc(f.meta.version)}</span>` : `<span>${esc(f.type)}</span>`}
            </div>
          </div>
          <div class="file-actions">
            ${tool.multiple && idx > 0 ? `<button type="button" class="mini-icon-btn" data-move="${idx}:-1" title="Move up">↑</button>` : ''}
            ${tool.multiple && idx < state.files.length - 1 ? `<button type="button" class="mini-icon-btn" data-move="${idx}:1" title="Move down">↓</button>` : ''}
            <button type="button" class="mini-icon-btn danger" data-remove="${idx}" title="Remove">✕</button>
          </div>
        </div>`
        )
        .join('')}
    </div>
  `;
}

function renderPageOrganizerGrid() {
  return `
    <div style="margin-top:16px;">
      <div style="font-size:13px;font-weight:600;color:var(--text-secondary);">
        Page Layout (${state.pagePlan.filter((p) => !p.excluded).length} active of ${state.pagePlan.length})
      </div>
      <div class="pages-grid">
        ${state.pagePlan
          .map(
            (p, pos) => `
          <div class="page-tile ${p.excluded ? 'is-excluded' : ''}">
            <div class="page-sheet" style="transform: rotate(${p.rotation}deg);">${p.index + 1}</div>
            <div style="font-size:11px;color:var(--text-muted);" class="mono">${p.rotation ? `${p.rotation}°` : `Page ${p.index + 1}`}</div>
            <div class="page-tile-controls">
              <button type="button" class="mini-icon-btn" data-page-act="left:${pos}" title="Move earlier">←</button>
              <button type="button" class="mini-icon-btn" data-page-act="rot:${pos}" title="Rotate 90°">↻</button>
              <button type="button" class="mini-icon-btn" data-page-act="dup:${pos}" title="Duplicate page">❐</button>
              <button type="button" class="mini-icon-btn ${p.excluded ? '' : 'danger'}" data-page-act="toggle:${pos}" title="${p.excluded ? 'Restore' : 'Delete'}">${p.excluded ? '+' : '✕'}</button>
              <button type="button" class="mini-icon-btn" data-page-act="right:${pos}" title="Move later">→</button>
            </div>
          </div>`
          )
          .join('')}
      </div>
    </div>
  `;
}

function renderInteractiveCanvasShell(tool) {
  const hintMap = {
    sign: 'Click anywhere on the page preview to place your signature.',
    crop: 'Adjust Top / Right / Bottom / Left margins in the sidebar — shaded region will be trimmed.',
    edit: `Click anywhere on the page preview to place a "${state.options.activeKind}" annotation.`,
    redact: 'Click & drag directly on the page preview to draw permanent black redaction boxes.',
  };
  const totalPages = state.files[0]?.meta?.page_count || state.previewMeta.numPages || 1;

  return `
    <div class="canvas-workspace">
      <div class="canvas-topbar">
        <span style="color:var(--text-secondary);">${esc(hintMap[tool.id])}</span>
        <div style="display:flex;align-items:center;gap:6px;">
          <button type="button" class="btn btn-secondary btn-xs" id="prev-preview-page" ${state.previewPage <= 1 ? 'disabled' : ''}>←</button>
          <span class="mono">Page ${state.previewPage} / ${totalPages}</span>
          <button type="button" class="btn btn-secondary btn-xs" id="next-preview-page" ${state.previewPage >= totalPages ? 'disabled' : ''}>→</button>
        </div>
      </div>
      <div class="canvas-viewport">
        <div class="page-canvas-wrap" id="page-canvas-wrap">
          <canvas class="pdf-render-canvas" id="live-pdf-canvas"></canvas>
          <div class="page-overlay-layer" id="page-overlay-layer"></div>
        </div>
      </div>
    </div>
  `;
}

function renderFormsStage() {
  const existing = state.detectedForms;
  const created = state.options.newFields || [];
  return `
    <div style="margin-top:16px;display:flex;flex-direction:column;gap:14px;">
      <div>
        <strong style="font-size:14px;">Detected Interactive Form Fields (${existing.length})</strong>
        ${
          existing.length
            ? `<div style="display:flex;flex-direction:column;gap:10px;margin-top:10px;">
                ${existing
                  .map(
                    (f, idx) => `
                  <div class="field">
                    <label><span class="mono">${esc(f.name)}</span><span>${esc(f.kind)}</span></label>
                    ${
                      f.kind === 'checkbox'
                        ? `<label class="checkbox-row"><input type="checkbox" data-form-fill="${idx}" ${f.value ? 'checked' : ''} /><span>Checked</span></label>`
                        : `<input class="input" data-form-fill="${idx}" value="${esc(f.value || '')}" placeholder="Enter value..." />`
                    }
                  </div>`
                  )
                  .join('')}
              </div>`
            : `<div style="font-size:12.5px;color:var(--text-muted);margin-top:6px;">No existing AcroForm fields detected in this PDF. Use the sidebar to add new fillable text or checkbox fields!</div>`
        }
      </div>

      ${
        created.length
          ? `<div>
              <strong style="font-size:13.5px;">New Fields Queued to Insert (${created.length})</strong>
              <div class="file-list" style="margin-top:8px;">
                ${created
                  .map(
                    (nf, i) => `
                  <div class="file-item">
                    <span class="file-index">${i + 1}</span>
                    <div class="file-meta">
                      <div class="file-name mono">${esc(nf.name)}</div>
                      <div class="file-stats">${esc(nf.kind)} · Page ${nf.page} · (x:${nf.x}, y:${nf.y})</div>
                    </div>
                    <button type="button" class="mini-icon-btn danger" data-del-newfield="${i}">✕</button>
                  </div>`
                  )
                  .join('')}
              </div>
            </div>`
          : ''
      }
    </div>
  `;
}

function renderInspectorFields(tool) {
  const o = state.options;
  switch (tool.id) {
    case 'merge':
      return `
        <div class="field">
          <label>Output Filename</label>
          <input class="input mono" data-opt="filename" value="${esc(o.filename || 'merged-bloodydocs.pdf')}" />
        </div>
        <div style="font-size:12.5px;color:var(--text-muted);">Drag cards or use Sort A→Z / Z→A / Size / Reverse above the file list.</div>`;

    case 'split':
      return `
        <div class="field">
          <label>Split Mode</label>
          <div class="segmented">
            ${[
              ['range', 'Range'],
              ['chunks', 'Every N'],
              ['burst', 'Burst ZIP'],
            ]
              .map(([k, lbl]) => `<button type="button" class="${o.mode === k ? 'is-active' : ''}" data-seg="mode:${k}">${lbl}</button>`)
              .join('')}
          </div>
        </div>
        ${
          o.mode === 'range'
            ? `<div class="field">
                <label>Page Range Expression</label>
                <input class="input mono" data-opt="range" placeholder="1-3, 5, 7-9" value="${esc(o.range || '')}" />
              </div>`
            : o.mode === 'chunks'
            ? `<div class="field">
                <label>Pages per Output PDF (exported as .zip)</label>
                <input type="number" min="1" class="input mono" data-opt="chunkSize" value="${esc(o.chunkSize || 2)}" />
              </div>`
            : `<div style="font-size:12.5px;color:var(--text-secondary);">Exports every single page as its own standalone PDF bundled into one offline <code>.zip</code> archive.</div>`
        }`;

    case 'organize':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Reorder (←/→), rotate 90° (↻), <strong>duplicate</strong> (❐), or delete (✕) pages using the visual tiles on the left.</div>`;

    case 'nup':
      return `
        <div class="field">
          <label>Pages Per Sheet</label>
          <div class="segmented">
            ${[
              ['1up', '1-Up Resize'],
              ['2up', '2-Up'],
              ['4up', '4-Up'],
              ['6up', '6-Up'],
            ]
              .map(([k, lbl]) => `<button type="button" class="${o.layout === k ? 'is-active' : ''}" data-seg="layout:${k}">${lbl}</button>`)
              .join('')}
          </div>
        </div>
        <div class="field">
          <label>Target Sheet Size</label>
          <div class="segmented">
            <button type="button" class="${o.pageSize === 'a4' ? 'is-active' : ''}" data-seg="pageSize:a4">A4</button>
            <button type="button" class="${o.pageSize === 'letter' ? 'is-active' : ''}" data-seg="pageSize:letter">Letter</button>
          </div>
        </div>
        <div class="field">
          <label><span>Outer Margin</span><span class="mono">${o.margin ?? 20} pt</span></label>
          <input type="range" min="0" max="54" step="2" value="${o.margin ?? 20}" data-range="margin" />
        </div>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="drawBorders" ${o.drawBorders ? 'checked' : ''} />
          <span>Draw subtle frame borders around each page</span>
        </label>`;

    case 'compress':
      return `
        <div class="field">
          <label>Compression Profile</label>
          <div class="segmented">
            ${['light', 'balanced', 'maximum']
              .map((lvl) => `<button type="button" class="${o.level === lvl ? 'is-active' : ''}" data-seg="level:${lvl}">${lvl[0].toUpperCase() + lvl.slice(1)}</button>`)
              .join('')}
          </div>
        </div>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="stripMetadata" ${o.stripMetadata ? 'checked' : ''} />
          <span>Strip unused metadata &amp; producer tags</span>
        </label>`;

    case 'repair':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Scans for embedded <code>%PDF-</code> headers, trims corrupt leading/trailing bytes after <code>%%EOF</code>, and reconstructs a valid PDF 1.7 xref table.</div>`;

    case 'inspect': {
      const meta = state.files[0]?.meta;
      return `
        ${
          meta
            ? `<div class="diag-grid">
                <div class="diag-stat"><div class="diag-stat-label">Version</div><div class="diag-stat-val">PDF ${esc(meta.version)}</div></div>
                <div class="diag-stat"><div class="diag-stat-label">Pages / Objects</div><div class="diag-stat-val">${meta.page_count} / ${meta.object_count}</div></div>
                <div class="diag-stat"><div class="diag-stat-label">AcroForms</div><div class="diag-stat-val">${meta.has_forms ? 'Yes' : 'None'}</div></div>
                <div class="diag-stat"><div class="diag-stat-label">Embedded JS</div><div class="diag-stat-val" style="color:${meta.has_js ? 'var(--warning)' : 'var(--success)'}">${meta.has_js ? 'Detected' : 'Clean'}</div></div>
              </div>`
            : ''
        }
        <div class="field"><label>Title</label><input class="input" data-opt="title" value="${esc(o.title || '')}" /></div>
        <div class="field"><label>Author</label><input class="input" data-opt="author" value="${esc(o.author || '')}" /></div>
        <div class="field"><label>Subject</label><input class="input" data-opt="subject" value="${esc(o.subject || '')}" /></div>
        <div class="field"><label>Keywords</label><input class="input" data-opt="keywords" value="${esc(o.keywords || '')}" /></div>`;
    }

    case 'images-to-pdf':
      return `
        <div class="field">
          <label>Page Size</label>
          <div class="segmented">
            ${[['fit', 'Fit'], ['a4', 'A4'], ['letter', 'Letter']]
              .map(([k, lbl]) => `<button type="button" class="${o.pageSize === k ? 'is-active' : ''}" data-seg="pageSize:${k}">${lbl}</button>`)
              .join('')}
          </div>
        </div>
        <div class="field">
          <label>Orientation</label>
          <div class="segmented">
            ${['auto', 'portrait', 'landscape']
              .map((k) => `<button type="button" class="${o.orientation === k ? 'is-active' : ''}" data-seg="orientation:${k}">${k[0].toUpperCase() + k.slice(1)}</button>`)
              .join('')}
          </div>
        </div>
        <div class="field">
          <label><span>Margin</span><span class="mono">${o.margin ?? 24} pt</span></label>
          <input type="range" min="0" max="64" step="4" value="${o.margin ?? 24}" data-range="margin" />
        </div>`;

    case 'pdf-to-images':
      return `
        <div class="field">
          <label>Image Format</label>
          <div class="segmented">
            <button type="button" class="${o.format === 'image/png' ? 'is-active' : ''}" data-seg="format:image/png">PNG</button>
            <button type="button" class="${o.format === 'image/jpeg' ? 'is-active' : ''}" data-seg="format:image/jpeg">JPEG</button>
          </div>
        </div>
        <div class="field">
          <label>Resolution</label>
          <div class="segmented">
            ${[[1, '1×'], [2, '2× HD'], [3, '3× Print']]
              .map(([s, lbl]) => `<button type="button" class="${Number(o.scale) === s ? 'is-active' : ''}" data-seg="scale:${s}">${lbl}</button>`)
              .join('')}
          </div>
        </div>`;

    case 'pdf-to-markdown':
      return `
        <label class="checkbox-row">
          <input type="checkbox" data-chk="includeFrontmatter" ${o.includeFrontmatter ? 'checked' : ''} />
          <span>Include YAML frontmatter (filename &amp; page count)</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="includePageBreaks" ${o.includePageBreaks ? 'checked' : ''} />
          <span>Insert Markdown horizontal rules between pages</span>
        </label>
        <div style="font-size:12.5px;color:var(--text-muted);">Detects headings via relative font-size heuristics — ideal for feeding clean context into LLMs or Obsidian.</div>`;

    case 'html-to-pdf':
      return `
        <div class="field">
          <label>Output Filename</label>
          <input class="input mono" data-opt="filename" value="${esc(o.filename || 'bloodydocs-export.pdf')}" />
        </div>
        <div class="field">
          <label>Page Size</label>
          <div class="segmented">
            <button type="button" class="${o.pageSize === 'a4' ? 'is-active' : ''}" data-seg="pageSize:a4">A4</button>
            <button type="button" class="${o.pageSize === 'letter' ? 'is-active' : ''}" data-seg="pageSize:letter">Letter</button>
          </div>
        </div>
        <div class="field">
          <label><span>Margins</span><span class="mono">${o.margin ?? 48} pt</span></label>
          <input type="range" min="24" max="80" step="4" value="${o.margin ?? 48}" data-range="margin" />
        </div>`;

    case 'extract-text':
      return `<div style="font-size:13px;color:var(--text-secondary);">Extracts readable text streams page by page into plain UTF-8 text.</div>`;

    case 'sign':
      return `
        <div class="field">
          <label>Signature Source</label>
          <div class="segmented">
            ${[['draw', 'Draw Pad'], ['type', 'Type'], ['upload', 'Upload PNG']]
              .map(([k, lbl]) => `<button type="button" class="${o.mode === k ? 'is-active' : ''}" data-seg="mode:${k}">${lbl}</button>`)
              .join('')}
          </div>
        </div>
        ${
          o.mode === 'draw'
            ? `<div class="sig-pad-wrap"><canvas class="sig-pad-canvas" id="sig-pad-canvas"></canvas></div>
               <div style="display:flex;justify-content:space-between;align-items:center;">
                 <div class="swatch-row">
                   ${['#0f172a', '#1d4ed8', '#e11d48']
                     .map((hex) => `<button type="button" class="swatch ${o.inkColor === hex ? 'is-active' : ''}" style="background:${hex}" data-seg="inkColor:${hex}"></button>`)
                     .join('')}
                 </div>
                 <button type="button" class="btn btn-ghost btn-xs" id="clear-sig-pad">Clear Pad</button>
               </div>`
            : o.mode === 'type'
            ? `<div class="field">
                 <label>Full Name / Initials</label>
                 <input class="input" id="typed-sig-input" data-opt="typedText" value="${esc(o.typedText || '')}" />
               </div>
               <div class="segmented">
                 ${[['script', 'Script'], ['modern', 'Modern'], ['mono', 'Mono']]
                   .map(([k, lbl]) => `<button type="button" class="${o.typedStyle === k ? 'is-active' : ''}" data-seg="typedStyle:${k}">${lbl}</button>`)
                   .join('')}
               </div>
               <button type="button" class="btn btn-secondary btn-sm" id="apply-typed-sig">Use Typed Signature</button>`
            : `<input type="file" id="sig-upload-input" accept="image/png,image/jpeg" class="input" />`
        }
        <div class="field">
          <label><span>Signature Width</span><span class="mono">${Math.round((o.sigWidthPct || 0.28) * 100)}% of page</span></label>
          <input type="range" min="0.12" max="0.55" step="0.02" value="${o.sigWidthPct || 0.28}" data-range="sigWidthPct" />
        </div>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="allPages" ${o.allPages ? 'checked' : ''} />
          <span>Stamp placement onto every page</span>
        </label>
        <div style="font-size:12px;color:var(--text-muted);">Placements on document: <strong class="mono">${o.placements?.length || 0}</strong> (click preview to place, or export defaults to bottom-right).</div>`;

    case 'edit':
      return `
        <div class="field">
          <label>Annotation Tool</label>
          <div class="segmented">
            ${[['text', 'Text'], ['highlight', 'Highlight'], ['stamp', 'Stamp'], ['rect', 'Box']]
              .map(([k, lbl]) => `<button type="button" class="${o.activeKind === k ? 'is-active' : ''}" data-seg="activeKind:${k}">${lbl}</button>`)
              .join('')}
          </div>
        </div>
        ${
          o.activeKind === 'text'
            ? `<div class="field"><label>Text Note</label><input class="input" data-opt="text" value="${esc(o.text || '')}" /></div>`
            : o.activeKind === 'stamp'
            ? `<div class="field">
                 <label>Status Stamp</label>
                 <div class="segmented">
                   ${['APPROVED', 'DRAFT', 'URGENT']
                     .map((s) => `<button type="button" class="${o.stampLabel === s ? 'is-active' : ''}" data-seg="stampLabel:${s}">${s}</button>`)
                     .join('')}
                 </div>
               </div>`
            : ''
        }
        <div class="field">
          <label>Color</label>
          <div class="swatch-row">
            ${['#f43f5e', '#10b981', '#2563eb', '#8b5cf6', '#0f172a']
              .map((hex) => `<button type="button" class="swatch ${o.color === hex ? 'is-active' : ''}" style="background:${hex}" data-seg="color:${hex}"></button>`)
              .join('')}
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--text-muted);">
          <span>Placed items: <strong class="mono">${o.annotations?.length || 0}</strong></span>
          ${o.annotations?.length ? `<button type="button" class="btn btn-ghost btn-xs" id="clear-annotations">Clear All</button>` : ''}
        </div>`;

    case 'crop':
      return `
        <div class="grid-2">
          <div class="field"><label>Top (pt)</label><input type="number" min="0" max="400" class="input mono" data-num="top" value="${o.top}" /></div>
          <div class="field"><label>Bottom (pt)</label><input type="number" min="0" max="400" class="input mono" data-num="bottom" value="${o.bottom}" /></div>
          <div class="field"><label>Left (pt)</label><input type="number" min="0" max="300" class="input mono" data-num="left" value="${o.left}" /></div>
          <div class="field"><label>Right (pt)</label><input type="number" min="0" max="300" class="input mono" data-num="right" value="${o.right}" /></div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-xs" data-crop-preset="0,0,0,0">Reset</button>
          <button type="button" class="btn btn-secondary btn-xs" data-crop-preset="36,36,36,36">Trim 0.5"</button>
          <button type="button" class="btn btn-secondary btn-xs" data-crop-preset="72,72,72,72">Trim 1.0"</button>
        </div>
        <div class="field">
          <label>Target Pages (blank = all)</label>
          <input class="input mono" data-opt="range" placeholder="e.g. 1-3" value="${esc(o.range || '')}" />
        </div>`;

    case 'watermark':
      return `
        <div class="field">
          <label>Watermark Type</label>
          <div class="segmented">
            <button type="button" class="${o.mode !== 'image' ? 'is-active' : ''}" data-seg="mode:text">Text</button>
            <button type="button" class="${o.mode === 'image' ? 'is-active' : ''}" data-seg="mode:image">Logo Image</button>
          </div>
        </div>
        ${
          o.mode === 'image'
            ? `<div class="field">
                 <label>Upload PNG / JPG Logo</label>
                 <input type="file" id="wm-logo-input" accept="image/png,image/jpeg" class="input" />
                 ${o.logoName ? `<span style="font-size:11.5px;color:var(--success)">Loaded: ${esc(o.logoName)}</span>` : ''}
               </div>
               <div class="field">
                 <label><span>Logo Scale</span><span class="mono">${Math.round((o.logoScale ?? 0.28) * 100)}%</span></label>
                 <input type="range" min="0.1" max="0.8" step="0.02" value="${o.logoScale ?? 0.28}" data-range="logoScale" />
               </div>`
            : `<div class="field"><label>Watermark Text</label><input class="input" data-opt="text" value="${esc(o.text || 'CONFIDENTIAL')}" /></div>
               <div class="field">
                 <label><span>Font Size</span><span class="mono">${o.size ?? 44} pt</span></label>
                 <input type="range" min="16" max="88" step="2" value="${o.size ?? 44}" data-range="size" />
               </div>
               <div class="swatch-row">
                 ${['#f43f5e', '#0f172a', '#64748b', '#2563eb', '#10b981']
                   .map((hex) => `<button type="button" class="swatch ${o.color === hex ? 'is-active' : ''}" style="background:${hex}" data-seg="color:${hex}"></button>`)
                   .join('')}
               </div>
               <label class="checkbox-row"><input type="checkbox" data-chk="tiled" ${o.tiled ? 'checked' : ''} /><span>Repeat as tiled pattern</span></label>`
        }
        <div class="field">
          <label><span>Opacity</span><span class="mono">${Math.round((o.opacity ?? 0.22) * 100)}%</span></label>
          <input type="range" min="0.06" max="0.85" step="0.02" value="${o.opacity ?? 0.22}" data-range="opacity" />
        </div>
        <div class="field">
          <label><span>Angle</span><span class="mono">${o.angle ?? 45}°</span></label>
          <input type="range" min="-90" max="90" step="5" value="${o.angle ?? 45}" data-range="angle" />
        </div>`;

    case 'page-numbers': {
      const cells = ['top-left','top-center','top-right','middle-left','middle-center','middle-right','bottom-left','bottom-center','bottom-right'];
      return `
        <div class="field">
          <label>Anchor Grid</label>
          <div class="pos-grid">
            ${cells.map((c) => `<button type="button" class="pos-cell ${o.position === c ? 'is-active' : ''}" data-seg="position:${c}" title="${c}">•</button>`).join('')}
          </div>
        </div>
        <div class="field">
          <label>Format</label>
          <div class="segmented">
            ${[['page-of', 'Page 1 of N'], ['slash', '1 / N'], ['num', '1']]
              .map(([k, lbl]) => `<button type="button" class="${o.format === k ? 'is-active' : ''}" data-seg="format:${k}">${lbl}</button>`)
              .join('')}
          </div>
        </div>
        <div class="grid-2">
          <div class="field"><label>Prefix</label><input class="input" data-opt="prefix" placeholder="e.g. Doc — " value="${esc(o.prefix || '')}" /></div>
          <div class="field"><label>Start At</label><input type="number" min="1" class="input mono" data-opt="startAt" value="${esc(o.startAt ?? 1)}" /></div>
        </div>`;
    }

    case 'rotate':
      return `
        <div class="field">
          <label>Rotation Angle</label>
          <div class="segmented">
            ${[90, 180, 270].map((deg) => `<button type="button" class="${Number(o.angle) === deg ? 'is-active' : ''}" data-seg="angle:${deg}">${deg}° CW</button>`).join('')}
          </div>
        </div>
        <div class="field"><label>Target Pages (optional)</label><input class="input mono" data-opt="range" placeholder="Blank = all, or 1, 3-4" value="${esc(o.range || '')}" /></div>`;

    case 'forms':
      return `
        <div class="field">
          <label>Add New Fillable Field</label>
          <input class="input mono" id="new-field-name" placeholder="field_name (e.g. client_email)" value="${esc(o.newFieldName || '')}" data-opt="newFieldName" />
        </div>
        <div class="segmented">
          <button type="button" class="${o.newFieldKind === 'text' ? 'is-active' : ''}" data-seg="newFieldKind:text">Text Input</button>
          <button type="button" class="${o.newFieldKind === 'checkbox' ? 'is-active' : ''}" data-seg="newFieldKind:checkbox">Checkbox</button>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="add-new-form-field">+ Insert Field on Page 1</button>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="flattenOnSave" ${o.flattenOnSave ? 'checked' : ''} />
          <span>Flatten form fields on export (lock values)</span>
        </label>`;

    case 'redact':
      return `
        <div style="font-size:12.5px;color:var(--text-secondary);">
          Drawn redaction boxes: <strong class="mono">${o.boxes?.length || 0}</strong>
          ${o.boxes?.length ? `<button type="button" class="btn btn-ghost btn-xs" id="clear-redactions" style="margin-left:8px;">Clear Boxes</button>` : ''}
        </div>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="redactEmails" ${o.redactEmails ? 'checked' : ''} />
          <span>Auto-redact all Email addresses</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" data-chk="redactPhones" ${o.redactPhones ? 'checked' : ''} />
          <span>Auto-redact Phone numbers</span>
        </label>
        <div class="field">
          <label>Auto-redact Custom Keyword</label>
          <input class="input" data-opt="customKeyword" placeholder="e.g. Confidential Co." value="${esc(o.customKeyword || '')}" />
        </div>
        <div style="font-size:11.5px;color:var(--success);padding:9px;border-radius:9px;background:var(--success-soft);border:1px solid rgba(16,185,129,0.28);">
          True destructive redaction: affected pages are rasterized with black boxes burned into pixels so hidden text cannot be copied.
        </div>`;

    case 'compare':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Load two PDFs (<strong>A</strong> and <strong>B</strong>) on the left to generate a side-by-side page visual comparison and exact line-by-line text diff.</div>`;

    case 'sanitize':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Strips <code>/Info</code>, XMP metadata, producer strings, and flattens AcroForm interactivity into a fresh PDF 1.7 structure.</div>`;

    case 'protect':
      return `
        <div class="field"><label>User Password (to open)</label><input class="input" data-opt="userPassword" placeholder="Required to open" /></div>
        <div class="field"><label>Owner Password (permissions)</label><input class="input" data-opt="ownerPassword" placeholder="Optional" /></div>
        <div style="font-size:12.5px;color:var(--text-muted);">Encrypts with AES-256. Leave user password blank for a restricted-but-open file.</div>`;

    case 'unlock':
      return `<div class="field"><label>Permission Password</label><input class="input" data-opt="password" placeholder="Leave blank if file opens freely" /></div>`;

    case 'remove-pages':
      return `<div class="field"><label>Pages to Remove</label><input class="input mono" data-opt="pages" placeholder="e.g. 1, 3-5" /></div>`;

    case 'extract-pages':
      return `<div class="field"><label>Pages to Extract</label><input class="input mono" data-opt="range" placeholder="e.g. 1-3, 5" /></div>`;

    case 'pdf-to-word':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Extracts page text into a real <code>.docx</code> with paragraphs and page breaks.</div>`;

    case 'pdf-to-powerpoint':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Renders each page to an image and builds one slide per page in a real <code>.pptx</code>.</div>`;

    case 'pdf-to-excel':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Pulls text lines into rows and columns of an <code>.xlsx</code> workbook.</div>`;

    case 'word-to-pdf':
    case 'powerpoint-to-pdf':
    case 'excel-to-pdf':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Converts Office files to PDF in-browser. <strong>.docx / .pptx / .xlsx</strong> supported.</div>`;

    case 'pdfa':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Stamps metadata and writes a PDF/A-oriented output for archival workflows.</div>`;

    case 'flatten':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Bakes form fields and annotations into static page content.</div>`;

    case 'grayscale':
      return `<div style="font-size:13px;color:var(--text-secondary);line-height:1.6;">Renders pages and converts every pixel to grayscale.</div>`;


    default:
      return '';
  }
}

// ---------------------------------------------------------
// Live Interactive Canvas Mounting (Sign / Crop / Edit / Redact)
// ---------------------------------------------------------
async function mountLiveCanvasStage(tool) {
  const canvas = $('#live-pdf-canvas');
  const overlay = $('#page-overlay-layer');
  if (!canvas || !overlay || !state.files[0]) return;

  const meta = await renderPdfPageToCanvas(state.files[0].bytes, state.previewPage, canvas, 540);
  state.previewMeta = meta;

  const paintOverlays = () => {
    overlay.innerHTML = '';
    if (tool.id === 'crop') {
      const { top, right, bottom, left } = state.options;
      const tPct = Math.min(45, (Number(top) / meta.heightPt) * 100);
      const bPct = Math.min(45, (Number(bottom) / meta.heightPt) * 100);
      const lPct = Math.min(45, (Number(left) / meta.widthPt) * 100);
      const rPct = Math.min(45, (Number(right) / meta.widthPt) * 100);
      overlay.innerHTML = `
        <div class="crop-shade" style="top:0;left:0;right:0;height:${tPct}%"></div>
        <div class="crop-shade" style="bottom:0;left:0;right:0;height:${bPct}%"></div>
        <div class="crop-shade" style="top:${tPct}%;bottom:${bPct}%;left:0;width:${lPct}%"></div>
        <div class="crop-shade" style="top:${tPct}%;bottom:${bPct}%;right:0;width:${rPct}%"></div>
        <div class="crop-frame" style="top:${tPct}%;right:${rPct}%;bottom:${bPct}%;left:${lPct}%"></div>`;
    } else if (tool.id === 'redact') {
      const pageBoxes = (state.options.boxes || []).filter((b) => b.page === state.previewPage);
      pageBoxes.forEach((b) => {
        const div = document.createElement('div');
        div.className = 'overlay-box is-redact';
        div.style.cssText = `left:${b.xPct * 100}%;top:${b.yPct * 100}%;width:${b.wPct * 100}%;height:${b.hPct * 100}%;`;
        div.innerHTML = `<button type="button" class="overlay-del" title="Remove">✕</button>`;
        div.querySelector('.overlay-del').addEventListener('click', (e) => {
          e.stopPropagation();
          state.options.boxes = state.options.boxes.filter((x) => x !== b);
          renderStudio();
        });
        overlay.appendChild(div);
      });
    } else if (tool.id === 'sign') {
      const list = (state.options.placements || []).filter((p) => p.page === state.previewPage);
      list.forEach((p) => {
        const div = document.createElement('div');
        div.className = 'overlay-box is-sign';
        div.style.cssText = `left:${p.xPct * 100}%;top:${p.yPct * 100}%;width:${p.wPct * 100}%;height:48px;`;
        div.innerHTML = state.options.signatureDataUrl
          ? `<img src="${state.options.signatureDataUrl}" style="max-width:100%;max-height:100%;object-fit:contain;" /><button type="button" class="overlay-del">✕</button>`
          : `<span>Signature</span><button type="button" class="overlay-del">✕</button>`;
        div.querySelector('.overlay-del').addEventListener('click', (e) => {
          e.stopPropagation();
          state.options.placements = state.options.placements.filter((x) => x !== p);
          renderStudio();
        });
        overlay.appendChild(div);
      });
    } else if (tool.id === 'edit') {
      const list = (state.options.annotations || []).filter((a) => a.page === state.previewPage);
      list.forEach((a) => {
        const div = document.createElement('div');
        div.className = `overlay-box ${a.kind === 'highlight' ? 'is-highlight' : 'is-annot'}`;
        div.style.cssText = `left:${a.xPct * 100}%;top:${a.yPct * 100}%;min-width:90px;min-height:22px;color:${a.color || '#f43f5e'};`;
        div.innerHTML = `<span>${esc(a.kind === 'highlight' ? '' : a.text || a.kind.toUpperCase())}</span><button type="button" class="overlay-del">✕</button>`;
        div.querySelector('.overlay-del').addEventListener('click', (e) => {
          e.stopPropagation();
          state.options.annotations = state.options.annotations.filter((x) => x !== a);
          renderStudio();
        });
        overlay.appendChild(div);
      });
    }
  };

  paintOverlays();

  // Pointer interactions for Redact (drag box), Sign (click place), Edit (click place)
  if (tool.id === 'redact') {
    let start = null;
    let draftEl = null;
    overlay.onpointerdown = (e) => {
      if (e.target.closest('.overlay-del')) return;
      const r = overlay.getBoundingClientRect();
      start = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
      draftEl = document.createElement('div');
      draftEl.className = 'overlay-box is-redact';
      overlay.appendChild(draftEl);
    };
    overlay.onpointermove = (e) => {
      if (!start || !draftEl) return;
      const r = overlay.getBoundingClientRect();
      const curX = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      const curY = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
      draftEl.style.left = `${Math.min(start.x, curX) * 100}%`;
      draftEl.style.top = `${Math.min(start.y, curY) * 100}%`;
      draftEl.style.width = `${Math.abs(curX - start.x) * 100}%`;
      draftEl.style.height = `${Math.abs(curY - start.y) * 100}%`;
    };
    overlay.onpointerup = (e) => {
      if (!start) return;
      const r = overlay.getBoundingClientRect();
      const endX = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      const endY = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
      const wPct = Math.abs(endX - start.x);
      const hPct = Math.abs(endY - start.y);
      if (wPct > 0.015 && hPct > 0.01) {
        state.options.boxes.push({
          page: state.previewPage,
          xPct: Math.min(start.x, endX),
          yPct: Math.min(start.y, endY),
          wPct,
          hPct,
        });
      }
      start = null;
      draftEl?.remove();
      draftEl = null;
      renderStudio();
    };
  } else if (tool.id === 'sign') {
    overlay.onclick = (e) => {
      if (e.target.closest('.overlay-del')) return;
      if (!state.options.signatureDataUrl) {
        if (state.options.mode === 'type') {
          state.options.signatureDataUrl = renderTypedSignatureDataUrl(state.options.typedText, {
            color: state.options.inkColor,
            style: state.options.typedStyle,
          });
        } else {
          toast('Draw or upload your signature in the right sidebar first!', 'error');
          return;
        }
      }
      const r = overlay.getBoundingClientRect();
      const xPct = Math.max(0, Math.min(0.85, (e.clientX - r.left) / r.width - (state.options.sigWidthPct || 0.28) / 2));
      const yPct = Math.max(0, Math.min(0.92, (e.clientY - r.top) / r.height - 0.04));
      state.options.placements.push({
        page: state.previewPage,
        xPct,
        yPct,
        wPct: state.options.sigWidthPct || 0.28,
      });
      renderStudio();
    };
  } else if (tool.id === 'edit') {
    overlay.onclick = (e) => {
      if (e.target.closest('.overlay-del')) return;
      const r = overlay.getBoundingClientRect();
      const xPct = Math.max(0.02, Math.min(0.82, (e.clientX - r.left) / r.width));
      const yPct = Math.max(0.02, Math.min(0.94, (e.clientY - r.top) / r.height));
      state.options.annotations.push({
        page: state.previewPage,
        kind: state.options.activeKind,
        text: state.options.activeKind === 'stamp' ? state.options.stampLabel : state.options.text,
        color: state.options.color,
        size: state.options.size || 13,
        xPct,
        yPct,
        wPct: 0.26,
      });
      renderStudio();
    };
  }
}

async function mountCompareCanvases() {
  const cA = $('#compare-canvas-a');
  const cB = $('#compare-canvas-b');
  if (cA && state.files[0]) await renderPdfPageToCanvas(state.files[0].bytes, 1, cA, 340);
  if (cB && state.files[1]) await renderPdfPageToCanvas(state.files[1].bytes, 1, cB, 340);
}

// ---------------------------------------------------------
// Result Panel Renderer (PDF, ZIP, Text/Markdown, Images, Compare)
// ---------------------------------------------------------
async function ensureResultPreviewPages(result) {
  if (!result || result.kind !== 'pdf' || !result.bytes || result.previewPages) return;
  try {
    result.previewPages = await getNumPages({
      id: `result-${Date.now()}`,
      name: result.filename || 'result.pdf',
      type: 'application/pdf',
      size: result.bytes.byteLength,
      bytes: result.bytes,
    });
  } catch {
    result.previewPages = 1;
  }
}

function renderResultPanel(tool, res) {
  const t = res.telemetry || {};

  if (res.kind === 'compare') {
    const d = res.diff;
    return `
      <div class="result-panel">
        <div class="result-top">
          <strong>Document Comparison Ready</strong>
          <div class="result-telemetry">
            <span class="telemetry-chip" style="color:var(--success)">+${d.added} added</span>
            <span class="telemetry-chip" style="color:var(--crimson-400)">-${d.removed} removed</span>
            <span class="telemetry-chip">${d.unchanged} unchanged</span>
            <span class="telemetry-chip">${t.durationMs} ms</span>
          </div>
        </div>
        <div class="compare-grid">
          <div class="compare-pane">
            <div style="font-size:12px;margin-bottom:8px;" class="mono">A: ${esc(res.metaA.name)} (${res.metaA.pages}p)</div>
            <canvas id="compare-canvas-a" style="width:100%;border-radius:6px;background:#fff;"></canvas>
          </div>
          <div class="compare-pane">
            <div style="font-size:12px;margin-bottom:8px;" class="mono">B: ${esc(res.metaB.name)} (${res.metaB.pages}p)</div>
            <canvas id="compare-canvas-b" style="width:100%;border-radius:6px;background:#fff;"></canvas>
          </div>
        </div>
        <div class="diff-list">
          ${d.hunks
            .map(
              (h) =>
                `<div class="diff-line ${h.type}">${h.type === 'add' ? '+ ' : h.type === 'del' ? '- ' : '  '}${esc(h.text)}</div>`
            )
            .join('')}
        </div>
      </div>`;
  }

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
          <strong>${res.isMarkdown ? 'LLM-Ready Markdown Generated' : 'Extracted Text Ready'}</strong>
          <div class="result-telemetry">
            <span class="telemetry-chip">${esc(t.engine)}</span>
            <span class="telemetry-chip">${t.durationMs} ms</span>
            <span class="telemetry-chip">${res.text.length.toLocaleString()} chars</span>
          </div>
        </div>
        <pre class="text-preview-box">${esc(res.text)}</pre>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="copy-extracted-text">${res.isMarkdown ? 'Copy Markdown for LLM' : 'Copy Text'}</button>
          <button type="button" class="btn btn-secondary btn-sm" id="download-result-btn">Download ${res.isMarkdown ? '.md' : '.txt'}</button>
        </div>
      </div>`;
  }

  if (res.kind === 'images') {
    return `
      <div class="result-panel">
        <div class="result-top">
          <strong>Rendered ${res.images.length} Page ${res.images.length === 1 ? 'Image' : 'Images'}</strong>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <span class="telemetry-chip">${t.durationMs} ms</span>
            <button type="button" class="btn btn-primary btn-sm" id="download-zip-btn">Download All as .ZIP</button>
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
                <a class="btn btn-secondary btn-xs" href="${im.dataUrl}" download="${esc(im.filename)}">Save</a>
              </div>
            </div>`
            )
            .join('')}
        </div>
      </div>`;
  }

  if (res.kind === 'zip') {
    return `
      <div class="result-panel">
        <div class="result-top">
          <div>
            <strong style="display:block;font-size:15px;">${esc(res.filename)}</strong>
            <div class="result-telemetry" style="margin-top:6px;">
              <span class="telemetry-chip">${res.fileCount} PDFs inside</span>
              <span class="telemetry-chip">${formatBytes(res.zipBytes.byteLength)}</span>
              <span class="telemetry-chip">${t.durationMs} ms</span>
            </div>
          </div>
          <button type="button" class="btn btn-primary" id="download-zip-btn">Download ZIP Archive</button>
        </div>
      </div>`;
  }

  const savedPct =
    t.inputBytes > 0 && t.outputBytes < t.inputBytes
      ? `Saved ${(((t.inputBytes - t.outputBytes) / t.inputBytes) * 100).toFixed(1)}%`
      : null;
  const chainTargets = ['compress', 'sign', 'watermark', 'page-numbers', 'crop', 'nup', 'redact', 'sanitize'].filter(
    (id) => id !== tool?.id
  );

  return `
    <div class="result-panel">
      <div class="result-top">
        <div>
          <strong style="display:block;font-size:15px;">${esc(res.filename)}</strong>
          <div class="result-telemetry" style="margin-top:6px;">
            <span class="telemetry-chip">${esc(t.engine || 'Local')}</span>
            <span class="telemetry-chip">${t.durationMs} ms</span>
            <span class="telemetry-chip">${formatBytes(res.bytes.byteLength)}</span>
            ${savedPct ? `<span class="telemetry-chip" style="color:var(--success)">${savedPct}</span>` : ''}
          </div>
        </div>
        <button type="button" class="btn btn-primary" id="download-result-btn">Download PDF</button>
      </div>
      ${
        res.notes?.length
          ? `<div style="font-size:12.5px;color:var(--text-secondary);">${res.notes.map((n) => `• ${esc(n)}`).join('<br/>')}</div>`
          : ''
      }
      ${renderResultPreview(res)}
      <div class="chain-bar">
        <span class="chain-label">Chain output into next tool →</span>
        ${chainTargets
          .map((id) => `<button type="button" class="btn btn-secondary btn-xs" data-chain-to="${id}">${esc(getToolById(id).name)}</button>`)
          .join('')}
      </div>
    </div>
  `;
}

// ---------------------------------------------------------
// Studio Event Bindings
// ---------------------------------------------------------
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
      dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('is-dragover'); })
    );
    ['dragleave', 'drop'].forEach((ev) =>
      dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('is-dragover'); })
    );
    dz.addEventListener('drop', async (e) => {
      if (e.dataTransfer?.files?.length) await addFilesToStudio(tool, e.dataTransfer.files);
    });
  }

  // Queue Sort Toolbar (A-Z, Z-A, Size, Reverse)
  $$('[data-sort-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.sortQ;
      if (mode === 'az') state.files.sort((a, b) => a.name.localeCompare(b.name));
      if (mode === 'za') state.files.sort((a, b) => b.name.localeCompare(a.name));
      if (mode === 'size') state.files.sort((a, b) => a.size - b.size);
      if (mode === 'rev') state.files.reverse();
      renderStudio();
    });
  });

  // Move / Remove / Drag-sort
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
    item.addEventListener('dragstart', () => { dragFrom = Number(item.dataset.idx); item.classList.add('is-dragging'); });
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

  // Page Organizer actions (including Duplicate!)
  $$('[data-page-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [act, posStr] = btn.dataset.pageAct.split(':');
      const pos = Number(posStr);
      if (act === 'rot') state.pagePlan[pos].rotation = (state.pagePlan[pos].rotation + 90) % 360;
      if (act === 'toggle') state.pagePlan[pos].excluded = !state.pagePlan[pos].excluded;
      if (act === 'dup') state.pagePlan.splice(pos + 1, 0, { ...state.pagePlan[pos], excluded: false });
      if (act === 'left' && pos > 0) [state.pagePlan[pos - 1], state.pagePlan[pos]] = [state.pagePlan[pos], state.pagePlan[pos - 1]];
      if (act === 'right' && pos < state.pagePlan.length - 1) [state.pagePlan[pos + 1], state.pagePlan[pos]] = [state.pagePlan[pos], state.pagePlan[pos + 1]];
      renderStudio();
    });
  });

  // Live Canvas Page Switcher
  $('#prev-preview-page')?.addEventListener('click', () => {
    if (state.previewPage > 1) { state.previewPage--; renderStudio(); }
  });
  $('#next-preview-page')?.addEventListener('click', () => {
    const maxP = state.files[0]?.meta?.page_count || state.previewMeta.numPages || 1;
    if (state.previewPage < maxP) { state.previewPage++; renderStudio(); }
  });

  // Signature Pad & Typed / Uploaded Signature
  const sigCanvas = $('#sig-pad-canvas');
  if (sigCanvas) {
    state.sigPadHandle = attachSignaturePad(sigCanvas, {
      inkColor: state.options.inkColor || '#0f172a',
      onChange: (dataUrl) => { state.options.signatureDataUrl = dataUrl; },
    });
    $('#clear-sig-pad')?.addEventListener('click', () => state.sigPadHandle?.clear());
  }
  $('#apply-typed-sig')?.addEventListener('click', () => {
    state.options.signatureDataUrl = renderTypedSignatureDataUrl(state.options.typedText, {
      color: state.options.inkColor,
      style: state.options.typedStyle,
    });
    toast('Typed signature ready — click the PDF preview to place it!', 'success');
  });
  $('#sig-upload-input')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.options.signatureDataUrl = reader.result;
      toast('Signature image loaded — click preview to place!', 'success');
    };
    reader.readAsDataURL(f);
  });

  // Watermark Logo Upload
  $('#wm-logo-input')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    state.options.logoBytes = new Uint8Array(await f.arrayBuffer());
    state.options.logoName = f.name;
    state.options.logoType = f.type || 'image/png';
    renderStudio();
  });

  // Crop Presets & Numeric Inputs
  $$('[data-crop-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [t, r, b, l] = btn.dataset.cropPreset.split(',').map(Number);
      Object.assign(state.options, { top: t, right: r, bottom: b, left: l });
      renderStudio();
    });
  });
  $$('[data-num]').forEach((inp) => {
    inp.addEventListener('input', () => {
      state.options[inp.dataset.num] = Math.max(0, Number(inp.value) || 0);
      if (tool.id === 'crop') mountLiveCanvasStage(tool);
    });
  });

  // Forms Add / Delete / Fill
  $$('[data-form-fill]').forEach((inp) => {
    const idx = Number(inp.dataset.formFill);
    const ev = inp.type === 'checkbox' ? 'change' : 'input';
    inp.addEventListener(ev, () => {
      state.detectedForms[idx].value = inp.type === 'checkbox' ? inp.checked : inp.value;
    });
  });
  $('#add-new-form-field')?.addEventListener('click', () => {
    const name = (state.options.newFieldName || `field_${(state.options.newFields?.length || 0) + 1}`).trim();
    const yOffset = 130 + (state.options.newFields?.length || 0) * 34;
    state.options.newFields.push({
      name,
      kind: state.options.newFieldKind || 'text',
      page: 1,
      x: 56,
      y: yOffset,
    });
    state.options.newFieldName = `field_${state.options.newFields.length + 1}`;
    renderStudio();
  });
  $$('[data-del-newfield]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.options.newFields.splice(Number(btn.dataset.delNewfield), 1);
      renderStudio();
    });
  });

  $('#clear-annotations')?.addEventListener('click', () => { state.options.annotations = []; renderStudio(); });
  $('#clear-redactions')?.addEventListener('click', () => { state.options.boxes = []; renderStudio(); });

  // Generic Inspector Bindings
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
      // Update the slider's value label in place so the studio does not re-render mid-drag.
      const field = inp.closest('.field');
      const labelSpan = field?.querySelector('label .mono');
      if (labelSpan) {
        const val = Number(inp.value);
        if (key === 'opacity' || key === 'logoScale') labelSpan.textContent = `${Math.round(val * 100)}%`;
        else if (key === 'sigWidthPct') labelSpan.textContent = `${Math.round(val * 100)}% of page`;
        else if (key === 'angle') labelSpan.textContent = `${val}°`;
        else labelSpan.textContent = `${val} pt`;
      }
      refreshPreviewOverlay(state, tool);
      if (tool.id === 'crop') mountLiveCanvasStage(tool);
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

  // Run Tool
  $('#run-tool-btn')?.addEventListener('click', async () => {
    state.busy = true;
    renderStudio();
    try {
      const first = state.files[0];
      const metadataEdited = tool.id === 'inspect' && ['title', 'author', 'subject', 'keywords'].some(
        (k) => String(state.options[k] || '') !== String(first?.meta?.[k] || '')
      );
      const opName = tool.id === 'inspect' ? (metadataEdited ? 'update-metadata' : 'inspect') : tool.id;
      const options =
        tool.id === 'organize'
          ? { ...state.options, pagePlan: state.pagePlan }
          : tool.id === 'forms'
          ? { ...state.options, filledFields: state.detectedForms }
          : state.options;
      state.lastResult = await runOperation(opName, { files: state.files, options });
      await ensureResultPreviewPages(state.lastResult);
      toast(`Completed in ${state.lastResult.telemetry.durationMs} ms`, 'success');
    } catch (err) {
      toast(err?.message || 'Operation failed', 'error');
    } finally {
      state.busy = false;
      renderStudio();
    }
  });

  bindResultActions(state.lastResult);
}

function bindResultActions(res) {
  if (!res) return;
  $('#download-result-btn')?.addEventListener('click', () => {
    const blob =
      res.kind === 'text'
        ? new Blob([res.text], { type: res.isMarkdown ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8' })
        : new Blob([res.bytes], { type: 'application/pdf' });
    downloadBlob(blob, res.filename || 'bloodydocs-output.pdf');
  });

  $('#download-zip-btn')?.addEventListener('click', () => {
    downloadBlob(new Blob([res.zipBytes], { type: 'application/zip' }), res.zipFilename || res.filename || 'bloodydocs.zip');
  });

  $('#copy-extracted-text')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(res.text || '');
    toast('Copied to clipboard!', 'success');
  });

  $$('[data-chain-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTool = btn.dataset.chainTo;
      if (!res.bytes) return;
      const chained = {
        id: `chain-${Date.now()}`,
        name: res.filename || 'chained-output.pdf',
        type: 'application/pdf',
        size: res.bytes.byteLength,
        bytes: res.bytes,
        meta: quickInspectBytes(res.bytes),
      };
      openTool(nextTool, [chained]);
      toast(`Chained into ${getToolById(nextTool).name}`, 'success');
    });
  });
}

async function addFilesToStudio(tool, fileList) {
  const loaded = await readBrowserFiles(fileList);
  if (tool.id === 'html-to-pdf' && loaded[0]) {
    state.options.sourceText = new TextDecoder().decode(loaded[0].bytes);
    state.files = [loaded[0]];
    renderStudio();
    return;
  }
  if (tool.multiple) {
    state.files.push(...loaded);
  } else {
    state.files = [loaded[0]];
    initToolDefaults(tool.id);
  }
  state.lastResult = null;
  renderStudio();
}

// ---------------------------------------------------------
// Custom Reusable Workflows View
// ---------------------------------------------------------
function renderWorkflowsView() {
  const root = $('#workflows-view');
  const all = getAllWorkflows();
  const activeWf = all.find((w) => w.id === state.selectedWorkflowId) || all[0];

  root.innerHTML = `
    <div class="studio-header">
      <div class="studio-title-group">
        <button type="button" class="btn btn-secondary btn-sm" id="wf-back-home">← All Tools</button>
        <div>
          <h2>Custom Reusable Workflows</h2>
          <p>Automate multi-step PDF pipelines locally — save your favorite recipes and run them in one click.</p>
        </div>
      </div>
      <button type="button" class="btn btn-secondary btn-sm" id="wf-load-sample">Load Sample PDFs</button>
    </div>

    <div class="workflow-preset-grid">
      ${all
        .map(
          (wf) => `
        <div class="workflow-card ${wf.id === activeWf.id ? 'is-selected' : ''}" data-select-wf="${wf.id}" style="cursor:pointer;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong style="font-family:var(--font-display);font-size:15.5px;">${esc(wf.name)}</strong>
            ${
              wf.builtin
                ? '<span class="tool-cat-tag">Preset</span>'
                : `<button type="button" class="mini-icon-btn danger" data-del-wf="${wf.id}" title="Delete recipe">✕</button>`
            }
          </div>
          <div style="font-size:12.5px;color:var(--text-secondary);">${esc(wf.description)}</div>
          <div class="step-chips">
            ${wf.steps.map((s) => `<span class="step-chip">${esc(s.op)}</span>`).join('<span style="color:var(--text-muted)">→</span>')}
          </div>
        </div>`
        )
        .join('')}
    </div>

    <div class="workflows-grid">
      <!-- Left: Runner Stage -->
      <div class="studio-stage">
        <input type="file" id="wf-file-input" class="sr-only" multiple accept=".pdf,application/pdf" />
        <h3 style="font-family:var(--font-display);margin-bottom:12px;">Run: ${esc(activeWf.name)}</h3>

        ${
          state.workflowFiles.length
            ? `<div class="file-list">
                ${state.workflowFiles
                  .map(
                    (f, i) => `
                  <div class="file-item">
                    <span class="file-index">${i + 1}</span>
                    <div class="file-meta">
                      <div class="file-name">${esc(f.name)}</div>
                      <div class="file-stats mono"><span>${formatBytes(f.size)}</span></div>
                    </div>
                    <button type="button" class="mini-icon-btn danger" data-wf-rm="${i}">✕</button>
                  </div>`
                  )
                  .join('')}
              </div>`
            : ''
        }

        <div class="stage-drop-mini" id="wf-dropzone">
          <div style="font-weight:600;font-size:14px;">Drop 1 or more PDFs to run "${esc(activeWf.name)}"</div>
          <button type="button" class="btn btn-secondary btn-sm" id="wf-browse-btn">Browse PDFs</button>
        </div>

        <div style="display:flex;flex-direction:column;gap:8px;margin-top:16px;">
          ${activeWf.steps
            .map((step, idx) => {
              const st = state.workflowStepStatus[idx];
              return `
            <div class="pipeline-step-row ${st?.state === 'running' ? 'is-running' : st?.state === 'done' ? 'is-done' : ''}">
              <span class="mono" style="font-size:12.5px;">${idx + 1}. ${esc(step.op)}</span>
              <span class="mono" style="font-size:11.5px;color:var(--text-muted);">
                ${st?.state === 'done' ? `✓ ${st.ms} ms` : st?.state === 'running' ? 'Running...' : 'Queued'}
              </span>
            </div>`;
            })
            .join('')}
        </div>

        <button type="button" class="btn btn-primary run-cta" style="margin-top:16px;" id="run-workflow-btn" ${
          state.workflowFiles.length && !state.busy ? '' : 'disabled'
        }>
          ${state.busy ? 'Executing Pipeline...' : `Execute ${activeWf.steps.length}-Step Workflow`}
        </button>

        ${state.workflowResult ? renderResultPanel(null, state.workflowResult) : ''}
      </div>

      <!-- Right: Custom Recipe Builder -->
      <aside class="studio-inspector">
        <div class="inspector-section">
          <div class="inspector-title">Create Custom Workflow</div>
          <div class="field">
            <label>Workflow Name</label>
            <input class="input" id="wf-builder-name" placeholder="e.g. Monthly Invoice Clean" value="${esc(state.builderName)}" />
          </div>
          <div class="field">
            <label>Add Step to Pipeline</label>
            <div style="display:flex;gap:6px;">
              <select class="select" id="wf-step-select">
                ${WORKFLOW_STEP_CATALOG.map((s) => `<option value="${s.op}">${esc(s.label)}</option>`).join('')}
              </select>
              <button type="button" class="btn btn-secondary btn-sm" id="wf-add-step">+ Add</button>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${state.builderSteps
              .map(
                (op, i) => `
              <div class="pipeline-step-row">
                <span class="mono" style="font-size:12px;">${i + 1}. ${esc(op)}</span>
                <button type="button" class="mini-icon-btn danger" data-builder-rm="${i}">✕</button>
              </div>`
              )
              .join('')}
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="wf-save-custom">Save Reusable Workflow</button>
        </div>
      </aside>
    </div>
  `;

  $('#wf-back-home')?.addEventListener('click', goHome);
  $('#wf-load-sample')?.addEventListener('click', () => loadSamplePdfs('workflows'));

  $$('[data-select-wf]', root).forEach((card) => {
    card.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-wf]');
      if (del) {
        e.stopPropagation();
        deleteCustomWorkflow(del.dataset.delWf);
        state.selectedWorkflowId = 'preset-client-delivery';
        renderWorkflowsView();
        toast('Deleted custom workflow', 'info');
        return;
      }
      state.selectedWorkflowId = card.dataset.selectWf;
      state.workflowStepStatus = {};
      state.workflowResult = null;
      renderWorkflowsView();
    });
  });

  const wfInput = $('#wf-file-input');
  $('#wf-browse-btn')?.addEventListener('click', () => wfInput.click());
  wfInput?.addEventListener('change', async () => {
    if (!wfInput.files.length) return;
    state.workflowFiles.push(...(await readBrowserFiles(wfInput.files)));
    wfInput.value = '';
    renderWorkflowsView();
  });

  const wfDz = $('#wf-dropzone');
  ['dragenter', 'dragover'].forEach((ev) => wfDz?.addEventListener(ev, (e) => { e.preventDefault(); wfDz.classList.add('is-dragover'); }));
  ['dragleave', 'drop'].forEach((ev) => wfDz?.addEventListener(ev, (e) => { e.preventDefault(); wfDz.classList.remove('is-dragover'); }));
  wfDz?.addEventListener('drop', async (e) => {
    if (e.dataTransfer?.files?.length) {
      state.workflowFiles.push(...(await readBrowserFiles(e.dataTransfer.files)));
      renderWorkflowsView();
    }
  });

  $$('[data-wf-rm]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.workflowFiles.splice(Number(btn.dataset.wfRm), 1);
      renderWorkflowsView();
    });
  });

  $('#wf-builder-name')?.addEventListener('input', (e) => { state.builderName = e.target.value; });
  $('#wf-add-step')?.addEventListener('click', () => {
    state.builderSteps.push($('#wf-step-select').value);
    renderWorkflowsView();
  });
  $$('[data-builder-rm]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      state.builderSteps.splice(Number(btn.dataset.builderRm), 1);
      renderWorkflowsView();
    });
  });
  $('#wf-save-custom')?.addEventListener('click', () => {
    const name = (state.builderName || '').trim();
    if (!name || !state.builderSteps.length) {
      toast('Enter a workflow name and at least 1 step.', 'error');
      return;
    }
    const wf = {
      id: `custom-${Date.now()}`,
      name,
      description: `Custom ${state.builderSteps.length}-step local pipeline`,
      steps: state.builderSteps.map((op) => {
        const meta = WORKFLOW_STEP_CATALOG.find((x) => x.op === op);
        return { op, options: { ...(meta?.defaultOptions || {}) } };
      }),
    };
    saveCustomWorkflow(wf);
    state.selectedWorkflowId = wf.id;
    state.builderName = '';
    renderWorkflowsView();
    toast(`Saved "${wf.name}" locally!`, 'success');
  });

  $('#run-workflow-btn')?.addEventListener('click', async () => {
    state.busy = true;
    state.workflowStepStatus = {};
    state.workflowResult = null;
    renderWorkflowsView();
    try {
      state.workflowResult = await runWorkflowPipeline(activeWf, state.workflowFiles, runOperation, (idx, st, ms) => {
        state.workflowStepStatus[idx] = { state: st, ms };
        renderWorkflowsView();
      });
      await ensureResultPreviewPages(state.workflowResult);
      toast(`Workflow completed in ${state.workflowResult.telemetry.durationMs} ms`, 'success');
    } catch (err) {
      toast(err?.message || 'Workflow failed', 'error');
    } finally {
      state.busy = false;
      renderWorkflowsView();
    }
  });

  bindResultActions(state.workflowResult);
}

// ---------------------------------------------------------
// Command Palette (⌘K)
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
    { label: 'Custom Reusable Workflows', sub: 'Chain & save multi-step PDF automation pipelines', badge: 'Workflows', run: () => openWorkflowsView() },
    { label: 'Load Sample PDFs', sub: 'Generate 2 demo PDFs locally in memory', badge: 'Action', run: () => loadSamplePdfs(state.activeToolId || (state.view === 'workflows' ? 'workflows' : 'home')) },
    { label: 'Toggle Dark / Light Theme', sub: 'Switch Crimson Obsidian <-> Paper Ink', badge: 'Theme', run: toggleTheme },
    { label: 'Blood WASM Diagnostics', sub: 'Inspect engine status, ABI exports & benchmarks', badge: 'Engine', run: openDiagnosticsModal },
  ];
  const all = [...toolItems, ...utilityItems];
  return q ? all.filter((it) => `${it.label} ${it.sub} ${it.badge}`.toLowerCase().includes(q)) : all;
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
        <div>
          <div style="font-weight:600;font-size:14px;">${esc(it.label)}</div>
          <div style="font-size:12px;color:var(--text-muted);">${esc(it.sub)}</div>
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
function syncToolCounts() {
  // Keep every visible "N tools" counter in sync with the registry so adding
  // tools never leaves stale copy behind.
  const n = TOOLS.length;
  const navCount = $('#nav-tools .kbd');
  if (navCount) navCount.textContent = String(n);
  const allPill = $('#category-filters [data-cat="all"]');
  if (allPill) allPill.textContent = `All (${n})`;
  const eyebrow = $('.hero-eyebrow span');
  if (eyebrow) eyebrow.textContent = `${n} Local PDF Tools`;
  const search = $('#grid-search-input');
  if (search) search.placeholder = `Filter ${n} tools...`;
  const cmd = $('#cmd-search');
  if (cmd) cmd.placeholder = `Jump to any of ${n} tools, Workflows, or actions...`;
  document.title = `BloodyDocs v2 — ${n}-Tool Local PDF Studio Powered by Blood & WebAssembly`;
}

async function boot() {
  applyTheme(localStorage.getItem('bloodydocs-theme') || 'dark');
  syncToolCounts();
  renderPinnedStrip();
  renderToolsGrid();

  $$('.filter-pill', $('#category-filters')).forEach((pill) => {
    pill.addEventListener('click', () => {
      $$('.filter-pill', $('#category-filters')).forEach((p) => p.classList.remove('is-active'));
      pill.classList.add('is-active');
      state.category = pill.dataset.cat;
      renderToolsGrid();
    });
  });

  $('#grid-search-input')?.addEventListener('input', (e) => {
    state.gridSearch = e.target.value;
    renderToolsGrid();
  });

  const heroDz = $('#hero-dropzone');
  const heroInput = $('#hero-file-input');
  $('#hero-browse-btn')?.addEventListener('click', () => heroInput.click());
  $('#load-sample-btn')?.addEventListener('click', () => loadSamplePdfs('home'));
  $('#hero-open-workflows')?.addEventListener('click', () => openWorkflowsView());
  heroInput?.addEventListener('change', async () => {
    if (!heroInput.files.length) return;
    state.heroStagedFiles = await readBrowserFiles(heroInput.files);
    heroInput.value = '';
    renderSmartSuggestions();
  });

  ['dragenter', 'dragover'].forEach((ev) =>
    heroDz.addEventListener(ev, (e) => { e.preventDefault(); heroDz.classList.add('is-dragover'); })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    heroDz.addEventListener(ev, (e) => { e.preventDefault(); heroDz.classList.remove('is-dragover'); })
  );
  heroDz.addEventListener('drop', async (e) => {
    if (e.dataTransfer?.files?.length) {
      state.heroStagedFiles = await readBrowserFiles(e.dataTransfer.files);
      renderSmartSuggestions();
    }
  });

  $('#brand-home')?.addEventListener('click', (e) => { e.preventDefault(); goHome(); });
  $('#nav-tools')?.addEventListener('click', goHome);
  $('#nav-workflows')?.addEventListener('click', () => openWorkflowsView());
  $('#theme-toggle')?.addEventListener('click', toggleTheme);
  $('#open-cmd-palette')?.addEventListener('click', openCmdPalette);
  $('#engine-status-pill')?.addEventListener('click', openDiagnosticsModal);
  $('#close-diag-modal')?.addEventListener('click', closeModals);

  [$('#cmd-modal'), $('#diag-modal'), $('#lightbox-modal')].forEach((m) =>
    m?.addEventListener('click', (e) => { if (e.target === m) closeModals(); })
  );

  $('#cmd-search')?.addEventListener('input', () => { state.cmdSelectedIdx = 0; renderCmdResults(); });

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('#cmd-modal').classList.contains('is-open') ? closeModals() : openCmdPalette();
      return;
    }
    if (e.key === 'Escape') { closeModals(); return; }
    if ($('#cmd-modal').classList.contains('is-open')) {
      const items = getCommandItems($('#cmd-search').value);
      if (e.key === 'ArrowDown') { e.preventDefault(); state.cmdSelectedIdx = (state.cmdSelectedIdx + 1) % Math.max(1, items.length); renderCmdResults(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); state.cmdSelectedIdx = (state.cmdSelectedIdx - 1 + items.length) % Math.max(1, items.length); renderCmdResults(); }
      else if (e.key === 'Enter' && items[state.cmdSelectedIdx]) { e.preventDefault(); const p = items[state.cmdSelectedIdx]; closeModals(); p.run(); }
    }
  });

  const syncFromHash = () => {
    const h = window.location.hash;
    if (h === '#/workflows') { openWorkflowsView(); return; }
    const m = h.match(/^#\/tool\/([a-z0-9-]+)$/);
    if (m && getToolById(m[1])) {
      if (state.activeToolId !== m[1]) openTool(m[1]);
    } else if (state.view !== 'home') {
      goHome();
    }
  };
  window.addEventListener('hashchange', syncFromHash);
  syncFromHash();

  await initEngine();
  updateEnginePill();
  initPWA();
}

// ---------------------------------------------------------
// PWA: service worker (offline) + Install App prompt
// ---------------------------------------------------------
function initPWA() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              toast('A new version is ready — reload to update.', 'info');
            }
          });
        });
      }).catch(() => {});
  }

  const installBtn = $('#pwa-install-btn');
  let deferredPrompt = null;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (installBtn) installBtn.hidden = false;
  });

  installBtn?.addEventListener('click', async () => {
    if (!deferredPrompt) {
      toast('Install from your browser menu → "Install app" / "Add to Home Screen".', 'info');
      return;
    }
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice.catch(() => ({ outcome: 'dismissed' }));
    deferredPrompt = null;
    installBtn.hidden = true;
    if (outcome === 'accepted') toast('BloodyDocs installed — it works offline too.', 'success');
  });

  window.addEventListener('appinstalled', () => {
    if (installBtn) installBtn.hidden = true;
    toast('BloodyDocs installed — it works offline too.', 'success');
  });

  // Standalone launch already installed: hide the button.
  if (window.matchMedia('(display-mode: standalone)').matches && installBtn) installBtn.hidden = true;

  // Offline/online status feedback.
  window.addEventListener('offline', () => toast('Offline — BloodyDocs keeps working locally.', 'info'));
  window.addEventListener('online', () => toast('Back online.', 'success'));
}

boot();
