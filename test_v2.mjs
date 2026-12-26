// Browser check for BloodyDocs v2 (kit UI): badge flips to Blood WASM, 12 tools render,
// smart dropzone suggests tools, 6 WASM ops run via worker, chaining, command palette, mobile.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('/home/anon/.npm-global/lib/node_modules/');
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || '/home/anon/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome';
const URL = process.env.BLOODYDOCS_URL || 'http://127.0.0.1:4199/';
const CV = '/home/anon/Documents/Rizki_Perdana_CV (11).pdf';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction(() => /Blood WASM|JS Fallback/.test(document.getElementById('engine-status-text')?.textContent || ''), { timeout: 30000 });
const pill = await page.$eval('#engine-status-text', (e) => e.textContent);
console.log('engine pill:', pill);

const toolCount = await page.$$eval('.tool-card', (els) => els.length);
console.log('tool cards:', toolCount);
await page.screenshot({ path: '/tmp/bloodtest/v2-home.png' });

// Smart dropzone: upload 2 PDFs on hero, expect merge suggestion
await (await page.$('#hero-file-input')).uploadFile(CV, CV);
await page.waitForFunction(() => !document.getElementById('smart-suggestions').hidden, { timeout: 10000 });
const sugg = await page.$$eval('.suggestion-pill', (els) => els.map((e) => e.dataset.launchTool));
console.log('smart suggestions (2 pdf):', sugg.slice(0, 3).join(', '));

// Launch merge from suggestion, run merge via WASM
await page.click('.suggestion-pill[data-launch-tool="merge"]');
await page.waitForFunction(() => document.getElementById('studio-view') && !document.getElementById('studio-view').hidden, { timeout: 10000 });
await page.click('#run-tool-btn');
await page.waitForFunction(() => /Completed in/.test(document.querySelector('#toast-stack')?.textContent || ''), { timeout: 30000 });
await sleep(300);
const mergeTelemetry = await page.$$eval('.telemetry-chip', (els) => els.map((e) => e.textContent));
const downloadHref = await page.$eval('#download-result-btn', (e) => e ? 'present' : 'missing').catch(() => 'n/a');
console.log('merge telemetry:', mergeTelemetry.join(' | '), '| download btn:', downloadHref);

// Chain merge output into compress
const chainBtns = await page.$$eval('[data-chain-to]', (els) => els.map((e) => e.dataset.chainTo));
console.log('chain targets:', chainBtns.join(', '));
await page.click('[data-chain-to="compress"]');
await page.waitForFunction(() => document.querySelector('.studio-header h2')?.textContent.includes('Compress'), { timeout: 10000 });
await page.click('#run-tool-btn');
await page.waitForFunction(() => /Completed in/.test(document.querySelector('#toast-stack')?.textContent || ''), { timeout: 30000 });
await sleep(300);
console.log('compress telemetry:', (await page.$$eval('.telemetry-chip', (els) => els.map((e) => e.textContent))).join(' | '));

// Split + rotate + inspect + sanitize through WASM
const runOp = async (toolId, action) => {
  await page.evaluate((id) => { window.location.hash = `#/tool/${id}`; }, toolId);
  await page.waitForFunction((id) => document.querySelector('.studio-header h2')?.textContent.length > 0, { timeout: 10000 }, toolId);
  await page.evaluate(() => { const inp = document.getElementById('studio-file-input'); return inp; });
  await (await page.$('#studio-file-input')).uploadFile(CV);
  await page.waitForFunction(() => document.querySelectorAll('.file-item').length > 0, { timeout: 10000 });
  if (action) await action();
  await page.click('#run-tool-btn');
  await page.waitForFunction(() => !document.querySelector('#run-tool-btn')?.textContent.includes('Processing'), { timeout: 30000 });
  await sleep(400);
  return (await page.$$eval('.telemetry-chip', (els) => els.map((e) => e.textContent))).join(' | ');
};
console.log('split:', await runOp('split'));
console.log('rotate:', await runOp('rotate'));
console.log('inspect:', await runOp('inspect'));
console.log('sanitize:', await runOp('sanitize'));

// Command palette
await page.keyboard.down('Control'); await page.keyboard.press('KeyK'); await page.keyboard.up('Control');
await page.waitForFunction(() => document.getElementById('cmd-modal').classList.contains('is-open'), { timeout: 5000 });
await page.type('#cmd-search', 'water');
const cmdItems = await page.$$eval('.cmd-item', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)));
console.log('cmd palette results:', cmdItems.slice(0, 3).join(' || '));
await page.keyboard.press('Escape');

// Theme toggle
await page.click('#theme-toggle');
await sleep(200);
const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
console.log('theme after toggle:', theme);
await page.screenshot({ path: '/tmp/bloodtest/v2-studio.png' });

// Mobile
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
await page.evaluate(() => { window.location.hash = '#/'; });
await sleep(400);
const overflow = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
console.log('mobile overflow:', JSON.stringify(overflow));
await page.screenshot({ path: '/tmp/bloodtest/v2-mobile.png' });

console.log('--- logs ---');
for (const l of logs) console.log(l);
await browser.close();
