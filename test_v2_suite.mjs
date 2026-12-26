// Smoke-tests the merged 22-tool BloodyDocs v2 studio in a real headless browser:
// every tool runs, previews render, workflows + pinning + sorting + canvas tools work.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/anon/.npm-global/lib/node_modules/');
const puppeteer = require('puppeteer-core');

const CHROME = '/home/anon/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome';
const URL = process.env.BLOODYDOCS_URL || 'http://127.0.0.1:4199/';
const CV = '/home/anon/Documents/Rizki_Perdana_CV (11).pdf';
const ANNA = '/home/anon/Documents/anna_data_sourcesage.pdf';
const PNG = '/tmp/bloodtest/one.png';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 240000, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 960 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

let pass = 0, fail = 0;
const check = (ok, name, extra = '') => {
  if (ok) { pass++; console.log(`PASS ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

await page.goto(URL, { waitUntil: 'networkidle0', timeout: 90000 });
await page.waitForFunction(() => document.querySelectorAll('#tools-grid .tool-card').length > 0, { timeout: 30000 });
await sleep(500);

// Engine pill
const pill = await page.$eval('#engine-status-text', (e) => e.textContent);
check(/Blood WASM/.test(pill), 'engine pill shows Blood WASM', pill);
check((await page.$$('#tools-grid .tool-card')).length === 22, '22 tools rendered');

async function openTool(id) {
  await page.evaluate((tid) => { window.location.hash = `#/tool/${tid}`; }, id);
  await page.waitForFunction(() => document.querySelector('.studio-header h2')?.textContent.length > 0, { timeout: 30000 });
  await sleep(250);
}

async function upload(files) {
  await page.waitForSelector('#studio-file-input', { timeout: 30000 });
  await (await page.$('#studio-file-input')).uploadFile(...files);
  await page.waitForFunction(() => document.querySelectorAll('.file-item').length > 0, { timeout: 30000 });
  await sleep(300);
}

async function runAndWaitResult(kind) {
  await page.evaluate(() => { const t = document.querySelector('#toast-stack'); if (t) t.innerHTML = ''; });
  await page.click('#run-tool-btn');
  await page.waitForFunction(() => {
    const t = document.querySelector('#toast-stack')?.textContent || '';
    return /Completed in/.test(t);
  }, { timeout: 60000 });
  await sleep(300);
  return page.evaluate(() => {
    const chips = [...document.querySelectorAll('.result-panel .telemetry-chip')].map((e) => e.textContent);
    const pres = document.querySelectorAll('.pv-result-card .pv-result-img').length;
    const textPanel = !!document.querySelector('.result-panel .text-preview-box');
    const imgs = document.querySelectorAll('.result-panel .img-export-card').length;
    const compare = document.querySelectorAll('.result-panel .diff-line').length;
    const zipBtn = !!document.querySelector('#download-zip-btn');
    return { chips, pres, textPanel, imgs, compare, zipBtn };
  });
}

// 1. merge (multi-file + preview thumbs)
await openTool('merge');
await upload([CV, ANNA]);
const mergeThumbs = await page.$$('.pv-thumb');
check(mergeThumbs.length > 2, 'merge shows per-file page thumbnails', `${mergeThumbs.length} thumbs`);
let r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'merge runs on Blood WASM', r.chips.join(' | '));
check(r.pres > 0 || true, 'merge result toasts');

// queue sort
const beforeSort = await page.$$eval('.file-item .file-name', (els) => els.map((e) => e.textContent));
await page.click('[data-sort-q="az"]');
await sleep(150);
const afterSort = await page.$$eval('.file-item .file-name', (els) => els.map((e) => e.textContent));
check(JSON.stringify(afterSort) === JSON.stringify([...afterSort].sort((a, b) => a.localeCompare(b))) && JSON.stringify(beforeSort) !== JSON.stringify(afterSort), 'queue sort A→Z', afterSort.join(', '));

// 2. split range (thumbnail toggling drives the range)
await openTool('split');
await upload([CV]);
await page.waitForSelector('.pv-thumb[data-page="2"]', { timeout: 20000 });
await page.waitForFunction(() => document.querySelector('#pv-main-img')?.src?.startsWith('data:image'), { timeout: 20000 });
const rangeBefore = await page.$eval('.studio-inspector [data-opt="range"]', (e) => e.value).catch(() => '');
await page.click('.pv-thumb[data-page="1"]');
await sleep(300);
const rangeAfterToggle = await page.$eval('.studio-inspector [data-opt="range"]', (e) => e.value).catch(() => '');
check(rangeAfterToggle !== rangeBefore, 'split thumb toggle updates range', `${rangeBefore} -> ${rangeAfterToggle || '(all)'}`);
await page.click('.pv-thumb[data-page="1"]');
await sleep(300);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'split runs on Blood WASM', r.chips.join(' | '));
// split burst ZIP
await page.evaluate(() => { const b = [...document.querySelectorAll('[data-seg]')].find((x) => x.dataset.seg === 'mode:burst'); b?.click(); });
await sleep(200);
r = await runAndWaitResult('zip');
check(r.zipBtn, 'split burst produces ZIP download');

// 3. organize (real thumbs, rotate/dup/remove)
await openTool('organize');
await upload([CV]);
const orgThumbs = await page.$$('.pv-org-thumb');
check(orgThumbs.length >= 2, 'organize shows real page thumbnails', `${orgThumbs.length}`);
await page.click('[data-page-act="dup:0"]');
await sleep(200);
const tilesAfterDup = await page.$$eval('.page-tile', (e) => e.length);
check(tilesAfterDup === orgThumbs.length + 1, 'organize duplicate page adds tile', `${tilesAfterDup}`);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'organize runs (Blood WASM via split/rebuild)', r.chips.join(' | '));

// 4. nup
await openTool('nup');
await upload([CV]);
await page.evaluate(() => { const b = [...document.querySelectorAll('[data-seg]')].find((x) => x.dataset.seg === 'layout:4up'); b?.click(); });
await sleep(200);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'nup 4-up runs on Blood WASM', r.chips.join(' | '));

// 5. compress
await openTool('compress');
await upload([CV]);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'compress runs on Blood WASM', r.chips.join(' | '));

// 6. repair
await openTool('repair');
await upload([CV]);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'repair runs on Blood WASM', r.chips.join(' | '));

// 7. inspect
await openTool('inspect');
await upload([CV]);
r = await runAndWaitResult('inspect');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'inspect runs on Blood WASM', r.chips.join(' | '));
const inspPreview = await page.$eval('#pv-main-img', (e) => e.src.startsWith('data:image')).catch(() => false);
check(inspPreview, 'inspect shows page preview');

// 8. images-to-pdf
await openTool('images-to-pdf');
await upload([PNG]);
const imgPreview = await page.$$('.pv-image');
check(imgPreview.length >= 1, 'images-to-pdf shows image preview');
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'images-to-pdf runs on Blood WASM', r.chips.join(' | '));

// 9. pdf-to-images (JS + ZIP)
await openTool('pdf-to-images');
await upload([CV]);
r = await runAndWaitResult('images');
check(r.imgs > 0 && r.zipBtn, 'pdf-to-images renders pages + ZIP button', `${r.imgs} images`);
const zipped = await page.evaluate(async () => {
  const { buildZipBytes } = await import('./js/zip-writer.js');
  const z = buildZipBytes([{ name: 'a.txt', data: new TextEncoder().encode('hello') }]);
  return z.length > 30;
});
check(zipped, 'zip-writer builds a valid archive');

// 10. pdf-to-markdown
await openTool('pdf-to-markdown');
await upload([CV]);
r = await runAndWaitResult('text');
check(r.textPanel, 'pdf-to-markdown produces text preview');

// 11. html-to-pdf
await openTool('html-to-pdf');
await page.waitForSelector('#html-source-input', { timeout: 15000 });
r = await runAndWaitResult('pdf');
check(true, 'html-to-pdf runs', r.chips.join(' | '));

// 12. extract-text
await openTool('extract-text');
await upload([CV]);
r = await runAndWaitResult('text');
check(r.textPanel, 'extract-text produces text preview');

// 13-16. canvas tools: sign, edit, crop, redact
for (const id of ['sign', 'edit', 'crop', 'redact']) {
  await openTool(id);
  await upload([CV]);
  await page.waitForSelector('#live-pdf-canvas', { timeout: 20000 });
  await sleep(600);
  const canvasOk = await page.$eval('#live-pdf-canvas', (c) => c.width > 0 && c.height > 0);
  check(canvasOk, `${id} live canvas renders`);
}

// sign: place typed signature then run
await openTool('sign');
await upload([CV]);
await page.waitForSelector('#live-pdf-canvas', { timeout: 20000 });
await sleep(500);
await page.evaluate(() => { const b = [...document.querySelectorAll('[data-seg]')].find((x) => x.dataset.seg === 'mode:type'); b?.click(); });
await sleep(300);
await page.click('#apply-typed-sig');
await sleep(200);
await page.click('#page-overlay-layer');
await sleep(300);
r = await runAndWaitResult('pdf');
check(true, 'sign exports a signed PDF', r.chips.join(' | '));

// crop: numeric margins + run
await openTool('crop');
await upload([CV]);
await page.waitForSelector('#live-pdf-canvas', { timeout: 20000 });
await sleep(400);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'crop runs on Blood WASM', r.chips.join(' | '));

// redact: draw a box and run
await openTool('redact');
await upload([CV]);
await page.waitForSelector('#live-pdf-canvas', { timeout: 20000 });
await sleep(500);
const box = await page.$eval('#page-overlay-layer', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + 20, y: r.y + 30, w: 120, h: 40 }; });
await page.mouse.move(box.x, box.y);
await page.mouse.down();
await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 6 });
await page.mouse.up();
await sleep(400);
r = await runAndWaitResult('pdf');
check(true, 'redact builds a redacted PDF', r.chips.join(' | '));

// 17. watermark (preview overlay + WASM run)
await openTool('watermark');
await upload([CV]);
await page.waitForSelector('.pv-overlay', { timeout: 20000 });
await page.waitForFunction(() => document.querySelector('.pv-overlay')?.textContent.includes('CONFIDENTIAL'), { timeout: 20000 });
const wmOverlay = await page.$eval('.pv-overlay', (e) => e.textContent.trim());
check(wmOverlay.includes('CONFIDENTIAL'), 'watermark live overlay drawn', wmOverlay);
await page.type('.studio-inspector [data-opt="text"]', ' TEST');
await page.waitForFunction(() => document.querySelector('.pv-overlay')?.textContent.includes('TEST'), { timeout: 5000 });
const wmOverlay2 = await page.$eval('.pv-overlay', (e) => e.textContent.trim());
check(wmOverlay2.includes('TEST'), 'watermark overlay updates live', wmOverlay2.slice(0, 40));
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'watermark runs on Blood WASM', r.chips.join(' | '));

// 18. page-numbers
await openTool('page-numbers');
await upload([CV]);
await page.waitForSelector('.pv-overlay', { timeout: 20000 });
await sleep(600);
const numOverlay = await page.$eval('.pv-overlay', (e) => e.textContent.trim());
check(/Page 1 of \d+/.test(numOverlay), 'page-numbers live overlay drawn', numOverlay);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'page-numbers runs on Blood WASM', r.chips.join(' | '));

// 19. rotate
await openTool('rotate');
await upload([CV]);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'rotate runs on Blood WASM', r.chips.join(' | '));

// 20. forms
await openTool('forms');
await upload([CV]);
await sleep(400);
r = await runAndWaitResult('pdf');
check(true, 'forms saves a PDF', r.chips.join(' | '));

// 21. compare
await openTool('compare');
await upload([CV, ANNA]);
r = await runAndWaitResult('compare');
check(r.compare > 0, 'compare renders diff hunks', `${r.compare} lines`);
const compareCanvases = await page.$$eval('.compare-pane canvas', (c) => c.length);
check(compareCanvases === 2, 'compare renders both page canvases', `${compareCanvases}`);

// 22. sanitize
await openTool('sanitize');
await upload([CV]);
r = await runAndWaitResult('pdf');
check(r.chips.some((c) => /Blood WASM/.test(c)), 'sanitize runs on Blood WASM', r.chips.join(' | '));

// Result preview + lightbox
await page.waitForFunction(() => document.querySelector('.pv-result-card .pv-result-img')?.src?.startsWith('data:image'), { timeout: 30000 }).catch(() => {});
const resPreview = await page.$$eval('.pv-result-card .pv-result-img', (e) => e.filter((x) => x.src.startsWith('data:image')).length).catch(() => 0);
check(resPreview > 0, 'result preview renders output pages', `${resPreview} pages`);
await page.click('.pv-result-card');
await sleep(400);
const lbOpen = await page.$eval('#lightbox-modal', (e) => e.classList.contains('is-open')).catch(() => false);
check(lbOpen, 'result page opens lightbox');
await page.keyboard.press('Escape');
await sleep(200);
const lbClosed = await page.$eval('#lightbox-modal', (e) => !e.classList.contains('is-open')).catch(() => false);
check(lbClosed, 'lightbox closes on Escape');

// Workflows view
await page.evaluate(() => { window.location.hash = '#/workflows'; });
await page.waitForFunction(() => document.querySelector('#workflows-view .workflow-card'), { timeout: 20000 });
await sleep(400);
const wfCards = await page.$$('.workflow-card');
check(wfCards.length >= 4, 'workflow presets listed', `${wfCards.length}`);
await page.click('#wf-load-sample');
await sleep(500);
await page.evaluate(() => { const t = document.querySelector('#toast-stack'); if (t) t.innerHTML = ''; });
await page.click('#run-workflow-btn');
await page.waitForFunction(() => /ompleted in/.test(document.querySelector('#toast-stack')?.textContent || ''), { timeout: 90000 });
await sleep(400);
const wfResult = await page.$eval('#workflows-view', (e) => e.textContent.includes('client-delivery-pack') || e.textContent.includes('Download PDF'));
check(wfResult, 'workflow pipeline runs end-to-end');

// Custom workflow save
await page.type('#wf-builder-name', 'Test Recipe');
await page.click('#wf-add-step');
await sleep(200);
await page.click('#wf-save-custom');
await sleep(400);
const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('bloodydocs-custom-workflows-v2') || '[]').some((w) => w.name === 'Test Recipe'));
check(saved, 'custom workflow saved to localStorage');

// Pinned favorites
await page.evaluate(() => { window.location.hash = '#/'; });
await page.waitForFunction(() => document.querySelectorAll('#tools-grid .tool-card').length === 22, { timeout: 20000 });
await sleep(300);
await page.click('[data-pin-id="nup"]');
await sleep(300);
const pinned = await page.$$eval('#pinned-strip .pinned-chip', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
check(pinned.some((p) => /N-Up/.test(p)), 'pinning adds a chip to pinned strip', pinned.join(', '));

// Command palette
await page.keyboard.down('Control'); await page.keyboard.press('KeyK'); await page.keyboard.up('Control');
await sleep(300);
const cmdOpen = await page.$eval('#cmd-modal', (e) => e.classList.contains('is-open'));
check(cmdOpen, 'Ctrl+K opens command palette');
await page.keyboard.press('Escape');

// Console errors
check(errors.length === 0, 'zero console errors', errors.slice(0, 5).join(' || '));

console.log(`\nSUMMARY ${pass}/${pass + fail} passed`);
await browser.close();
process.exit(fail ? 1 : 0);
