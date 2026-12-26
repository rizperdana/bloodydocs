/**
 * Main-thread client for the BloodyDocs worker (web/js/worker.js).
 * Keeps a mirrored engineState for the UI pill and diagnostics, and forwards
 * operations to the worker so the main thread stays at 60fps.
 * Falls back to the in-thread bridge if Worker cannot start.
 */
import * as direct from './blood-bridge.js';

export const engineState = direct.engineState;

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
    // If the worker dies, fail in-flight and fall back to the in-thread engine.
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
      // Wait for the worker's first engine report (or boot it directly if it is slow).
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        worker.addEventListener('message', (ev) => { if (ev.data?.type === 'engine') finish(); });
        worker.postMessage({ id: 0, type: 'engine' });
        setTimeout(finish, 1500);
      });
      if (engineState.mode === 'blood-wasm' || engineState.mode === 'js-fallback') return engineState;
    } catch {
      usedWorker = false;
    }
  }
  return direct.initEngine();
}

export async function runOperation(op, payload) {
  if (usedWorker && worker) {
    try {
      return await new Promise((resolve, reject) => {
        const id = seq++;
        pending.set(id, { resolve, reject });
        const files = (payload.files || []).map((f) => ({ ...f }));
        // Copy bytes so they survive the structured clone; keep original state intact.
        const cloned = files.map((f) => ({ ...f, bytes: new Uint8Array(f.bytes) }));
        worker.postMessage({ id, op, payload: { ...payload, files: cloned } });
      });
    } catch (err) {
      console.warn('[EngineClient] worker failed, running in-thread:', err);
      usedWorker = false;
      return direct.runOperation(op, payload);
    }
  }
  return direct.runOperation(op, payload);
}
