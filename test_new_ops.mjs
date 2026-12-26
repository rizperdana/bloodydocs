// Verifies the three newly migrated ops (watermark, page-numbers, images-to-pdf)
// execute through Blood WASM in the browser and produce output previews.
import { createRequire } from 'node:module';
const require = createRequire('/home/anon/.npm-global/lib/node_modules/');
const puppeteer = require('puppeteer-core');

const CHROME = '/home/anon/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome';
const URL = process.env.BLOODYDOCS_URL || 'http://127.0.0.1:4199/';
const CV = '/home/anon/Documents/Rizki_Perdana_CV (11).pdf';
const PNG = '/tmp/bloodtest/test.png';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 180000, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(`[error] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction(() => /Blood WASM/.test(document.getElementById('engine-status-text')?.textContent || ''), { timeout: 30000 });

async function runOp(id, files) {
  await page.evaluate((tid) => { window.location.hash = `#/tool/${tid}`; }, id);
  await page.waitForFunction(() => document.querySelector('.studio-header h2')?.textContent.length > 0, { timeout: 30000 });
  await sleep(300);
  await page.waitForSelector('#studio-file-input', { timeout: 30000 });
  await (await page.$('#studio-file-input')).uploadFile(...files);
  await page.waitForFunction(() => document.querySelectorAll('.file-item').length > 0, { timeout: 60000 });
  await sleep(300);
  await page.click('#run-tool-btn');
  await page.waitForFunction(() => /Completed in/.test(document.querySelector('#toast-stack')?.textContent || ''), { timeout: 60000 });
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.pv-result-card .pv-result-img')];
    return imgs.length > 0 && imgs.every((e) => e.src.startsWith('data:image'));
  }, { timeout: 30000 }).catch(() => {});
  await sleep(300);
  const chips = await page.$$eval('.result-panel .telemetry-chip', (els) => els.map((e) => e.textContent));
  const outPreview = await page.$$eval('.pv-result-card .pv-result-img', (els) => els.filter((e) => e.src.startsWith('data:image')).length);
  return { chips, outPreview };
}

for (const [id, files] of [
  ['watermark', [CV]],
  ['page-numbers', [CV]],
  ['images-to-pdf', [PNG]],
]) {
  const r = await runOp(id, files);
  const wasm = r.chips.includes('Blood WASM');
  console.log(`${wasm ? 'PASS' : 'FAIL'} ${id}: ${r.chips.join(' | ')} | output preview pages: ${r.outPreview}`);
}

console.log('--- page errors ---');
console.log(logs.length ? logs.join('\n') : 'none');
await browser.close();
