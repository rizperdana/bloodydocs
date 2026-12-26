/**
 * Dedicated Web Worker for Blood WASM + JS fallback PDF operations.
 * Keeps the main thread at 60fps while large documents are processed.
 * Results travel back via Transferable ArrayBuffers.
 */
import { initEngine, runOperation, engineState } from './blood-bridge.js';

let ready = initEngine();

function publishEngine() {
  self.postMessage({
    type: 'engine',
    state: {
      mode: engineState.mode,
      wasmBytes: engineState.wasmBytes,
      wasmVersion: engineState.wasmVersion,
      exportsList: engineState.exportsList,
      lastInitError: engineState.lastInitError,
    },
  });
}

ready.then(publishEngine);

self.addEventListener('message', async (event) => {
  const { id, type, op, payload } = event.data || {};
  try {
    await ready;
    if (type === 'ping') {
      self.postMessage({ id, ok: true });
      return;
    }
    if (type === 'engine') {
      publishEngine();
      return;
    }
    const result = await runOperation(op, payload);
    const transfers = [];
    if (result.bytes?.buffer && result.bytes.byteLength) transfers.push(result.bytes.buffer);
    if (result.zipBytes?.buffer && result.zipBytes !== result.bytes) transfers.push(result.zipBytes.buffer);
    self.postMessage({ id, ok: true, result, bench: engineState.benchmarks[0] }, transfers);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
});
