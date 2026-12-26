import * as fallbackEngine from './pdf-fallback-engine.js';

const WASM_URL = new URL('../wasm/bloodydocs.wasm', import.meta.url);

export const engineState = {
  mode: 'initializing', // 'blood-wasm' | 'js-fallback'
  wasmInstance: null,
  wasmBytes: 0,
  wasmVersion: null,
  exportsList: [],
  benchmarks: [],
  lastInitError: null,
};

/** Ops implemented in Blood WASM (kit ABI, session-handle form). Others fall back to JS. */
export const OP_ENGINE_MAP = {
  inspect: 'wasm',
  merge: 'wasm',
  split: 'wasm',
  rotate: 'wasm',
  compress: 'wasm',
  sanitize: 'wasm',
  'extract-text': 'wasm',
  'update-metadata': 'fallback',
  organize: 'wasm',
  'images-to-pdf': 'wasm',
  'pdf-to-images': 'fallback',
  watermark: 'wasm',
  'page-numbers': 'wasm',
  repair: 'wasm',
  crop: 'wasm',
  nup: 'wasm',
  compare: 'wasm',
  pipeline: 'wasm',
};

async function instantiateFrom(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`bloodydocs.wasm not found (HTTP ${res.status}). Run ./scripts/build-wasm.sh`);
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength < 8) throw new Error('bloodydocs.wasm is empty');
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const exp = instance.exports;
  if (typeof exp.__wasm_call_ctors === 'function') exp.__wasm_call_ctors();
  return { instance, bytes: bytes.byteLength };
}

export function adoptEngine(info) {
  engineState.mode = info.mode;
  engineState.wasmBytes = info.wasmBytes;
  engineState.wasmVersion = info.wasmVersion;
  engineState.exportsList = info.exportsList || [];
  engineState.lastInitError = info.lastInitError || null;
  return engineState;
}

export async function initEngine() {
  try {
    const { instance, bytes } = await instantiateFrom(WASM_URL);
    const exp = instance.exports;
    engineState.wasmInstance = instance;
    engineState.wasmBytes = bytes;
    engineState.exportsList = Object.keys(exp);
    if (typeof exp.bd_version === 'function') {
      const packed = exp.bd_version() >>> 0;
      engineState.wasmVersion = `${(packed >> 16) & 0xff}.${(packed >> 8) & 0xff}.${packed & 0xff}`;
    }
    engineState.mode = 'blood-wasm';
    engineState.lastInitError = null;
  } catch (err) {
    engineState.mode = 'js-fallback';
    engineState.lastInitError = err?.message || String(err);
  }
  return engineState;
}

function copyToWasm(exp, bytes) {
  const alloc = exp.blood_alloc;
  if (typeof alloc !== 'function') throw new Error('WASM module does not export blood_alloc');
  const ptr = alloc(bytes.byteLength || 1, 1) >>> 0;
  if (!ptr && bytes.byteLength) throw new Error('WASM out of memory');
  if (bytes.byteLength) new Uint8Array(exp.memory.buffer, ptr, bytes.byteLength).set(bytes);
  return { ptr, len: bytes.byteLength };
}

function freeWasm(exp, a) {
  if (typeof exp.blood_free === 'function' && a.ptr) exp.blood_free(a.ptr, a.len);
}

function readSessionBytes(exp, session, which) {
  const len = (which === 'out' ? exp.bd_out_len(session)
    : which === 'meta' ? exp.bd_meta_len(session)
    : exp.bd_err_len(session)) >>> 0;
  if (!len) return new Uint8Array(0);
  const ptr = exp.blood_alloc(len, 1) >>> 0;
  if (!ptr) throw new Error('WASM out of memory');
  try {
    const fn = which === 'out' ? exp.bd_out_copy : which === 'meta' ? exp.bd_meta_copy : exp.bd_err_copy;
    fn(session, ptr, len);
    return new Uint8Array(exp.memory.buffer, ptr, len).slice();
  } finally {
    exp.blood_free(ptr, len);
  }
}

const dec = new TextDecoder();
const enc = new TextEncoder();

/** Runs `fn(session, exp)` on a fresh WASM session, reads out/meta/err, frees the session. */
function withSession(exp, fn) {
  const session = exp.bd_session_new();
  if (!session) throw new Error('WASM session allocation failed');
  try {
    const rc = fn(session, exp) >>> 0;
    if (rc === 0xFFFFFFFE) throw new Error('WASM session is gone');
    return {
      rc,
      out: readSessionBytes(exp, session, 'out'),
      meta: readSessionBytes(exp, session, 'meta'),
      err: dec.decode(readSessionBytes(exp, session, 'err')),
    };
  } finally {
    exp.bd_session_free(session);
  }
}

export function packBinaryBundle(buffers) {
  const totalBytes = 4 + buffers.reduce((sum, b) => sum + 4 + b.byteLength, 0);
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, buffers.length, true);
  let off = 4;
  for (const buf of buffers) {
    view.setUint32(off, buf.byteLength, true);
    off += 4;
    out.set(buf, off);
    off += buf.byteLength;
  }
  return out;
}

function bytesToHex(str = '') {
  const bytes = enc.encode(String(str));
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function stripExt(name = 'document.pdf') {
  return name.replace(/\.[^.]+$/, '');
}

/** Attempts the Blood WASM path for `op`; returns a result or null to fall back. */
function runWasmOp(op, payload) {
  const exp = engineState.wasmInstance.exports;
  const files = payload.files || [];
  const options = payload.options || {};
  if (!files.length || !files[0].bytes) return null;

  const name = (files[0].name || 'document.pdf');
  const callWithBytes = (fetchBytes, fn) => {
    // fetchBytes is only read once; `fn` receives a copy of the payload and frees it.
    const input = fetchBytes();
    const a = copyToWasm(exp, input);
    try {
      return fn(a);
    } finally {
      freeWasm(exp, a);
    }
  };

  if (op === 'inspect') {
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => exp.bd_inspect_pdf(s, a.ptr, a.len)));
    if (r.rc !== 0) throw new Error(r.err || 'inspect failed');
    return { kind: 'inspect', report: JSON.parse(dec.decode(r.out)) };
  }

  if (op === 'merge') {
    const bundle = packBinaryBundle(files.map((f) => f.bytes));
    const r = withSession(exp, (s) => {
      const a = copyToWasm(exp, bundle);
      try { return exp.bd_merge_pdfs(s, a.ptr, a.len); } finally { freeWasm(exp, a); }
    });
    if (r.rc !== 0) throw new Error(r.err || 'merge failed');
    return { kind: 'pdf', bytes: r.out, filename: options.filename || 'merged-bloodydocs.pdf' };
  }

  if (op === 'extract-text') {
    const r = withSession(exp, (s) => {
      const a = copyToWasm(exp, files[0].bytes);
      try {
        const idx = exp.bd_load(s, 0, 0, a.ptr, a.len) >>> 0;
        if (!idx) return 1;
        return exp.bd_text(s, idx) >>> 0;
      } finally { freeWasm(exp, a); }
    });
    if (r.rc !== 0) throw new Error(r.err || 'extract-text failed');
    return { kind: 'text', text: dec.decode(r.out), filename: `${stripExt(name)}.txt` };
  }

  if (op === 'split') {
    const mode = options.mode || 'range';
    if (mode !== 'range') return null; // chunks / burst ZIP are produced by the fallback engine
    const spec = enc.encode(options.range || '');
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => {
      const b = copyToWasm(exp, spec);
      try { return exp.bd_split_pdf(s, a.ptr, a.len, b.ptr, b.len); } finally { freeWasm(exp, b); }
    }));
    if (r.rc !== 0) throw new Error(r.err || 'split failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-extracted.pdf` };
  }

  if (op === 'rotate') {
    const spec = enc.encode(options.range || '');
    const degrees = Number(options.angle || 90) | 0;
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => {
      const b = copyToWasm(exp, spec);
      try { return exp.bd_rotate_pdf(s, a.ptr, a.len, degrees, b.ptr, b.len); } finally { freeWasm(exp, b); }
    }));
    if (r.rc !== 0) throw new Error(r.err || 'rotate failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-rotated.pdf` };
  }

  if (op === 'compress') {
    const level = options.level === 'light' ? 1 : options.level === 'maximum' ? 3 : 2;
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => exp.bd_compress_pdf(s, a.ptr, a.len, level)));
    if (r.rc !== 0) throw new Error(r.err || 'compress failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-compressed.pdf` };
  }

  if (op === 'watermark') {
    const spec = enc.encode([
      `text_hex=${bytesToHex(options.text || 'CONFIDENTIAL')}`,
      `size=${Number(options.size ?? 44)}`,
      `alpha=${Number(options.opacity ?? 0.22)}`,
      `angle=${Number(options.angle ?? 45)}`,
      `tiled=${options.tiled ? 1 : 0}`,
      `color=${options.color || '#f43f5e'}`,
    ].join('\n') + '\n');
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => {
      const b = copyToWasm(exp, spec);
      try { return exp.bd_watermark_pdf(s, a.ptr, a.len, b.ptr, b.len); } finally { freeWasm(exp, b); }
    }));
    if (r.rc !== 0) throw new Error(r.err || 'watermark failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-watermarked.pdf` };
  }

  if (op === 'page-numbers') {
    const startAt = Math.max(1, Number(options.startAt ?? 1) || 1);
    const fmt = options.format || 'page-of';
    const template = fmt === 'page-of' ? 'Page {n} of {t}' : fmt === 'slash' ? '{n} / {t}' : '{n}';
    const posMap = {
      'top-left': 10, 'top-center': 11, 'top-right': 12,
      'middle-left': 13, 'middle-center': 14, 'middle-right': 15,
      'bottom-left': 16, 'bottom-center': 17, 'bottom-right': 18,
    };
    const spec = enc.encode([
      `text_hex=${bytesToHex(template)}`,
      `size=${Number(options.size ?? 11)}`,
      `pos=${posMap[options.position] ?? 17}`,
      `start=${startAt}`,
    ].join('\n') + '\n');
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => {
      const b = copyToWasm(exp, spec);
      try { return exp.bd_page_numbers(s, a.ptr, a.len, b.ptr, b.len); } finally { freeWasm(exp, b); }
    }));
    if (r.rc !== 0) throw new Error(r.err || 'page-numbers failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-numbered.pdf` };
  }

  if (op === 'images-to-pdf') {
    const bundle = packBinaryBundle(files.map((f) => f.bytes));
    const spec = enc.encode([
      `page=${options.pageSize || 'fit'}`,
      `orient=${options.orientation || 'auto'}`,
      `margin=${Number(options.margin ?? 24)}`,
    ].join('\n') + '\n');
    const r = withSession(exp, (s) => {
      const a = copyToWasm(exp, bundle);
      try {
        const b = copyToWasm(exp, spec);
        try { return exp.bd_images_to_pdf(s, a.ptr, a.len, b.ptr, b.len); } finally { freeWasm(exp, b); }
      } finally { freeWasm(exp, a); }
    });
    if (r.rc !== 0) throw new Error(r.err || 'images-to-pdf failed');
    return { kind: 'pdf', bytes: r.out, filename: 'images-bloodydocs.pdf' };
  }

  if (op === 'organize') {
    const plan = options.pagePlan || [];
    const active = plan.filter((p) => !p.excluded);
    if (!active.length) throw new Error('At least one page must remain included.');
    const lines = ['file=bloodydocs.pdf'];
    for (const p of active) {
      lines.push(`p=1,${Number(p.index) + 1},${Number(p.rotation || 0)}`);
    }
    const planBytes = enc.encode(lines.join('\n') + '\n');
    const r = withSession(exp, (s) => {
      const a = copyToWasm(exp, files[0].bytes);
      try {
        const idx = exp.bd_load(s, 0, 0, a.ptr, a.len) >>> 0;
        if (!idx) return { rc: 1, out: new Uint8Array(0), meta: new Uint8Array(0), err: 'organize: load failed' };
        const b = copyToWasm(exp, planBytes);
        try { return exp.bd_build(s, b.ptr, b.len); } finally { freeWasm(exp, b); }
      } finally { freeWasm(exp, a); }
    });
    if (r.rc !== 0) throw new Error(r.err || 'organize failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-organized.pdf` };
  }

  if (op === 'sanitize') {
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => exp.bd_strip_metadata(s, a.ptr, a.len)));
    if (r.rc !== 0) throw new Error(r.err || 'sanitize failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-sanitized.pdf` };
  }

  if (op === 'repair') {
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => exp.bd_repair_pdf(s, a.ptr, a.len)));
    if (r.rc !== 0) throw new Error(r.err || 'repair failed');
    const notes = [];
    try {
      const m = JSON.parse(dec.decode(r.meta) || '{}');
      if (m.leading_trimmed) notes.push(`Trimmed ${m.leading_trimmed} byte(s) before the %PDF- header.`);
      if (m.trailing_trimmed) notes.push(`Removed ${m.trailing_trimmed} trailing byte(s) after %%EOF.`);
      if (m.pages) notes.push(`Rebuilt a clean PDF 1.7 xref with ${m.pages} recovered page(s).`);
    } catch { /* ignore */ }
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-repaired.pdf`, notes };
  }

  if (op === 'crop') {
    const top = Math.max(0, Number(options.top ?? 0));
    const right = Math.max(0, Number(options.right ?? 0));
    const bottom = Math.max(0, Number(options.bottom ?? 0));
    const left = Math.max(0, Number(options.left ?? 0));
    const spec = enc.encode(options.range || '');
    const r = withSession(exp, (s) => {
      const a = copyToWasm(exp, files[0].bytes);
      try {
        const b = copyToWasm(exp, spec);
        try { return exp.bd_crop_pdf(s, a.ptr, a.len, top, right, bottom, left, b.ptr, b.len); } finally { freeWasm(exp, b); }
      } finally { freeWasm(exp, a); }
    });
    if (r.rc !== 0) throw new Error(r.err || 'crop failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-cropped.pdf` };
  }

  if (op === 'nup') {
    const layout = options.layout || '2up';
    const cols = layout === '1up' ? 1 : layout === '4up' ? 2 : layout === '6up' ? 3 : 2;
    const rows = layout === '1up' ? 1 : layout === '4up' ? 2 : layout === '6up' ? 2 : 1;
    const preset = options.pageSize === 'letter' ? 1 : 0;
    const r = withSession(exp, (s) => callWithBytes(() => files[0].bytes, (a) => exp.bd_nup_pdf(s, a.ptr, a.len, cols, rows, preset)));
    if (r.rc !== 0) throw new Error(r.err || 'nup failed');
    return { kind: 'pdf', bytes: r.out, filename: `${stripExt(name)}-${layout}.pdf` };
  }

  if (op === 'compare') {
    if (files.length < 2) throw new Error('Load two PDF files (Version A and Version B) to compare.');
    const textOf = (bytes) => withSession(exp, (s) => {
      const a = copyToWasm(exp, bytes);
      try {
        const idx = exp.bd_load(s, 0, 0, a.ptr, a.len) >>> 0;
        if (!idx) return 1;
        return exp.bd_text(s, idx) >>> 0;
      } finally { freeWasm(exp, a); }
    });
    const ta = textOf(files[0].bytes);
    if (ta.rc !== 0) throw new Error(ta.err || 'compare: could not extract text A');
    const tb = textOf(files[1].bytes);
    if (tb.rc !== 0) throw new Error(tb.err || 'compare: could not extract text B');
    const r = withSession(exp, (s) => {
      const a = copyToWasm(exp, ta.out);
      try {
        const b = copyToWasm(exp, tb.out);
        try { return exp.bd_compare_text(s, a.ptr, a.len, b.ptr, b.len); } finally { freeWasm(exp, b); }
      } finally { freeWasm(exp, a); }
    });
    if (r.rc !== 0) throw new Error(r.err || 'compare failed');
    const diff = JSON.parse(dec.decode(r.out));
    const pagesOf = (bytes) => {
      const rr = withSession(exp, (s) => callWithBytes(() => bytes, (a) => exp.bd_inspect_pdf(s, a.ptr, a.len)));
      try { return JSON.parse(dec.decode(rr.out)).page_count || 1; } catch { return 1; }
    };
    return {
      kind: 'compare',
      diff,
      metaA: { name: files[0].name, pages: pagesOf(files[0].bytes), bytes: files[0].bytes.byteLength },
      metaB: { name: files[1].name, pages: pagesOf(files[1].bytes), bytes: files[1].bytes.byteLength },
    };
  }

  if (op === 'pipeline') {
    const plan = enc.encode(String(options.plan || ''));
    const r = withSession(exp, (s) => {
      const a = copyToWasm(exp, files[0].bytes);
      try {
        const b = copyToWasm(exp, plan);
        try { return exp.bd_run_pipeline(s, a.ptr, a.len, b.ptr, b.len); } finally { freeWasm(exp, b); }
      } finally { freeWasm(exp, a); }
    });
    if (r.rc !== 0) throw new Error(r.err || 'pipeline failed');
    return { kind: 'pdf', bytes: r.out, filename: options.filename || `${stripExt(name)}-pipeline.pdf` };
  }

  return null;
}

/**
 * Unified execution dispatcher: Blood WASM first for migrated ops, JS fallback otherwise.
 */
export async function runOperation(op, payload) {
  const t0 = performance.now();
  let usedEngine = 'JS Fallback';
  let result = null;

  if (engineState.mode === 'blood-wasm' && engineState.wasmInstance && OP_ENGINE_MAP[op] === 'wasm') {
    try {
      result = runWasmOp(op, payload);
      if (result) usedEngine = 'Blood WASM';
    } catch (wasmErr) {
      console.warn(`[BloodBridge] WASM op "${op}" fell back to JS:`, wasmErr);
      result = null;
    }
  }

  if (!result) {
    result = await fallbackEngine.execute(op, payload);
    usedEngine = 'JS Fallback';
  }

  const durationMs = Math.max(0.1, performance.now() - t0);
  const inputBytes = (payload.files || []).reduce((s, f) => s + (f.bytes?.byteLength || 0), 0);
  const outputBytes = result.bytes?.byteLength || (result.text ? result.text.length : 0);

  const entry = {
    op,
    engine: usedEngine,
    durationMs: Number(durationMs.toFixed(1)),
    inputBytes,
    outputBytes,
    timestamp: new Date().toLocaleTimeString(),
  };
  engineState.benchmarks.unshift(entry);
  if (engineState.benchmarks.length > 25) engineState.benchmarks.pop();

  return { ...result, telemetry: entry };
}
