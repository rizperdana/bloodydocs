/**
 * Main-thread client for the BloodyDocs worker (web/js/worker.js).
 * Keeps a mirrored engineState for the UI pill and diagnostics, and forwards
 * heavy operations to the worker so the main thread stays at 60fps.
 * DOM-dependent ops (canvas rendering, pdf.js drawing) run in-thread, and any
 * worker failure falls back to the in-thread bridge for that call only.
 */
import * as direct from './blood-bridge.js';

export const engineState = direct.engineState;

// Ops that need DOM APIs (canvas / pdf.js rendering) and therefore cannot run in a worker.
const MAIN_THREAD_OPS = new Set([
  'pdf-to-images',
  'html-to-pdf',
  'sign',
  'edit',
  'redact',
  'extract-text',
  'pdf-to-markdown',
  'compare',
  'images-to-pdf',
]);

let worker = null;
let seq = 1;
const pending = new Map();
let usedWorker = false;

function bridgeToWorker() {
  worker.addEventListener('message', (ev) => {
    const msg = ev.data || {};
    if (msg.type === 'engine') {
      direct.adoptEngine(msg.state);
      return;
    }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.bench) {
      engineState.benchmarks.unshift(msg.bench);
      if (engineState.benchmarks.length > 25) engineState.benchmarks.pop();
    }
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error || 'worker operation failed'));
  });
  worker.addEventListener('error', (e) => {
    usedWorker = false;
    const err = new Error(e?.message || 'worker failed');
    for (const [, p] of pending) p.reject(err);
    pending.clear();
  });
}

export async function initEngine() {
  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      bridgeToWorker();
      usedWorker = true;
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        worker.addEventListener('message', (ev) => { if (ev.data?.type === 'engine') finish(); });
        worker.postMessage({ id: 0, type: 'engine' });
        setTimeout(finish, 1500);
      });
      if (engineState.mode === 'blood-wasm' || engineState.mode === 'js-fallback') {
        // Give the main thread its own WASM instance for DOM-dependent ops.
        await direct.initEngine();
        return engineState;
      }
    } catch {
      usedWorker = false;
    }
  }
  return direct.initEngine();
}

export async function runOperation(op, payload) {
  if (usedWorker && worker && !MAIN_THREAD_OPS.has(op)) {
    try {
      return await new Promise((resolve, reject) => {
        const id = seq++;
        pending.set(id, { resolve, reject });
        const files = (payload.files || []).map((f) => ({ ...f, bytes: new Uint8Array(f.bytes) }));
        const transfers = files.map((f) => f.bytes.buffer).filter((b) => b && b.byteLength);
        worker.postMessage({ id, op, payload: { ...payload, files } }, transfers);
      });
    } catch (err) {
      console.warn('[EngineClient] worker failed, running in-thread:', err);
    }
  }
  return direct.runOperation(op, payload);
}
