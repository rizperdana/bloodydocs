// Verify the remaining 6 tools on the live v2 site: organize, images-to-pdf,
// pdf-to-images, watermark, page-numbers, extract-text.
import { createRequire } from 'node:module';
const require = createRequire('/home/anon/.npm-global/lib/node_modules/');
const puppeteer = require('puppeteer-core');

const CHROME = '/home/anon/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome';
const URL = process.env.BLOODYDOCS_URL || 'http://127.0.0.1:4199/';
const CV = '/home/anon/Documents/Rizki_Perdana_CV (11).pdf';
const PNG = '/tmp/bloodtest/test.png';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(`[error] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction(() => /Blood WASM|JS Fallback/.test(document.getElementById('engine-status-text')?.textContent || ''), { timeout: 30000 });

async function openTool(id) {
  await page.evaluate((tid) => { window.location.hash = `#/tool/${tid}`; }, id);
  await page.waitForFunction(() => document.querySelector('.studio-header h2')?.textContent.length > 0, { timeout: 10000 });
  await sleep(200);
}
async function upload(files) {
  await (await page.$('#studio-file-input')).uploadFile(...files);
  await sleep(600);
}
async function run() {
  await page.click('#run-tool-btn');
  await sleep(300);
  await page.waitForFunction(() => !document.querySelector('#run-tool-btn')?.textContent.includes('Processing'), { timeout: 60000 });
  await sleep(500);
  const toasts = await page.$eval('#toast-stack', (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
  const chips = await page.$$eval('.telemetry-chip, .result-telemetry .telemetry-chip', (els) => els.map((e) => e.textContent)).catch(() => []);
  return `${toasts} || ${chips.join(' | ')}`;
}

for (const [id, files] of [
  ['organize', [CV]],
  ['watermark', [CV]],
  ['page-numbers', [CV]],
  ['images-to-pdf', [PNG]],
  ['pdf-to-images', [CV]],
  ['extract-text', [CV]],
]) {
  await openTool(id);
  await upload(files);
  console.log(id + ':', await run());
}
console.log('--- logs ---');
console.log(logs.length ? logs.join('\n') : 'none');
await browser.close();
