// Verifies real page previews in every studio tool (PDF.js thumbnails, overlays, result preview).
import { createRequire } from 'node:module';
const require = createRequire('/home/anon/.npm-global/lib/node_modules/');
const puppeteer = require('puppeteer-core');

const CHROME = '/home/anon/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome';
const URL = process.env.BLOODYDOCS_URL || 'http://127.0.0.1:4199/';
const CV = '/home/anon/Documents/Rizki_Perdana_CV (11).pdf';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(`[error] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction(() => /Blood WASM|JS Fallback/.test(document.getElementById('engine-status-text')?.textContent || ''), { timeout: 30000 });

async function openToolWith(id, files = [CV]) {
  await page.evaluate((tid) => { window.location.hash = `#/tool/${tid}`; }, id);
  await page.waitForFunction(() => document.querySelector('.studio-header h2')?.textContent.length > 0, { timeout: 10000 });
  await sleep(150);
  await (await page.$('#studio-file-input')).uploadFile(...files);
  await page.waitForFunction(() => document.querySelectorAll('.file-item').length > 0, { timeout: 10000 });
}
async function waitMainImg() {
  await page.waitForFunction(() => {
    const img = document.getElementById('pv-main-img');
    return img && img.src && img.src.startsWith('data:image');
  }, { timeout: 30000 });
  await sleep(400);
}

// 1) Watermark: main preview + thumbs + live overlay
await openToolWith('watermark');
await waitMainImg();
const wmThumbs = await page.$$eval('.pv-thumb', (els) => els.length);
const wmOverlay = await page.$$eval('.pv-ov-item', (els) => els.map((e) => e.textContent));
check('watermark thumbs rendered', wmThumbs === 2, `${wmThumbs} thumbs`);
check('watermark overlay drawn', wmOverlay.includes('CONFIDENTIAL'), wmOverlay.join(','));
// change text field → overlay updates live
await page.type('#opt-wm-text', ' TEST');
await sleep(200);
const wmOverlay2 = await page.$$eval('.pv-ov-item', (els) => els.map((e) => e.textContent));
check('watermark overlay updates live', wmOverlay2.some((t) => t.includes('TEST')), wmOverlay2.join(','));
// tiled checkbox → multiple overlay items
await page.click('[data-chk="tiled"]');
await sleep(200);
const tiledCount = await page.$$eval('.pv-ov-item', (els) => els.length);
check('watermark tiled overlay repeats', tiledCount > 2, `${tiledCount} items`);

// 2) Page numbers overlay
await openToolWith('page-numbers');
await waitMainImg();
const numOverlay = await page.$$eval('.pv-ov-item', (els) => els.map((e) => e.textContent));
check('page number overlay drawn', numOverlay.some((t) => /Page 1 of 2/.test(t)), numOverlay.join(','));
await page.click('[data-seg="position:top-right"]');
await sleep(300);
const numOverlay2 = await page.$$eval('.pv-ov-item', (els) => els.map((e) => e.textContent));
check('page number overlay follows position', numOverlay2.some((t) => /Page 1 of 2/.test(t)), numOverlay2.join(','));

// 3) Split: thumbnails + toggle selection
await openToolWith('split');
await waitMainImg();
// default range is "1": clicking page 2 adds it → all pages => empty spec
await page.click('.pv-thumb[data-page="2"]');
await sleep(600);
const rangeVal = await page.$eval('#opt-range', (e) => e.value);
const splitSel1 = await page.$$eval('.pv-thumb.is-selected', (els) => els.map((e) => e.dataset.page));
check('split toggle selects page (all => empty spec)', rangeVal === '' && splitSel1.length === 2, `range=${rangeVal}, selected=${splitSel1.join(',')}`);
// clicking page 1 again leaves only page 2
await page.click('.pv-thumb[data-page="1"]');
await sleep(600);
const rangeVal2 = await page.$eval('#opt-range', (e) => e.value);
check('split toggle removes page', rangeVal2 === '2', `range=${rangeVal2}`);

// 4) Rotate: thumbnails show rotation for selected page + toggle
await openToolWith('rotate');
await waitMainImg();
await page.click('.pv-thumb[data-page="1"]');
await sleep(500);
const rotRange = await page.$eval('#opt-rot-range', (e) => e.value);
check('rotate toggle updates range', rotRange === '2', `range=${rotRange}`);
const rotThumb = await page.$eval('.pv-thumb[data-page="2"] img', (e) => e.dataset.rot);
check('rotate thumb shows angle for selected page', rotThumb === '90', `rot=${rotThumb}`);

// 5) Organize: real page thumbnails
await openToolWith('organize');
await page.waitForFunction(() => {
  const imgs = [...document.querySelectorAll('.pv-org-thumb')];
  return imgs.length === 2 && imgs.every((i) => i.src.startsWith('data:image'));
}, { timeout: 30000 });
const orgThumbs = await page.$$eval('.pv-org-thumb', (els) => els.length);
check('organize shows real page thumbs', orgThumbs === 2, `${orgThumbs} thumbs`);

// 6) Inspect / sanitize / compress / extract-text show preview
for (const id of ['inspect', 'sanitize', 'compress', 'extract-text']) {
  await openToolWith(id);
  await waitMainImg();
  const ok = await page.$eval('#pv-main-img', (e) => e.src.startsWith('data:image'));
  check(`${id} shows page preview`, ok);
}

// 7) Merge: previews for both files + result preview after run
await openToolWith('merge', [CV, CV]);
await waitMainImg();
const mergeThumbs = await page.$$eval('.pv-thumb', (els) => els.length);
const mergeGroups = await page.$$eval('.pv-strip-file', (els) => els.length);
check('merge shows thumbs for both files', mergeThumbs === 4 && mergeGroups === 2, `${mergeThumbs} thumbs, ${mergeGroups} groups`);
await page.click('#run-tool-btn');
await page.waitForFunction(() => document.querySelector('.pv-result-card .pv-result-img')?.src?.startsWith('data:image'), { timeout: 30000 });
const resultCards = await page.$$eval('.pv-result-card', (els) => els.length);
check('result preview pages rendered', resultCards >= 1, `${resultCards} cards`);

// 8) Lightbox zoom
await page.click('.pv-result-card');
await sleep(300);
const lightboxOpen = await page.evaluate(() => document.getElementById('lightbox-modal').classList.contains('is-open') && document.getElementById('lightbox-img').src.startsWith('data:image'));
check('lightbox opens with image', lightboxOpen);
await page.keyboard.press('Escape');
await sleep(200);
const lightboxClosed = await page.evaluate(() => !document.getElementById('lightbox-modal').classList.contains('is-open'));
check('lightbox closes on Escape', lightboxClosed);

// 9) Images-to-pdf preview
await openToolWith('images-to-pdf', ['/tmp/bloodtest/test.png']);
await sleep(600);
const imgPreviews = await page.$$eval('.pv-image', (els) => els.length);
check('images-to-pdf shows image preview', imgPreviews === 1, `${imgPreviews} images`);

console.log('--- page errors ---');
console.log(logs.length ? logs.join('\n') : 'none');
const failed = results.filter((r) => !r.ok);
console.log(`SUMMARY ${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
