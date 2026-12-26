// Parity + validity check for the kit ABI ops (bd_inspect_pdf, bd_merge_pdfs,
// bd_split_pdf, bd_rotate_pdf, bd_compress_pdf, bd_strip_metadata) on the built wasm.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const m = new WebAssembly.Module(fs.readFileSync('web/wasm/bloodydocs.wasm'));
const inst = new WebAssembly.Instance(m, {});
const e = inst.exports;
e.__wasm_call_ctors?.();
const enc = new TextEncoder(), dec = new TextDecoder();
if (WebAssembly.Module.imports(m).length) throw new Error('unexpected imports');

function alloc(bytes) {
  const p = e.blood_alloc(bytes.length || 1, 1) >>> 0;
  if (!p) throw new Error('alloc failed');
  if (bytes.length) new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes);
  return { p, n: bytes.length };
}
const free = (a) => { if (a.p) e.blood_free(a.p, a.n); };
function readVec(h, which) {
  const len = (which === 'out' ? e.bd_out_len(h) : which === 'meta' ? e.bd_meta_len(h) : e.bd_err_len(h)) >>> 0;
  if (!len) return new Uint8Array(0);
  const p = e.blood_alloc(len, 1) >>> 0;
  try {
    (which === 'out' ? e.bd_out_copy : which === 'meta' ? e.bd_meta_copy : e.bd_err_copy)(h, p, len);
    return new Uint8Array(e.memory.buffer, p, len).slice();
  } finally { e.blood_free(p, len); }
}
const H = e.bd_session_new();
const call1 = (fn, bytes) => { const a = alloc(bytes); try { return fn(H, a.p, a.n) >>> 0; } finally { free(a); } };
const call2 = (fn, a1, a2) => {
  const x = alloc(a1), y = alloc(a2);
  try { return fn(H, x.p, x.n, y.p, y.n) >>> 0; } finally { free(x); free(y); }
};
const pdfinfo = (f) => execFileSync('pdfinfo', ['/tmp/bloodtest/' + f], { encoding: 'utf8' }).split('\n').filter((l) => /^(Pages|Page size|Title|Author|Producer|Creator)/.test(l)).join(' | ');
const save = (f) => { const b = readVec(H, 'out'); fs.writeFileSync('/tmp/bloodtest/' + f, b); return b.length; };
const err = () => dec.decode(readVec(H, 'err'));

const cv = fs.readFileSync('/home/anon/Documents/Rizki_Perdana_CV (11).pdf');
const anna = fs.readFileSync('/home/anon/Documents/anna_data_sourcesage.pdf');

// 1) inspect
let rc = call1(e.bd_inspect_pdf, cv);
let rep = JSON.parse(dec.decode(readVec(H, 'out')));
console.log('inspect rc', rc, 'pages', rep.page_count, 'ver', rep.version, 'bytes', rep.byte_size, 'objs', rep.object_count, 'title', JSON.stringify(rep.title), 'author', JSON.stringify(rep.author));
if (rc !== 0 || rep.page_count !== 2) throw new Error('inspect failed: ' + err());

// 2) merge
const bundle = (() => {
  const parts = [cv, anna];
  const total = 4 + parts.reduce((s, b) => s + 4 + b.length, 0);
  const out = new Uint8Array(total); const v = new DataView(out.buffer);
  v.setUint32(0, parts.length, true); let o = 4;
  for (const b of parts) { v.setUint32(o, b.length, true); o += 4; out.set(b, o); o += b.length; }
  return out;
})();
rc = call1(e.bd_merge_pdfs, bundle);
const mergedSize = save('kit_merge.pdf');
console.log('merge rc', rc, 'bytes', mergedSize, 'meta', dec.decode(readVec(H, 'meta')), pdfinfo('kit_merge.pdf'));
if (rc !== 0) throw new Error('merge failed: ' + err());

// 3) split "1-2"
rc = call2(e.bd_split_pdf, cv, enc.encode('1-2'));
save('kit_split.pdf');
console.log('split rc', rc, pdfinfo('kit_split.pdf'));
if (rc !== 0) throw new Error('split failed: ' + err());

// 3b) split bad spec must fail cleanly
rc = call2(e.bd_split_pdf, cv, enc.encode('9-99'));
console.log('split bad rc', rc, 'err', err());
if (rc === 0) throw new Error('bad spec accepted');

// 4) rotate 90 all
{
  const a = alloc(cv);
  rc = e.bd_rotate_pdf(H, a.p, a.n, 90, 0, 0) >>> 0;
  free(a);
}
save('kit_rotate.pdf');
console.log('rotate rc', rc, pdfinfo('kit_rotate.pdf'));
if (rc !== 0) throw new Error('rotate failed: ' + err());

// 5) compress level 2
{
  const a = alloc(cv);
  rc = e.bd_compress_pdf(H, a.p, a.n, 2) >>> 0;
  free(a);
}
const compSize = save('kit_compress.pdf');
console.log('compress rc', rc, 'bytes', compSize, 'vs', cv.length, pdfinfo('kit_compress.pdf'));
if (rc !== 0) throw new Error('compress failed: ' + err());

// 6) strip metadata
rc = call1(e.bd_strip_metadata, cv);
save('kit_strip.pdf');
console.log('strip rc', rc, pdfinfo('kit_strip.pdf'));
if (rc !== 0) throw new Error('strip failed: ' + err());
const raw = fs.readFileSync('/tmp/bloodtest/kit_strip.pdf', 'latin1');
console.log('strip has /Producer:', raw.includes('/Producer'), '| has /Info:', /\/Info\b/.test(raw));

// 7) watermark (WASM)
{
  const a = alloc(cv);
  const spec = enc.encode('text_hex=' + Buffer.from('DRAFT KIT').toString('hex') + '\nsize=60\nalpha=0.25\nangle=45\ntiled=0\ncolor=#f43f5e\n');
  const b = alloc(spec);
  rc = e.bd_watermark_pdf(H, a.p, a.n, b.p, b.n) >>> 0;
  free(a); free(b);
  const n = save('kit_watermark.pdf');
  console.log('watermark rc', rc, 'bytes', n, 'vs', cv.length, pdfinfo('kit_watermark.pdf'));
  if (rc !== 0) throw new Error('watermark failed: ' + err());
  const wmRaw = fs.readFileSync('/tmp/bloodtest/kit_watermark.pdf', 'latin1');
  if (!wmRaw.includes('DRAFT KIT') || !wmRaw.includes('/BDF1') || !wmRaw.includes('/ExtGState')) throw new Error('watermark stream missing');
}

// 8) page numbers (WASM)
{
  const a = alloc(cv);
  const spec = enc.encode('text_hex=' + Buffer.from('Page {n} of {t}').toString('hex') + '\nsize=11\npos=17\nstart=1\n');
  const b = alloc(spec);
  rc = e.bd_page_numbers(H, a.p, a.n, b.p, b.n) >>> 0;
  free(a); free(b);
  const n = save('kit_numbers.pdf');
  console.log('page-numbers rc', rc, 'bytes', n, pdfinfo('kit_numbers.pdf'));
  if (rc !== 0) throw new Error('page-numbers failed: ' + err());
  const numRaw = fs.readFileSync('/tmp/bloodtest/kit_numbers.pdf', 'latin1');
  if (!numRaw.includes('Page 1 of 2') || !numRaw.includes('Page 2 of 2')) throw new Error('page number text missing');
}

// 9) images-to-pdf (WASM)
{
  const png = fs.readFileSync('/tmp/bloodtest/one.png');
  const bundleImg = new Uint8Array(4 + 4 + png.length);
  const v = new DataView(bundleImg.buffer);
  v.setUint32(0, 1, true); v.setUint32(4, png.length, true); bundleImg.set(png, 8);
  const a = alloc(bundleImg);
  const spec = enc.encode('page=a4\norient=portrait\nmargin=24\n');
  const b = alloc(spec);
  rc = e.bd_images_to_pdf(H, a.p, a.n, b.p, b.n) >>> 0;
  free(a); free(b);
  const n = save('kit_images.pdf');
  console.log('images-to-pdf rc', rc, 'bytes', n, pdfinfo('kit_images.pdf'));
  if (rc !== 0) throw new Error('images-to-pdf failed: ' + err());
  const imgRaw = fs.readFileSync('/tmp/bloodtest/kit_images.pdf', 'latin1');
  if (!imgRaw.includes('/Subtype /Image') || !imgRaw.includes('/MediaBox [ 0 0 595.28 841.89 ]')) throw new Error('image page missing');
}

console.log('OK');
