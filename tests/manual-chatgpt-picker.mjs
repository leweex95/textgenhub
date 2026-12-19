// Opt-in live check: node tests/manual-chatgpt-picker.mjs <configured debug port>
// Opens and closes only its own tab. Never submits a prompt or deletes a chat.
import path from 'node:path';
import puppeteer from 'puppeteer';
import { acquireAttemptLock } from '../src/textgenhub/webui/chatgpt/lib/attempt-lock.js';
import { prepareFreshChat } from '../src/textgenhub/webui/chatgpt/lib/conversation-scope.js';
import { selectChatGPTModel } from '../src/textgenhub/webui/chatgpt/lib/model-selection.js';

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Provide a configured debug port');
const data = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA, 'textgenhub') :
  path.join(process.env.HOME, '.local', 'share', 'textgenhub');
const lock = acquireAttemptLock(path.join(data, `sessions.json.${port}.lock`));
let browser, page, original, changed = false;
try {
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null });
  page = await browser.newPage();
  await prepareFreshChat(page, new Set(), { reuse: false });
  const existing = await page.evaluate(() => [...document.querySelectorAll('a[href]')]
    .find(a => a.origin === location.origin && /^\/c\/[a-f0-9-]{36}$/i.test(a.pathname))?.href || null);
  if (existing) {
    await page.goto(existing, { waitUntil: 'networkidle2', timeout: 15000 });
    if (page.url() !== existing) throw new Error('Existing conversation did not load at its expected URL');
    await page.waitForSelector('main article, main [data-message-author-role], main [data-conversation-role], main [data-turn-transcript]', { timeout: 15000 });
    await prepareFreshChat(page, new Set());
    console.log('Existing conversation to fresh homepage verified');
  } else {
    console.log('No history link available for transition check');
  }
  await page.waitForSelector('button[aria-label="Select ChatGPT model"]', { timeout: 15000 });
  const label = await page.$eval('button[aria-label="Select ChatGPT model"]', el => el.innerText);
  const match = label.trim().match(/^(\d+(?:\.\d+)?\s+[\w.-]+)\s+(Auto|Low|Medium|High|Extra High)$/i);
  if (!match) throw new Error('Cannot safely identify original model and effort; no changes made');
  original = { model: match[1], effort: match[2] };
  console.log('Fresh empty homepage verified');
  changed = true;
  await selectChatGPTModel(page, { model: 'GPT-6 Luna', effort: 'Medium' });
  console.log('Automated GPT-6 Luna / Medium selection verified');
} finally {
  if (changed && original && page) {
    try { await selectChatGPTModel(page, original); console.log('Original selection restored'); }
    catch (error) { console.error('Restoration failed:', error.message); process.exitCode = 1; }
  }
  if (page) await page.close().catch(() => {});
  if (browser) await browser.disconnect();
  lock.releaseIfSafe();
}
