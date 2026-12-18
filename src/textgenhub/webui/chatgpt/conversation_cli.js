#!/usr/bin/env node
// Persistent conversation operations reuse the established Puppeteer session,
// browser lock, and composer/scraper. Registry records contain IDs and request
// metadata only; prompt/response bodies stay out of durable metadata.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireAttemptLock } from './lib/attempt-lock.js';
import { connectToExistingChrome, launchControlledChromium, ensureLoggedIn, scrapeResponse, getArticleCount, prepareComposerAndSubmit } from './lib/index.js';
import { conversationIdFrom, createHandle, attachHandle, beginRequest, assertIdentity } from './lib/conversation-store.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const sessionsPath = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || 'C:\\Users\\Default', 'AppData', 'Local'), 'textgenhub', 'sessions.json')
  : path.join(process.env.HOME || '/tmp', '.local/share/textgenhub/sessions.json');
const registryPath = process.env.TEXTGENHUB_CONVERSATIONS || path.join(path.dirname(sessionsPath), 'conversations.json');

function readRegistry() { try { return JSON.parse(fs.readFileSync(registryPath, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return { conversations: {} }; throw e; } }
function writeRegistry(data) { fs.mkdirSync(path.dirname(registryPath), { recursive: true }); const temp = registryPath + '.' + process.pid + '.tmp'; fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 }); fs.renameSync(temp, registryPath); }
const parseConversation = conversationIdFrom;
function isChatGPTPage(page) {
  try { return ['chatgpt.com', 'chat.openai.com'].includes(new URL(page.url()).hostname.toLowerCase()); }
  catch { return false; }
}
function getSession(index) { const data = JSON.parse(fs.readFileSync(sessionsPath, 'utf8')); const s = (data.sessions || []).find(x => x.index === index); if (!s) throw new Error('Configured ChatGPT session not found'); return s; }
async function connected(session) {
  const port = session.debugPort || 9222;
  try { return { ...(await connectToExistingChrome({ browserURL: `http://127.0.0.1:${port}` })), launched: false }; }
  catch { const result = await launchControlledChromium({ userDataDir: session.userDataDir, debugPort: port, headless: false }); return { ...result, launched: true }; }
}
function record(registry, id) { const item = registry.conversations[id]; if (!item) throw new Error('Persistent conversation handle not found'); return item; }

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const options = Object.fromEntries(args.reduce((acc, arg, i) => { if (arg.startsWith('--')) acc.push([arg.slice(2), args[i + 1]]); return acc; }, []));
  let registry = readRegistry();
  if (command === 'create') {
    const item = createHandle(registry, Number(options.session || 0)); writeRegistry(registry); console.log(JSON.stringify({ handle: item.handle })); return;
  }
  if (command === 'attach') {
    const value = options.url || options.id;
    const item = attachHandle(registry, value, Number(options.session || 0)); writeRegistry(registry); console.log(JSON.stringify({ handle: item.handle, conversationId: item.conversationId })); return;
  }
  const handle = options.handle;
  if (!handle) throw new Error('--handle is required');
  let item = record(registry, handle);
  if (command === 'disconnect') { item.connected = false; writeRegistry(registry); console.log(JSON.stringify({ handle, disconnected: true })); return; }
  const session = getSession(item.session);
  const port = session.debugPort || 9222;
  const lock = acquireAttemptLock(sessionsPath + '.' + port + '.lock');
  let browser;
  try {
    ({ browser } = await connected(session));
    const pages = await browser.pages();
    let page = pages.find(p => parseConversation(p.url()) === item.conversationId);
    if (!page && item.conversationId) { page = pages.find(isChatGPTPage) || await browser.newPage(); await page.goto(`https://chatgpt.com/c/${item.conversationId}`, { waitUntil: 'domcontentloaded' }); }
    if (!page) page = pages.find(isChatGPTPage) || await browser.newPage();
    if (command === 'submit' && !item.conversationId) {
      await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded' });
      if (parseConversation(page.url())) throw new Error('Could not establish a new conversation for this handle');
    }
    await ensureLoggedIn(page);
    const currentId = parseConversation(page.url());
    assertIdentity(item, currentId);
    if (command === 'submit') {
      const requestId = options['request-id']; const prompt = fs.readFileSync(0, 'utf8');
      if (!requestId) throw new Error('--request-id is required');
      const initialCount = await getArticleCount(page);
      beginRequest(item, requestId, initialCount); writeRegistry(registry);
      lock.mark('submission_uncertain');
      await prepareComposerAndSubmit(page, prompt, false, null);
      const afterId = parseConversation(page.url());
      if (item.conversationId && afterId !== item.conversationId) throw new Error('Conversation identity changed during submission');
      if (!item.conversationId) { if (!afterId) throw new Error('ChatGPT did not assign a conversation URL after submission'); item.conversationId = afterId; item.conversationUrl = `https://chatgpt.com/c/${afterId}`; }
      item.requests[requestId].status = 'submitted'; item.requests[requestId].conversationId = afterId; writeRegistry(registry); lock.mark('finished');
      console.log(JSON.stringify({ handle, conversationId: afterId, requestId, status: 'submitted' })); return;
    }
    if (command === 'status' || command === 'retrieve') {
      const requestId = options['request-id']; const req = item.requests[requestId]; if (!req) throw new Error('Request ID not found');
      if (req.conversationId !== item.conversationId || currentId !== item.conversationId) throw new Error('Conversation identity mismatch');
      const text = await scrapeResponse(page, req.initialCount, false);
      const sending = await page.evaluate(() => !!document.querySelector('button[aria-label*="Stop streaming"],button[data-testid="stop-button"]'));
      const status = text && !sending ? 'complete' : sending ? 'generating' : req.status;
      if (status === 'complete') { req.status = status; req.completedAt ||= new Date().toISOString(); writeRegistry(registry); }
      if (command === 'status') console.log(JSON.stringify({ handle, requestId, conversationId: item.conversationId, status }));
      else if (status !== 'complete') throw new Error('Response is not complete yet');
      else console.log(JSON.stringify({ handle, requestId, conversationId: item.conversationId, response: text }));
      return;
    }
    throw new Error('Unknown conversation command');
  } finally { if (browser) { try { await browser.disconnect(); } catch {} } lock.releaseIfSafe(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
