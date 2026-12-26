// Verifies the new v2 Blood WASM exports: repair, crop, nup, compare, pipeline.
import fs from 'node:fs';

const m = new WebAssembly.Module(fs.readFileSync('web/wasm/bloodydocs.wasm'));
const inst = new WebAssembly.Instance(m, {});
const e = inst.exports;
if (typeof e.__wasm_call_ctors === 'function') e.__wasm_call_ctors();
const enc = new TextEncoder(), dec = new TextDecoder();
const alloc = (bytes) => {
  const p = e.blood_alloc(bytes.byteLength || 1, 1) >>> 0;
  if (bytes.byteLength) new Uint8Array(e.memory.buffer, p, bytes.byteLength).set(bytes);
  return { p, n: bytes.byteLength };
};
const free = (a) => e.blood_free(a.p, a.n);
const readVec = (h, which) => {
  const len = (which === 'out' ? e.bd_out_len(h) : which === 'meta' ? e.bd_meta_len(h) : e.bd_err_len(h)) >>> 0;
  if (!len) return new Uint8Array(0);
  const p = e.blood_alloc(len, 1) >>> 0;
  const fn = which === 'out' ? e.bd_out_copy : which === 'meta' ? e.bd_meta_copy : e.bd_err_copy;
  fn(h, p, len);
  const out = new Uint8Array(e.memory.buffer, p, len).slice();
  e.blood_free(p, len);
  return out;
};
const err = (h) => dec.decode(readVec(h, 'err'));
const out = (h) => readVec(h, 'out');
const meta = (h) => dec.decode(readVec(h, 'meta'));
const call = (fn, ...args) => { const h = e.bd_session_new(); const rc = fn(h, ...args) >>> 0; return { rc, h }; };

// base 3-page PDF
const H0 = e.bd_session_new();
const plan = enc.encode('file=a.pdf\nb=400,300,FFFFFF\nb=400,300,FFFFFF\nb=400,300,300,FFFFFF\n'.replace('b=400,300,300,FFFFFF\n', 'b=400,300,FFFFFF\n'));
const plan2 = enc.encode('file=a.pdf\nb=400,300,FFFFFF\nb=400,300,FFFFFF\nb=400,300,FFFFFF\n');
let a = alloc(plan2);
let rc = e.bd_build(H0, a.p, a.n) >>> 0; free(a);
const pdf = out(H0);
console.log('base build rc', rc, 'bytes', pdf.length, 'pages:', (new TextDecoder('latin1').decode(pdf).match(/\/Type\s*\/Page\b(?!s)/g) || []).length);

// repair with junk
{
  const junk = enc.encode('GARBAGE-HEADER\n');
  const trailing = enc.encode('\nTRAILING JUNK AFTER EOF');
  const wrap = new Uint8Array(junk.length + pdf.length + trailing.length);
  wrap.set(junk, 0); wrap.set(pdf, junk.length); wrap.set(trailing, junk.length + pdf.length);
  const h = e.bd_session_new();
  const p = alloc(wrap);
  const r = e.bd_repair_pdf(h, p.p, p.n) >>> 0; free(p);
  console.log('repair rc', r, 'err', err(h), 'meta', meta(h), 'out', out(h).length);
}

// crop
{
  const h = e.bd_session_new();
  const p = alloc(pdf);
  const spec = alloc(enc.encode('2'));
  const r = e.bd_crop_pdf(h, p.p, p.n, 10, 20, 30, 40, spec.p, spec.n) >>> 0;
  free(p); free(spec);
  const s = new TextDecoder('latin1').decode(out(h));
  console.log('crop rc', r, 'err', err(h), 'media 340x260:', s.includes('/MediaBox [ 0 0 340 260 ]'), 'media 400x300:', s.includes('/MediaBox [ 0 0 400 300 ]'));
}

// nup
{
  const h = e.bd_session_new();
  const p = alloc(pdf);
  const r = e.bd_nup_pdf(h, p.p, p.n, 2, 1, 0) >>> 0; free(p);
  const s = new TextDecoder('latin1').decode(out(h));
  console.log('nup rc', r, 'err', err(h), 'meta', meta(h), 'Form:', s.includes('/Subtype /Form'), 'Fm0:', s.includes('/Fm0'), 'landscape:', s.includes('/MediaBox [ 0 0 841.89 595.28 ]'));
}

// compare
{
  const h = e.bd_session_new();
  const a = alloc(enc.encode('alpha\nbeta\ngamma\n'));
  const b = alloc(enc.encode('alpha\nBETA\ngamma\ndelta\n'));
  const r = e.bd_compare_text(h, a.p, a.n, b.p, b.n) >>> 0;
  free(a); free(b);
  console.log('compare rc', r, 'err', err(h), 'json', dec.decode(out(h)));
}

// pipeline
{
  const h = e.bd_session_new();
  const p = alloc(pdf);
  const planTxt = enc.encode('rotate 90\nwatermark text_hex=4452414654;size=48;alpha=0.2;angle=30\nnumbers text_hex=50616765207b6e7d206f66207b747d;size=11;pos=17;start=1\n');
  const pl = alloc(planTxt);
  const r = e.bd_run_pipeline(h, p.p, p.n, pl.p, pl.n) >>> 0;
  free(p); free(pl);
  const s = new TextDecoder('latin1').decode(out(h));
  console.log('pipeline rc', r, 'err', err(h), 'meta', meta(h), 'DRAFT:', s.includes('DRAFT'), 'Page 1 of 3:', s.includes('Page 1 of 3'));
}

console.log('exports:', Object.keys(e).filter((k) => k.startsWith('bd_')).sort().join(', '));
